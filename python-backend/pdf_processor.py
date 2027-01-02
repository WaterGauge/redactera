"""PDF processing and redaction helpers for the beta desensitization backend."""

from __future__ import annotations

import base64
import difflib
import io
import math
import os
import re
import shutil
import tempfile
import time
import zipfile
from array import array
from contextlib import ExitStack
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Iterator, Mapping, Optional, Sequence, Union
from urllib.parse import quote

import pymupdf as fitz
import requests
from fontTools.cffLib import CFFFontSet
from fontTools.ttLib import TTFont

from request_context import check_deadline, report_progress, request_timeout, wait_for
from diagnostics import UserFacingError, log_event
from local_ocr import fit_local_span, read_ocr_data
from pdf_text_replay import TextPaintDevice, TextReplay
from pdf_unicode_replay import GeneratedMappings, OutputMappings
from paddle_http import normalize_paddle_url, paddle_request, validate_paddle_api_url
from vector_geometry import VectorRewrite, can_split_rules, has_clipped_vectors, drawing_rect, split_backgrounds


CLIPPED_TEXT_ERROR = "第{}页文字被裁剪或无法可靠识别，已停止处理。"
SHADE_ERROR = "第{}页渐变范围无法可靠保留，已停止处理。"
POSITION_ERROR = "第{}页文字或位置发生变化，已停止处理。"
TEXT_FLAGS = (fitz.TEXTFLAGS_TEXT & ~fitz.TEXT_USE_CID_FOR_UNKNOWN_UNICODE) | fitz.TEXT_INHIBIT_SPACES
ASCII_LOWER = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


class _RectangleFill(fitz.mupdf.FzPathWalker2):
    """Split axis-aligned fills into painted rectangles, preserving holes."""

    def __init__(self, ctm: Any) -> None:
        super().__init__()
        self.ctm = ctm
        self.parts: list[list[tuple[float, float]]] = []
        self.curved = False
        self.use_virtual_moveto()
        self.use_virtual_lineto()
        self.use_virtual_curveto()
        self.use_virtual_closepath()

    def moveto(self, ctx: Any, x: float, y: float) -> None:
        self.parts.append([])
        self.lineto(ctx, x, y)

    def lineto(self, ctx: Any, x: float, y: float) -> None:
        point = fitz.mupdf.ll_fz_transform_point_xy(x, y, self.ctm)
        self.parts[-1].append((point.x, point.y))

    def curveto(self, *args: Any) -> None:
        self.curved = True

    def closepath(self, ctx: Any) -> None:
        self.parts[-1].append(self.parts[-1][0])

    def rectangles(self, path: Any, even_odd: int) -> Iterator[fitz.Rect]:
        fitz.mupdf.ll_fz_walk_path(path, self.m_internal, self.m_internal)
        if self.curved:
            return
        # Horizontal strips change only at vertical edge endpoints. Signed
        # crossings cancel duplicate points and join split edges exactly.
        events: dict[float, list[tuple[float, int]]] = {}
        for points in self.parts:
            x, y = points[-1]  # Filling implicitly closes open contours.
            for u, v in points:
                if y != v:
                    if x != u:
                        return
                    events.setdefault(y, []).append((x, 1))
                    events.setdefault(v, []).append((x, -1))
                x, y = u, v

        active: dict[float, int] = {}
        levels = sorted(events)
        for top, bottom in zip(levels, levels[1:]):
            for x, change in events[top]:
                active[x] = active.get(x, 0) + change
                if not active[x]:
                    del active[x]
            winding = 0
            left: Optional[float] = None
            for x in sorted(active):
                winding += active[x]
                if even_odd:
                    winding %= 2
                if winding and left is None:
                    left = x
                elif not winding and left is not None:
                    yield fitz.Rect(left, top, x, bottom)
                    left = None


def _fully_covered(image: fitz.Rect, covers: list[fitz.Rect]) -> bool:
    """Check horizontal coverage at the top and where a cover ends."""
    if not covers:
        return False
    covers.sort(key=lambda rect: rect.x0)
    y = image.y0
    while y < image.y1:
        x, bottom = image.x0, image.y1
        for rect in covers:
            if rect.x0 > x:
                break
            if rect.y0 <= y < rect.y1 and rect.x1 > x:
                x, bottom = rect.x1, min(bottom, rect.y1)
                if x >= image.x1:
                    break
        if x < image.x1:
            return False
        y = bottom
    return True


class _StructuralClips(fitz.mupdf.FzDevice2):
    """Permit direct replay only when viewports do not cut the remaining ink."""

    def __init__(self) -> None:
        super().__init__()
        self.safe = True
        self.has_empty_run = False
        self.error: Optional[Exception] = None
        for op in ("clip_path", "clip_text", "clip_stroke_text", "clip_stroke_path",
                   "clip_image_mask", "fill_text", "stroke_text", "ignore_text", "fill_path",
                   "stroke_path", "fill_image", "fill_image_mask", "fill_shade", "begin_group",
                   "begin_mask", "begin_tile"):
            getattr(self, "use_virtual_" + op)()

    def unsupported(self, *args: Any) -> None:
        self.safe = False

    clip_text = clip_stroke_text = clip_stroke_path = clip_image_mask = unsupported
    ignore_text = fill_image = fill_image_mask = fill_shade = begin_mask = unsupported

    def begin_tile(self, *args: Any) -> int:
        self.safe = False
        return 0

    def begin_group(self, ctx: Any, rect: Any, cs: Any, isolated: int,
                    knockout: int, blend: int, alpha: float) -> None:
        if knockout or blend or alpha != 1:
            self.safe = False

    def clip_path(self, ctx: Any, path: Any, even: int, ctm: Any, *args: Any) -> None:
        if not fitz.mupdf.ll_fz_path_is_rect(path, ctm):
            self.safe = False

    def fill_path(self, ctx: Any, path: Any, even: int, ctm: Any, *args: Any) -> None:
        self.stroke_path(ctx, path, None, ctm)

    def stroke_path(self, ctx: Any, path: Any, stroke: Any, ctm: Any, *args: Any) -> None:
        m = fitz.mupdf
        box = fitz.Rect(m.ll_fz_bound_path(path, stroke, ctm))
        if box.is_empty or not fitz.Rect(m.fz_device_current_scissor(self)).contains(box):
            self.safe = False

    def fill_text(self, ctx: Any, text: Any, ctm: Any, *args: Any) -> None:
        self.stroke_text(ctx, text, None, ctm)

    def stroke_text(self, ctx: Any, text: Any, stroke: Any, ctm: Any, *args: Any) -> None:
        if not self.safe:
            return
        m = fitz.mupdf
        try:
            ink = fitz.Rect(m.ll_fz_bound_text(text, stroke, ctm))
            frame = fitz.Rect(m.fz_device_current_scissor(self))
            if not ink.is_empty and frame.contains(ink):
                return
            span = text.head
            while span:
                run = m.FzTextSpan(span)
                font = run.font()
                mat = run.trm()
                for j in range(span.len):
                    item = run.items(j)
                    if item.ucs == 32 and ink.is_empty:
                        self.has_empty_run = True
                        continue
                    if span.font.flags.ft_substitute or span.font.t3procs or item.gid <= 0:
                        self.safe = False
                        return
                    pos = m.FzMatrix(mat.a, mat.b, mat.c, mat.d, item.x, item.y)
                    path = m.fz_outline_glyph(font, item.gid, pos)
                    if not path.m_internal:
                        self.safe = False
                        return
                    bounds = fitz.Rect(m.ll_fz_bound_path(path.m_internal, stroke, ctm))
                    if item.ucs == 32 and bounds.is_empty:
                        continue
                    if bounds.is_empty or not frame.contains(bounds):
                        self.safe = False
                        return
                span = span.next
        except Exception as exc:
            self.safe = False
            self.error = exc

    @classmethod
    def needs_direct(cls, page: Any) -> bool:
        m = fitz.mupdf
        check = cls()
        try:
            m.fz_run_page(page, check, m.FzMatrix(), m.FzCookie())
        finally:
            m.fz_close_device(check)
        if check.error:
            raise check.error
        return check.safe and check.has_empty_run



class _PageClipCheck(TextPaintDevice):
    """Inspect active clips in drawing order, including nested Forms."""

    def __init__(self, frame: Optional[fitz.Rect], repeats: list[int], strokes: bool,
                 spaces: list[int]) -> None:
        super().__init__()
        self.complex_depth = 0
        self.strokes = strokes
        self.pairs: list[tuple[int, int]] = []
        self.repeats = repeats
        self.spaces = spaces
        self.blank_glyphs: dict[tuple[int, int], tuple[Any, bool]] = {}
        self.tracked: dict[int, float] = {}
        self.offset = 0
        self.clipped_text = False
        self.frame = frame
        self.images: list[tuple[fitz.Rect, list[fitz.Rect]]] = []
        self.shades: list[tuple[fitz.Rect, fitz.Rect]] = []
        self.use_virtual_fill_shade()
        self.hidden_pixels = False
        self.use_virtual_clip_path()
        self.use_virtual_pop_clip()
        self.use_virtual_end_mask()
        if frame is not None:
            self.use_virtual_fill_image()
            self.use_virtual_fill_image_mask()
            self.use_virtual_fill_path()
            self.use_virtual_clip_image_mask()
            self.use_virtual_clip_stroke_path()
            self.use_virtual_clip_text()
            self.use_virtual_clip_stroke_text()

    def clip_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, scissor: Any) -> None:
        if not self.complex_depth and not fitz.mupdf.ll_fz_path_is_rect(path, ctm):
            self.complex_depth = self.m_internal.container_len

    def end_mask(self, ctx: Any, transfer: Any) -> None:
        # After a soft mask is constructed, its paint coverage becomes an
        # active complex clip. A rectangular scissor cannot prove opacity.
        if not self.complex_depth:
            self.complex_depth = self.m_internal.container_len

    def pop_clip(self, ctx: Any) -> None:
        # MuPDF has already popped this scope. Keep any outer complex clip.
        if self.m_internal.container_len < self.complex_depth:
            self.complex_depth = 0

    def fill_text(self, ctx: Any, text: Any, *args: Any) -> None:
        if self.strokes:
            self.remember_fill(text, self.offset)
        self._paint(text)

    def stroke_text(self, ctx: Any, text: Any, *args: Any) -> None:
        if self.paired(text):
            self.pairs.append((self.fill_start, self.offset))
        self._paint(text, stroke=True)

    def spaces_are_blank(self) -> bool:
        # Matching treats whitespace as a separator. Its glyph must not
        # carry visible or recoverable ink, even beyond an active clip.
        m = fitz.mupdf
        identity = m.FzMatrix()
        for (_, gid), (font, stroke) in self.blank_glyphs.items():
            if gid <= 0 or font.m_internal.t3procs:
                return False
            path = m.fz_outline_glyph(font, gid, identity)
            if not path.m_internal:
                return False
            if not path.fz_path_is_empty():
                # Some spaces have a closed path at one point. It has no
                # fill area, but a stroke can still paint a dot.
                box = m.ll_fz_bound_path(path.m_internal, None, identity.internal())
                if stroke or box.x0 != box.x1 or box.y0 != box.y1:
                    return False
        return not self.spaces

    def _paint(self, text: Any, *, stroke: bool = False) -> None:
        if self.complex_depth:
            self.clipped_text = True

        span = text.head
        while span and (self.strokes or self.repeats or self.spaces):
            end = self.offset + span.len
            while self.spaces and self.spaces[-1] < end:
                run = fitz.mupdf.FzTextSpan(span)
                gid = run.items(self.spaces.pop() - self.offset).gid
                key = (int(span.font.this), gid)
                if stroke or key not in self.blank_glyphs:
                    self.blank_glyphs[key] = run.font(), stroke
            while self.repeats and self.repeats[-1] < end:
                i = self.repeats.pop()
                if not span.wmode and i + 1 < end:
                    run = fitz.mupdf.FzTextSpan(span)
                    n = i - self.offset
                    if self._uniform_spacing(run, n, span.len):
                        self.tracked[i] = run.items(n).adv
            self.offset = end
            span = span.next

    @staticmethod
    def _uniform_spacing(run: Any, n: int, length: int) -> bool:
        # Stay in the source span: both positions and nominal advances
        # belong to this PDF, before the device writes new widths and TJ.
        matrix = run.trm()
        item = run.items(n)
        if item.gid != run.items(n + 1).gid:
            return False

        def spacing(j: int) -> tuple[float, float]:
            a, b = run.items(j), run.items(j + 1)
            return b.x - a.x - a.adv * matrix.a, b.y - a.y - a.adv * matrix.b

        gap = spacing(n)
        em = math.hypot(matrix.a, matrix.b)
        # Only infer ordinary tracking, never strong compression that can
        # merge the stems themselves. Require a distinct neighbour as evidence.
        if (math.hypot(*gap) > em * (0.5 / 12) + 0.001
                or abs(gap[0] * matrix.b - gap[1] * matrix.a) > 0.001 * em):
            return False
        return ((n > 0 and run.items(n - 1).gid != item.gid and math.dist(gap, spacing(n - 1)) <= 0.001)
                or (n + 2 < length and run.items(n + 2).gid != item.gid
                    and math.dist(gap, spacing(n + 1)) <= 0.001))

    def clip_image_mask(self, *args: Any) -> None:
        if not self.complex_depth:
            self.complex_depth = self.m_internal.container_len

    clip_stroke_path = clip_text = clip_stroke_text = clip_image_mask

    def _check_cover(self, paint: fitz.Rect) -> None:
        for box, covers in self.images:
            if paint.contains(box):
                self.hidden_pixels = True
                return
            if paint.intersects(box):
                covers.append(paint)

    def fill_shade(self, ctx: Any, shade: Any, ctm: Any, alpha: float, params: Any) -> None:
        # Keep the shading-space BBox for writing and the displayed extent for verification.
        self.shades.append((fitz.Rect(shade.bbox), fitz.Rect(fitz.mupdf.ll_fz_bound_shade(shade, ctm))))

    def fill_image(self, ctx: Any, image: Any, ctm: Any, alpha: float, params: Any) -> None:
        self._image(image, ctm, alpha, stencil=False)

    def fill_image_mask(self, ctx: Any, image: Any, ctm: Any, cs: Any,
                        color: Any, alpha: float, params: Any) -> None:
        self._image(image, ctm, alpha, stencil=True)

    def _image(self, image: Any, ctm: Any, alpha: float, *, stencil: bool) -> None:
        # Pixels beyond the viewport are removed separately. Within it, a
        # source image survives intact even when only part of it was painted.
        mupdf = fitz.mupdf
        box = fitz.Rect(mupdf.ll_fz_transform_rect(mupdf.fz_unit_rect, ctm)) & self.frame
        clip = fitz.Rect(mupdf.fz_device_current_scissor(self))
        if self.complex_depth or not alpha or not clip.contains(box):
            self.hidden_pixels = True
        if (not stencil and alpha == 1 and not image.mask and not image.use_colorkey
                and mupdf.ll_fz_is_rectilinear(ctm)):
            self._check_cover(box)
        self.images.append((box, []))

    def fill_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, cs: Any,
                  color: Any, alpha: float, params: Any) -> None:
        if not self.images or self.hidden_pixels or alpha != 1 or self.complex_depth:
            return
        mupdf = fitz.mupdf
        clip = fitz.Rect(mupdf.fz_device_current_scissor(self))
        bounds = fitz.Rect(mupdf.ll_fz_bound_path(path, None, ctm)) & clip
        if mupdf.ll_fz_path_is_rect(path, ctm):
            self._check_cover(bounds)
        elif any(bounds.intersects(box) for box, _ in self.images):
            for rect in _RectangleFill(ctm).rectangles(path, even_odd):
                self._check_cover(rect & clip)


@dataclass
class PageText:
    text: str
    origins: array
    glyphs: array
    modes: bytes
    shades: list[tuple[fitz.Rect, fitz.Rect]]
    tracked: dict[int, float] = field(default_factory=dict)
    # Only for checking the two spacing transitions around existing redactions.
    # The original origins remain the reference for all integrity checks.
    before_prior: Optional[array] = None
    clipped_spaces: dict[int, fitz.Rect] = field(default_factory=dict)
    clipped_vectors: bool = False

    @classmethod
    def read(cls, page: fitz.Page, *, check_images: bool = False, check_shades: bool = False,
             source: bool = False) -> PageText:
        spans = page.get_texttrace()
        tracked: dict[int, float] = {}
        shades = []
        repeats: list[int] = []
        spaces: list[int] = []
        letters: list[str] = []
        origins = array("f")
        glyphs = array("i")
        modes = bytearray()
        for span in spans:
            if span["type"] not in (0, 1):
                continue  # ignore_text is deliberately omitted by the PDF device.
            if span["opacity"] == 0:
                raise UserFacingError(f"第{page.number + 1}页含不可见文字，已停止处理。")
            start = len(letters)
            for code, glyph, origin, _ in span["chars"]:
                if (source and span["type"] == 0 and len(letters) > start and glyphs[-1] == glyph
                        and not letters[-1].isspace()):
                    repeats.append(len(letters) - 1)
                if chr(code).isspace():
                    spaces.append(len(letters))
                letters.append(chr(code))
                origins.extend(origin)
                glyphs.append(glyph)
                modes.append(span["type"])
        pairs: list[tuple[int, int]] = []
        if spans or check_images or check_shades:
            repeats.reverse()
            spaces.reverse()
            clips = _PageClipCheck(page.rect if check_images else None, repeats, 1 in modes, spaces)
            mupdf = fitz.mupdf
            # get_texttrace includes visible annotation appearances. Use the
            # same draw order for text pairs, clip checks and image coverage.
            mupdf.fz_run_page(page.this, clips, mupdf.FzMatrix(), mupdf.FzCookie())
            mupdf.fz_close_device(clips)
            shades = clips.shades
            tracked = clips.tracked
            pairs = clips.pairs
            if clips.hidden_pixels or any(_fully_covered(box, covers) for box, covers in clips.images):
                raise UserFacingError(f"第{page.number + 1}页图像含无法安全清除的裁剪或遮挡内容，已停止处理。")
            if clips.clipped_text or not clips.spaces_are_blank():
                raise UserFacingError(CLIPPED_TEXT_ERROR.format(page.number + 1))
        clipped_vectors = source and has_clipped_vectors(page)
        check_pdf_errors(page.number)
        result = cls("".join(letters), origins, glyphs, bytes(modes), shades, tracked,
                     clipped_vectors=clipped_vectors)
        # The trace counts paint operations. Extraction and the removal
        # filter count encoded characters, including a fill/stroke only once.
        duplicates: set[int] = set()
        for start, stroke in pairs:
            end = stroke + stroke - start
            if (letters[start:stroke] != letters[stroke:end]
                    or glyphs[start:stroke] != glyphs[stroke:end]
                    or origins[2 * start:2 * stroke] != origins[2 * stroke:2 * end]
                    or modes[start:stroke] != bytes(stroke - start)
                    or modes[stroke:end] != bytes([1]) * (stroke - start)):
                raise UserFacingError(POSITION_ERROR.format(page.number + 1))
            modes[start:stroke] = bytes([2]) * (stroke - start)
            duplicates.update(range(stroke, end))
        if duplicates:
            result.modes = bytes(modes)
            result = result.without(duplicates)
        if source and " " in result.text:
            result._index_clipped_spaces(page)
        return result

    def without(self, selected: set[int], *, before_prior: Optional[array] = None) -> PageText:
        keep = [i for i in range(len(self.text)) if i not in selected]

        def retained(origins: array) -> array:
            return array("f", (v for i in keep for v in origins[2 * i:2 * i + 2]))

        return PageText(
            "".join(self.text[i] for i in keep),
            retained(self.origins),
            array("i", (self.glyphs[i] for i in keep)),
            bytes(self.modes[i] for i in keep), self.shades,
            {j: self.tracked[i] for j, i in enumerate(keep) if i in self.tracked and i + 1 not in selected},
            retained(before_prior) if before_prior is not None else None,
            {j: self.clipped_spaces[i] for j, i in enumerate(keep) if i in self.clipped_spaces},
            self.clipped_vectors,
        )

    def verify(self, page: fitz.Page) -> array:
        actual = PageText.read(page, check_shades=bool(self.shades))
        if len(self.shades) != len(actual.shades) or any(
            box != saved or any(abs(old[i] - new[i]) > 0.1 for i in range(4))
            for (box, old), (saved, new) in zip(self.shades, actual.shades)
        ):
            raise UserFacingError(SHADE_ERROR.format(page.number + 1))
        # Allow sub-point rounding from PDF number serialization.
        if ("\ufffd" in actual.text or actual.text != self.text
                or actual.glyphs != self.glyphs or actual.modes != self.modes
                or any(abs(a - b) > 0.1 for a, b in zip(actual.origins, self.origins))):
            raise UserFacingError(POSITION_ERROR.format(page.number + 1))
        # Suppress inferred spacing only. Keep encoded spaces and exclude
        # clipped characters, without substituting CIDs for unknown Unicode.
        actual._index_clipped_spaces(page)
        if self.clipped_spaces.keys() != actual.clipped_spaces.keys():
            raise UserFacingError(CLIPPED_TEXT_ERROR.format(page.number + 1))
        return actual.origins

    def _index_clipped_spaces(self, page: fitz.Page) -> None:
        # Visibility of an encoded separator changes native word boundaries
        # even when both the glyph and its position remain identical.
        extracted = page.get_text(flags=TEXT_FLAGS)
        check_pdf_errors(page.number)
        if extracted.replace("\n", "") == self.text:
            return
        error = CLIPPED_TEXT_ERROR.format(page.number + 1)
        if " " not in self.text:
            raise UserFacingError(error)

        def chars(flags: int) -> Iterator[Any]:
            for block in page.get_text("rawdict", flags=flags)["blocks"]:
                for line in block.get("lines", []):
                    for span in line["spans"]:
                        yield from span["chars"]

        visible = iter(chars(TEXT_FLAGS))
        current = next(visible, None)
        frame = page.rect * page.derotation_matrix
        count = 0
        for i, char in enumerate(chars(TEXT_FLAGS & ~fitz.TEXT_MEDIABOX_CLIP)):
            if i >= len(self.text) or char["c"] != self.text[i]:
                raise UserFacingError(error)
            count += 1
            if current and (char["c"], char["origin"]) == (current["c"], current["origin"]):
                current = next(visible, None)
            elif char["c"] == " " and frame.contains(char["origin"]):
                self.clipped_spaces[i] = fitz.Rect(char["bbox"])
            else:
                raise UserFacingError(error)
        check_pdf_errors(page.number)
        if count != len(self.text) or current or not self.clipped_spaces:
            raise UserFacingError(error)


def check_pdf_errors(index: Optional[int] = None) -> None:
    warnings = fitz.TOOLS.mupdf_warnings()
    location = "PDF" if index is None else f"第{index + 1}页"
    if "the pdf device does not support image masks" in warnings:
        raise UserFacingError(f"{location}图像蒙版无法可靠保留，已停止处理。")
    if "error:" in warnings or "encountered syntax errors" in warnings:
        raise UserFacingError(f"{location}内容解析失败，已停止处理。")


ProgressCallback = Callable[[str], None]
OcrTokenLike = Union[Mapping[str, Any], Sequence[Any]]
WarningDict = dict[str, Any]

ALLOWED_OCR_MODES = {"local", "paddle", "baidu"}
ALLOWED_REDACTION_SCOPES = {"strict", "normal", "loose", "line", "paragraph"}
ALLOWED_EXPORT_DPI = {150, 200, 300}
DEFAULT_FUZZY_THRESHOLD = 0.7
MAX_OCR_PIXELS = 20_000_000
OUTLINE_COMPACT_RECTANGLE_COUNT = 6
OUTLINE_COMPACT_RECTANGLE_ASPECT = 2.0


def _warning(kind: str, keyword: str, lines: Sequence[str], message: str,
             reason: str, action: str, region_kind: str = "line") -> WarningDict:
    """Build a readable warning; the caller supplies a 1-based page if known."""
    regions = ([{"kind": region_kind, "text": text} for text in lines]
               if region_kind in {"line", "block"} else [{"kind": region_kind}])
    return {"type": kind, "keyword": keyword, "page": None, "lines": list(lines),
            "message": message, "reason": reason, "suggestedAction": action, "affectedRegions": regions}


def _cross_line_warning(keyword: str, lines: Sequence[str], message: str) -> WarningDict:
    return _warning("cross_line", keyword, lines, message,
                    "关键词跨越多行，打码区域可能较大。",
                    "请对照原件检查每行及其间区域，确认完整关键词均被覆盖。")


@dataclass(frozen=True)
class RedactionSettings:
    """Validated settings used by the backend during desensitization."""

    ocr_mode: str = "local"
    redaction_scope: str = "normal"
    paddle_api_url: str = ""
    paddle_token: str = ""
    baidu_api_key: str = ""
    baidu_secret_key: str = ""
    export_dpi: int = 150
    fuzzy_match_enabled: bool = False
    fuzzy_match_threshold: float = DEFAULT_FUZZY_THRESHOLD


@dataclass(frozen=True)
class OCRToken:
    """Normalized OCR token with optional line and block grouping metadata."""

    text: str
    x: float
    y: float
    w: float
    h: float
    line_id: str
    block_id: str
    source: str = "local"
    coarse: bool = False
    block_inferred: bool = False


@dataclass(frozen=True)
class OCRMatch:
    """Internal OCR match result before padding/expansion is applied."""

    rect: fitz.Rect
    token_indexes: tuple[int, ...]
    line_ids: tuple[str, ...]
    block_ids: tuple[str, ...]
    approximate: bool = False


@dataclass
class _GlyphPlacement:
    matrix: fitz.Matrix
    advance: float
    ink: fitz.Rect
    pdf_advance: float
    index: int

    def overlaps(self, other: _GlyphPlacement, centered: bool, source: Optional[PageText]) -> bool:
        # Compare in the first glyph's coordinates. Inverting the full linear
        # transform removes shear as well as rotation, including for the ink.
        inverse = fitz.Matrix()
        if inverse.invert(self.matrix):
            return True
        relative = other.matrix * inverse
        # Draw order need not match reading order. Test both advance
        # intervals, allowing for serialization noise at a shared edge.
        start = relative.e
        width = other.advance * relative.a
        end = start + width
        epsilon = 0.001 * math.hypot(inverse.a, inverse.c)
        if start >= self.advance - epsilon or end <= epsilon:
            return False
        if centered and abs(start + end - self.advance) < min(self.advance, width):
            return True
        # The writer now preserves the measured step. Allow only page
        # coordinate precision on each pass, even across an existing mark.
        i, j = self.index, other.index

        def step(origins: array) -> float:
            dx = origins[2 * j] - origins[2 * i]
            dy = origins[2 * j + 1] - origins[2 * i + 1]
            return float(dx * inverse.a + dy * inverse.c)

        original = step(source.origins) if source else start
        leading, scale = (self, 1.0) if start >= 0 else (other, -float(relative.a))
        nominal = leading.pdf_advance * scale

        # Only a glyph extending past its source cell can explain touching
        # bounds by overhang. An in-cell stem still needs a visible gap.
        tracked = source.tracked.get(min(i, j)) if source and abs(i - j) == 1 else None
        overhang = (tracked is not None and abs(tracked - leading.advance) < 0.001
                    and (leading.ink.x0 < 0 or leading.ink.x1 > tracked))
        if (leading.pdf_advance > 0 and abs(leading.advance - leading.pdf_advance) < 0.001
                and (abs(original - nominal) <= epsilon or overhang)):
            if source and source.before_prior is not None:
                cleaned = step(source.before_prior)
                if abs(original - cleaned) <= epsilon and abs(cleaned - start) <= epsilon:
                    return False
            elif abs(original - start) <= epsilon:
                return False
        # At a reduced advance, stems need a discernible gap. Convert the
        # existing 0.1 pt positional uncertainty to the two font axes.
        x = 0.1 * math.hypot(inverse.a, inverse.c)
        y = 0.1 * math.hypot(inverse.b, inverse.d)
        return bool((self.ink + (-x, -y, x, y)).intersects(other.ink * relative))


class _PublicInk(TextPaintDevice):
    """Measure glyph bounds in the same draw order as native selection."""

    def __init__(self, selection: TextSelection, probes: Optional[set[int]] = None) -> None:
        super().__init__()
        self.selection = selection
        self.probes = probes
        self.placements: dict[int, _GlyphPlacement] = {}
        self.index = 0
        self.bounds: list[fitz.Rect] = []
        self.ink_bounds: dict[int, fitz.Rect] = {}
        self.error: Optional[Exception] = None

    def fill_text(self, ctx: Any, text: Any, ctm: Any, *args: Any) -> None:
        self.remember_fill(text, self.index)
        self._measure(text, None, ctm)

    def stroke_text(self, ctx: Any, text: Any, stroke: Any, ctm: Any, *args: Any) -> None:
        if self.paired(text):
            # The stroke expands the same ink and shares its logical indices.
            self.index = self.fill_start
        self._measure(text, stroke, ctm)

    def _measure(self, text: Any, stroke: Any, ctm: Any) -> None:
        if self.error:
            return
        m = fitz.mupdf
        try:
            span = text.head
            while span:
                run = m.FzTextSpan(span)
                trm = run.trm()
                font, matrix = span.font, trm.internal()
                for n in range(span.len):
                    i = self.index
                    self.index += 1
                    if i % 256 == 0:
                        check_deadline()
                    if self.probes is not None and i not in self.probes:
                        continue
                    if self.probes is not None and i in self.selection.selected:
                        continue
                    item = run.items(n)
                    letter = self.selection.glyphs[i]
                    if item.ucs != ord(letter.text) or item.gid < 0:
                        raise UserFacingError(POSITION_ERROR.format(self.selection.page.number + 1))
                    matrix.e, matrix.f = item.x, item.y
                    painted = m.ll_fz_concat(matrix, ctm)
                    if self.probes is not None:
                        local = m.FzMatrix()
                        ink = m.ll_fz_bound_glyph(font, item.gid, local.internal())
                        if stroke:
                            ink = m.ll_fz_adjust_rect_for_stroke(ink, stroke, m.ll_fz_invert_matrix(matrix))
                        advance = m.ll_fz_advance_glyph(font, item.gid, span.wmode)
                        placement = fitz.Matrix(painted.a, painted.b, painted.c, painted.d, painted.e, painted.f)
                        bounds = fitz.Rect(ink)
                        if span.wmode:
                            # Vertical writing advances along negative font y.
                            placement = fitz.Matrix(-90) * placement
                            bounds *= fitz.Matrix(90)
                        self.placements[i] = _GlyphPlacement(placement, advance, bounds, item.adv, i)
                        continue
                    ink = m.ll_fz_bound_glyph(font, item.gid, painted)
                    if stroke:
                        ink = m.ll_fz_adjust_rect_for_stroke(ink, stroke, ctm)
                    self.ink_bounds[i] = fitz.Rect(ink)
                    box = letter.rect
                    if i not in self.selection.selected and (letter.text.isspace() or ink.x0 < box.x0 or ink.x1 > box.x1
                            or ink.y0 < box.y0 or ink.y1 > box.y1):
                        self.bounds.append(fitz.Rect(ink))
                span = span.next
        except Exception as exc:
            self.error = exc


@dataclass(frozen=True)
class Letter:
    index: int
    text: str
    rect: fitz.Rect
    line: tuple[int, int]
    direction: tuple[float, float]


VectorSplit = tuple[bool, tuple[tuple[fitz.Rect, ...], ...]]


@dataclass
class NativeRedactions:
    """Keep the result of matching without retaining every page's glyphs."""
    selected: set[int]
    areas: list[fitz.Rect]
    masks: list[fitz.Rect]
    details: list[tuple[str, fitz.Rect, bool]]
    warnings: list[WarningDict]
    native_only: bool = False
    split_vectors: VectorSplit = (False, ())


@dataclass
class TextSelection:
    glyphs: list[Letter]
    stream: list[Letter]
    normalized: str
    native: str
    native_letters: list[Optional[Letter]]
    rows: list[tuple[fitz.Rect, list[Letter]]]
    graphics: list[fitz.Rect]
    page: fitz.Page
    source: Optional[PageText] = None
    overhangs: Optional[list[fitz.Rect]] = None
    selected: set[int] = field(default_factory=set)
    ink_bounds: dict[int, fitz.Rect] = field(default_factory=dict)
    areas: list[fitz.Rect] = field(default_factory=list)

    @classmethod
    def read(cls, page: fitz.Page, expected: Optional[PageText] = None) -> TextSelection:
        # Native search folds ASCII case but keeps word and line boundaries.
        # Only actual encoded characters have an ordinal in the draw trace.
        glyphs: list[Letter] = []
        native: list[Optional[Letter]] = []
        lines = []
        flags = TEXT_FLAGS & ~fitz.TEXT_INHIBIT_SPACES
        hidden = expected.clipped_spaces if expected is not None else {}

        def restore_indices() -> None:
            while len(glyphs) in hidden:
                # Preserve the removal filter's physical index, without
                # inserting a word boundary or enlarging a visible mask.
                i = len(glyphs)
                glyphs.append(Letter(i, " ", hidden[i], (-1, -1), (1, 0)))

        textpage = page.get_textpage(flags=flags)
        for block in textpage.extractRAWDICT()["blocks"]:
            for n, line in enumerate(block.get("lines", [])):
                row = []
                for span in line["spans"]:
                    for char in span["chars"]:
                        if char["c"].isspace() and native and native[-1] is not None:
                            native.append(None)
                        if char.get("synthetic") and char["c"] == " ":
                            continue
                        if hidden:
                            restore_indices()
                        g = Letter(len(glyphs), char["c"], fitz.Rect(char["bbox"]),
                                   (block["number"], n), line["dir"])
                        if expected is not None:
                            i = g.index
                            if (i >= len(expected.text) or expected.text[i] != g.text
                                    or abs(char["origin"][0] - expected.origins[2 * i]) > 0.1
                                    or abs(char["origin"][1] - expected.origins[2 * i + 1]) > 0.1):
                                raise UserFacingError(POSITION_ERROR.format(page.number + 1))
                        glyphs.append(g)
                        if not g.text.isspace():
                            row.append(g)
                            native.append(g)
                if row:
                    lines.append((fitz.Rect(line["bbox"]), row))
                    if native[-1] is not None:
                        native.append(None)
        restore_indices()
        if expected is not None and len(glyphs) != len(expected.text):
            raise UserFacingError(POSITION_ERROR.format(page.number + 1))
        graphics = [fitz.Rect(box) for kind, box in page.get_bboxlog()
                    if kind in ("fill-image", "fill-path", "stroke-path", "fill-shade")]
        # Use the engine's reading order, including its alignment of nearby
        # baselines. Block, line and word numbers still refer to draw order.
        words = page.get_text("words", textpage=textpage, sort=True)
        drawn = iter(g for _, row in lines for g in row)
        by_word: dict[tuple[int, int, int], list[Letter]] = {}
        for word in sorted(words, key=lambda w: w[5:8]):
            letters = []
            for char in word[4]:
                if char.isspace():
                    continue
                letter = next(drawn, None)
                if letter is None or letter.line != word[5:7] or letter.text != char:
                    raise UserFacingError(POSITION_ERROR.format(page.number + 1))
                letters.append(letter)
            by_word[word[5:8]] = letters
        if next(drawn, None) is not None:
            raise UserFacingError(POSITION_ERROR.format(page.number + 1))
        stream = [g for word in words for g in by_word[word[5:8]]]
        normalized = "".join(g.text for g in stream)
        spaced = "".join(g.text if g else " " for g in native).translate(ASCII_LOWER)
        return cls(glyphs, stream, normalized, spaced, native, lines, graphics, page, expected)

    def check_overprints(self) -> None:
        # Independent draws of one visible character can split a real word or
        # create a false match across layers. Check even pages with no hits.
        positions: dict[str, list[Letter]] = {}
        for letter in self.stream:
            positions.setdefault(letter.text, []).append(letter)
        error = f"第{self.page.number + 1}页文字重叠，无法可靠匹配，已停止处理。"
        pairs = []
        for copies in positions.values():
            copies.sort(key=lambda g: g.rect.x0)
            for i, first in enumerate(copies):
                a = first.rect
                for j in range(i + 1, len(copies)):
                    second = copies[j]
                    b = second.rect
                    if b.x0 >= a.x1:
                        break
                    if b.y0 >= a.y1 or a.y0 >= b.y1:
                        continue
                    dx = (a.x0 + a.x1 - b.x0 - b.x1) / 2
                    dy = (a.y0 + a.y1 - b.y0 - b.y1) / 2
                    centered = 2 * abs(dx) < min(a.width, b.width) and 2 * abs(dy) < min(a.height, b.height)
                    if first.direction != second.direction:
                        if centered:
                            raise UserFacingError(error)
                        continue
                    pairs.append((first.index, second.index, centered))
        if pairs:
            probes = {index for i, j, _ in pairs for index in (i, j)}
            device = _PublicInk(self, probes)
            self._measure_ink(device)
            for i, j, centered in pairs:
                if device.placements[i].overlaps(device.placements[j], centered, self.source):
                    raise UserFacingError(error)

    def fragments(self, hit: list[Letter], scope: str) -> list[tuple[fitz.Rect, list[int]]]:
        if scope == "paragraph":
            blocks = {g.line[0] for g in hit}
            hit = [g for g in self.stream if g.line[0] in blocks]
        elif scope == "line":
            lines = {g.line for g in hit}
            hit = [g for g in self.stream if g.line in lines]
        # A selected line fragment includes the encoded spaces between
        # its endpoints. Spaces outside the selected text remain public.
        regions: list[tuple[fitz.Rect, list[int]]] = []
        previous = None
        for g in sorted(hit, key=lambda letter: letter.index):
            if previous is None or previous.line != g.line:
                regions.append((fitz.Rect(), []))
            else:
                gap = self.glyphs[previous.index + 1:g.index]
                if any(not space.text.isspace() for space in gap):
                    regions.append((fitz.Rect(), []))
                else:
                    for space in gap:
                        self.selected.add(space.index)
                        if not self.source or space.index not in self.source.clipped_spaces:
                            regions[-1][0].include_rect(space.rect)
                        regions[-1][1].append(space.index)
            self.selected.add(g.index)
            regions[-1][0].include_rect(g.rect)
            regions[-1][1].append(g.index)
            previous = g
        return regions

    def protect(self, box: fitz.Rect, mask: fitz.Rect, *, ocr: bool = False,
                targets: Optional[list[int]] = None) -> fitz.Rect:
        """Constrain margins only after all keywords have selected their glyphs."""
        for graphic in self.graphics:
            if not mask.intersects(graphic):
                continue
            if not box.intersects(graphic):
                self._trim_margin(box, mask, graphic)
            elif not ocr:
                # A native text match authorizes no extra image pixels.
                mask &= box
        graphic_limit = fitz.Rect(mask)
        neighbors = [g.rect for bounds, row in self.rows if mask.intersects(bounds)
                     for g in row if g.index not in self.selected and mask.intersects(g.rect)]
        # Italics and strokes can reach into a margin even when the
        # character's layout box misses it. Treat their ink as a neighbor.
        if len(self.selected) < len(self.glyphs):
            neighbors.extend(ink for ink in self._public_overhangs() if mask.intersects(ink))
        left, right = mask.x0, mask.x1
        for other in neighbors:
            if not mask.intersects(other):
                continue
            if ocr and box.intersects(other):
                # An OCR hit cannot override an unselected native character.
                raise UserFacingError(CLIPPED_TEXT_ERROR.format(self.page.number + 1))
            self._trim_margin(box, mask, other)
        if not mask.intersects(box):
            raise UserFacingError(CLIPPED_TEXT_ERROR.format(self.page.number + 1))

        # A corner glyph can force a horizontal cut before the rest of its
        # line limits the height. Only neighbors crossing the final band
        # constrain its width. Keep the earlier graphic limits.
        if (not ocr and (mask.x0 > box.x0 or mask.x1 < box.x1)
                and (mask.y0 > box.y0 or mask.y1 < box.y1)):
            for other in neighbors:
                if other.y1 <= mask.y0 or other.y0 >= mask.y1:
                    continue
                if other.x1 <= mask.x0:
                    left = max(left, other.x1)
                else:
                    right = min(right, other.x0)
            mask.x0, mask.x1 = left, right
        if (targets is not None and not mask.contains(box)
                and any(box.intersects(neighbor) for neighbor in neighbors)
                and not any(graphic_limit.intersects(graphic) for graphic in self.graphics)):
            self._public_overhangs()
            required = fitz.Rect()
            for index in targets:
                if not self.glyphs[index].text.isspace():
                    required |= self.ink_bounds[index]
            required &= graphic_limit
            if not mask.contains(required):
                # Layout cells may overlap even when their painted ink is
                # disjoint. Only restore a cut that would clip target ink;
                # use the actual public ink to choose the separating edge.
                public_ink = [ink for index, ink in self.ink_bounds.items()
                              if index not in self.selected and graphic_limit.intersects(ink)]
                if not any(required.intersects(ink) for ink in public_ink):
                    # If the ink bounds intersect, enlarging a rectangular
                    # mask could obscure public strokes. Retain the original
                    # safe physical deletion and its narrower visible mask.
                    candidate = fitz.Rect(graphic_limit)
                    for ink in public_ink:
                        if candidate.intersects(ink):
                            self._trim_margin(required, candidate, ink)
                    # Place the restored edge inside the gap, not on a
                    # public glyph's antialiased edge.
                    if candidate.x0 > graphic_limit.x0:
                        candidate.x0 = (candidate.x0 + required.x0) / 2
                    if candidate.x1 < graphic_limit.x1:
                        candidate.x1 = (candidate.x1 + required.x1) / 2
                    if candidate.y0 > graphic_limit.y0:
                        candidate.y0 = (candidate.y0 + required.y0) / 2
                    if candidate.y1 < graphic_limit.y1:
                        candidate.y1 = (candidate.y1 + required.y1) / 2
                    mask = candidate
        return mask

    def _measure_ink(self, device: _PublicInk) -> None:
        rotation = self.page.rotation
        m = fitz.mupdf
        try:
            if rotation:
                self.page.set_rotation(0)
            m.fz_run_page_contents(self.page.this, device, m.FzMatrix(), m.FzCookie())
            m.fz_close_device(device)
        finally:
            if rotation:
                self.page.set_rotation(rotation)
        if device.error:
            raise device.error
        if device.index != len(self.glyphs):
            raise UserFacingError(POSITION_ERROR.format(self.page.number + 1))

    def _public_overhangs(self) -> list[fitz.Rect]:
        if self.overhangs is None:
            device = _PublicInk(self)
            self._measure_ink(device)
            self.overhangs = device.bounds
            self.ink_bounds = device.ink_bounds
        return self.overhangs

    def _trim_margin(self, box: fitz.Rect, mask: fitz.Rect, other: fitz.Rect) -> None:
        # Choose a separating edge before reducing a kerned character's box.
        if other.x1 <= box.x0:
            mask.x0 = max(mask.x0, other.x1)
        elif other.x0 >= box.x1:
            mask.x1 = min(mask.x1, other.x0)
        elif other.y1 <= box.y0:
            mask.y0 = max(mask.y0, other.y1)
        elif other.y0 >= box.y1:
            mask.y1 = min(mask.y1, other.y0)
        elif other.x0 < box.x0 and other.x1 <= box.x1:
            mask.x0 = max(mask.x0, other.x1)
        elif other.x1 > box.x1 and other.x0 >= box.x0:
            mask.x1 = min(mask.x1, other.x0)
        elif other.y0 < box.y0 and other.y1 <= box.y1:
            mask.y0 = max(mask.y0, other.y1)
        elif other.y1 > box.y1 and other.y0 >= box.y0:
            mask.y1 = min(mask.y1, other.y0)
        else:
            raise UserFacingError(CLIPPED_TEXT_ERROR.format(self.page.number + 1))


class _TextRemovalFilter(fitz.mupdf.PdfSanitizeFilterOptions2):
    """Delete only selected instances in the verified, static page stream."""

    def __init__(self, page: fitz.Page, expected: PageText, selected: set[int]) -> None:
        super().__init__()
        self.use_virtual_text_filter()
        self.before = expected
        self.selected = selected
        self.index = 0
        self.transform = page.transformation_matrix
        self.error: Optional[Exception] = None
        self.reason = POSITION_ERROR.format(page.number + 1)

    def text_filter(self, ctx: Any, ucs: Any, n: int, trm: Any, ctm: Any, box: Any,
                    mode: int, fill: float, stroke: float) -> int:
        if self.error:
            return 0
        try:
            i = self.index
            self.index += 1
            if i % 256 == 0:
                check_deadline()
            if (n != 1 or i >= len(self.before.text) or mode != self.before.modes[i]
                    or fitz.mupdf.pint_value(ucs) != ord(self.before.text[i])):
                raise UserFacingError(self.reason)
            x = ctm.a * trm.e + ctm.c * trm.f + ctm.e
            y = ctm.b * trm.e + ctm.d * trm.f + ctm.f
            origin = fitz.Point(x, y) * self.transform
            if (abs(origin.x - self.before.origins[2 * i]) > 0.1
                    or abs(origin.y - self.before.origins[2 * i + 1]) > 0.1):
                raise UserFacingError(self.reason)
            return int(i in self.selected)
        except Exception as exc:
            # Never let the native director log or swallow a Python error.
            self.error = exc
            return 0

    def apply(self, page: fitz.Page) -> PageText:
        after = self.before.without(self.selected)
        opts = fitz._make_PdfFilterOptions(instance_forms=1, sanitize=1, sopts=self)
        native = fitz._as_pdf_page(page.this)
        fitz.mupdf.pdf_filter_page_contents(native.doc(), native, opts)
        if self.error:
            raise self.error
        if self.index != len(self.before.text):
            raise UserFacingError(self.reason)
        check_pdf_errors(page.number)
        return after


@dataclass(frozen=True)
class TextStreamMatch:
    letters: list[Letter]
    approximate: bool


def _unique_in_order(values: Sequence[Any]) -> list[Any]:
    """Return values with order preserved and duplicates removed."""

    result: list[Any] = []
    for value in values:
        if value not in result:
            result.append(value)
    return result


def _coerce_bool(value: object, field_name: str) -> bool:
    """Validate a boolean setting."""

    if isinstance(value, bool):
        return value
    raise ValueError(f"{field_name} must be a boolean")


def _coerce_string(value: object, field_name: str) -> str:
    """Validate a string setting."""

    if isinstance(value, str):
        return value
    raise ValueError(f"{field_name} must be a string")


def _coerce_float(value: object, field_name: str) -> float:
    """Validate a numeric setting and convert it to float."""

    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{field_name} must be a number")
    return float(value)


def _coerce_int(value: object, field_name: str) -> int:
    """Validate an integer setting."""

    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field_name} must be an integer")
    return value


def normalize_settings(settings: Optional[Mapping[str, object]]) -> RedactionSettings:
    """Validate incoming settings and return a normalized backend settings object."""

    raw = dict(settings or {})

    ocr_mode = _coerce_string(raw.get("ocr_mode", "local"), "ocr_mode")
    if ocr_mode not in ALLOWED_OCR_MODES:
        raise ValueError(f"ocr_mode must be one of {sorted(ALLOWED_OCR_MODES)}")

    redaction_scope = _coerce_string(raw.get("redaction_scope", "normal"), "redaction_scope")
    if redaction_scope not in ALLOWED_REDACTION_SCOPES:
        raise ValueError(f"redaction_scope must be one of {sorted(ALLOWED_REDACTION_SCOPES)}")

    export_dpi = _coerce_int(raw.get("export_dpi", 150), "export_dpi")
    if export_dpi not in ALLOWED_EXPORT_DPI:
        raise ValueError(f"export_dpi must be one of {sorted(ALLOWED_EXPORT_DPI)}")

    fuzzy_match_enabled = _coerce_bool(raw.get("fuzzy_match_enabled", False), "fuzzy_match_enabled")
    fuzzy_match_threshold = _coerce_float(raw.get("fuzzy_match_threshold", DEFAULT_FUZZY_THRESHOLD), "fuzzy_match_threshold")
    if not 0 <= fuzzy_match_threshold <= 1:
        raise ValueError("fuzzy_match_threshold must be between 0 and 1")

    paddle_api_url = _coerce_string(raw.get("paddle_api_url", ""), "paddle_api_url")
    paddle_token = _coerce_string(raw.get("paddle_token", ""), "paddle_token")
    baidu_api_key = _coerce_string(raw.get("baidu_api_key", ""), "baidu_api_key")
    baidu_secret_key = _coerce_string(raw.get("baidu_secret_key", ""), "baidu_secret_key")

    if ocr_mode == "paddle":
        if not paddle_token.strip():
            raise ValueError("paddle_token is required for paddle mode")
        paddle_api_url = validate_paddle_api_url(paddle_api_url)
    if ocr_mode == "baidu" and (not baidu_api_key.strip() or not baidu_secret_key.strip()):
        raise ValueError("baidu_api_key and baidu_secret_key are required for baidu mode")

    return RedactionSettings(
        ocr_mode=ocr_mode,
        redaction_scope=redaction_scope,
        paddle_api_url=paddle_api_url,
        paddle_token=paddle_token,
        baidu_api_key=baidu_api_key,
        baidu_secret_key=baidu_secret_key,
        export_dpi=export_dpi,
        fuzzy_match_enabled=fuzzy_match_enabled,
        fuzzy_match_threshold=fuzzy_match_threshold,
    )


def _ocr_http_failure(message: str, error: Exception) -> UserFacingError:
    if isinstance(error, requests.HTTPError) and error.response is not None and error.response.status_code in (401, 403):
        return UserFacingError(f"{message} (HTTP {error.response.status_code})")
    return UserFacingError(message)


class PDFProcessor:
    """Process PDFs for text extraction, redaction, and export."""

    def __init__(self) -> None:
        self._ocr_cache: dict[str, dict[str, Any]] = {}
        self._temp_files: list[str] = []
        self._baidu_token_cache: dict[str, Any] = {}

    def cleanup(self) -> None:
        """Delete tracked temporary files and directories."""

        for path in self._temp_files:
            self._remove_path(path)
        self._temp_files = []

    def _remove_path(self, path: str) -> None:
        """Delete a single file or directory if it still exists."""

        try:
            if os.path.isfile(path):
                os.remove(path)
            elif os.path.isdir(path):
                shutil.rmtree(path)
        except OSError as exc:
            log_event('cleanup.failed', error=exc)

    @staticmethod
    def _fits_ocr_budget(page: fitz.Page, dpi: int) -> bool:
        width: float = page.rect.width * dpi / 72
        height: float = page.rect.height * dpi / 72
        return (0 < width <= MAX_OCR_PIXELS and 0 < height <= MAX_OCR_PIXELS
                and math.ceil(width) * math.ceil(height) <= MAX_OCR_PIXELS)

    @classmethod
    def _scan_dpi(cls, page: fitz.Page, requested: int) -> int:
        """Use the highest supported resolution within budget, never below 150 DPI."""
        for dpi in sorted(ALLOWED_EXPORT_DPI | {requested}, reverse=True):
            if dpi <= requested and cls._fits_ocr_budget(page, dpi):
                return dpi
        raise UserFacingError("OCR page too large")

    def _get_page_ocr_data(self, page: fitz.Page, dpi: int = 300,
                           *, png: bytes | None = None) -> dict[str, Any]:
        """Run local OCR for a page and return normalized token metadata."""

        check_deadline()
        if png is None:
            dpi = self._scan_dpi(page, dpi)
            png = page.get_pixmap(dpi=dpi).tobytes("png")
        return {**read_ocr_data(png), "scale_to_pdf": 72.0 / dpi}

    @staticmethod
    def _has_outline_candidates(page: fitz.Page) -> bool:
        """Find possible outlined text while screening out ordinary table geometry."""

        paint = {kind for kind, _ in page.get_bboxlog()}
        if "fill-shade" in paint:
            return True
        if not paint.intersection({"fill-path", "stroke-path"}):
            return False

        compact_fills: set[tuple[float, float, float, float]] = set()
        for drawing in page.get_cdrawings():
            check_deadline()
            items = drawing.get("items", [])
            rectangles: Iterable[tuple[float, float, float, float]]
            if all(item[0] == "re" for item in items):
                rectangles = (item[1] for item in items)
            elif all(item[0] == "l" and (item[1][0] == item[2][0] or item[1][1] == item[2][1])
                     for item in items):
                if drawing["type"] == "s" and not drawing.get("closePath") and all(
                    first[2] != second[1] for first, second in zip(items, items[1:])
                ):
                    continue  # Separate horizontal and vertical rules, such as a table grid.
                if not (len(items) == 4 and all(item[1] != item[2] for item in items)
                        and all(items[index - 1][2] == item[1] for index, item in enumerate(items))):
                    return True
                corners = {item[1] for item in items}
                if not (len(corners) == 4 and len({x for x, _ in corners}) == len({y for _, y in corners}) == 2):
                    return True
                rectangles = (drawing["rect"],)
            else:
                return True

            if drawing["type"] == "s" or drawing.get("fill_opacity") == 0:
                continue
            # Several compact fills can be the dots of a typeface. Wide
            # backgrounds and stroked cell borders still use the fast path.
            for bounds in rectangles:
                check_deadline()
                x0, y0, x1, y1 = bounds
                width, height = x1 - x0, y1 - y0
                shorter_side = min(width, height)
                if 0 < shorter_side and max(width, height) <= OUTLINE_COMPACT_RECTANGLE_ASPECT * shorter_side:
                    compact_fills.add(bounds)
                    if len(compact_fills) >= OUTLINE_COMPACT_RECTANGLE_COUNT:
                        return True
        return False

    @staticmethod
    def _render_outline_ocr_image(page: fitz.Page, dpi: int) -> bytes | None:
        """Render non-text paint in the unrotated visible page coordinates."""

        if not PDFProcessor._fits_ocr_budget(page, dpi):
            return None
        mupdf = fitz.mupdf
        native_page = mupdf.fz_load_page(page.parent.this, page.number)
        scale = mupdf.fz_scale(dpi / 72, dpi / 72)
        bounds = mupdf.fz_round_rect(mupdf.fz_transform_rect(mupdf.fz_bound_page(native_page), scale))
        pixmap = mupdf.fz_new_pixmap_with_bbox(mupdf.fz_device_gray(), bounds, mupdf.FzSeparations(), 0)
        mupdf.fz_clear_pixmap_with_value(pixmap, 255)
        device = mupdf.fz_new_draw_device(scale, pixmap)
        device.m_internal.fill_text = None
        device.m_internal.stroke_text = None
        try:
            mupdf.fz_run_page(native_page, device, mupdf.FzMatrix(), mupdf.FzCookie())
        finally:
            mupdf.fz_close_device(device)
        buffer = mupdf.fz_new_buffer_from_pixmap_as_png(pixmap, mupdf.FzColorParams())
        check_pdf_errors(page.number)
        return bytes(mupdf.fz_buffer_extract_copy(buffer))

    def _get_outline_ocr_data(self, page: fitz.Page, settings: RedactionSettings) -> tuple[dict[str, Any] | None, WarningDict | None]:
        """Check native-text pages locally, without adding cloud OCR requests."""

        rotation = page.rotation
        try:
            if rotation:
                page.set_rotation(0)
            if not self._has_outline_candidates(page):
                return None, None
            check_deadline()
            png = self._render_outline_ocr_image(page, settings.export_dpi)
        finally:
            if rotation:
                page.set_rotation(rotation)
        if png is None:
            warning = _warning("outline_text", "", [], "本页尺寸过大，部分文字可能未被识别。请降低识别分辨率后重试。",
                "可见文字可能以图形保存，原生文字搜索可能遗漏。",
                "请对照原件核对本页，或降低识别分辨率后重试。", "page")
            data = None
        else:
            data = self._get_page_ocr_data(page, dpi=settings.export_dpi, png=png)
            warning = _warning("outline_text", "", [], "本页部分文字可能未被识别，请核对原件。",
                "同一关键词在本页其他位置的命中只覆盖报告标出的区域。",
                "请对照原件核对本页的轮廓文字。", "page")
        warning["page"] = page.number + 1
        return data, warning

    def _get_baidu_token(self, api_key: str, secret_key: str) -> str:
        """Return a cached Baidu OCR token or fetch a fresh one."""

        cache = self._baidu_token_cache
        if cache.get("token") and time.time() < cache.get("expires_at", 0):
            return str(cache["token"])

        url = "https://aip.baidubce.com/oauth/2.0/token"
        data = {
            "grant_type": "client_credentials",
            "client_id": api_key,
            "client_secret": secret_key,
        }
        try:
            http_response = requests.post(url, data=data, timeout=request_timeout(10), allow_redirects=False)
            if 300 <= http_response.status_code < 400:
                http_response.close()
                raise UserFacingError("Baidu token redirects are not allowed")
            http_response.raise_for_status()
            response = http_response.json()
            if not isinstance(response, dict):
                raise ValueError("Baidu returned an invalid token response")
            if "error" in response:
                if response["error"] == "invalid_client":
                    raise UserFacingError("Baidu token error: invalid client key")
                raise UserFacingError("Baidu token error")
            token = response["access_token"]
            if not isinstance(token, str) or not token.strip():
                raise ValueError("Baidu returned no access token")
            expires_at = time.time() + int(response.get("expires_in", 2592000)) - 60
            cache.update(token=token, expires_at=expires_at)
            return token
        except (requests.RequestException, KeyError, ValueError) as exc:
            raise _ocr_http_failure("Failed to get Baidu token", exc) from exc

    def _get_page_ocr_data_baidu(
        self,
        page: fitz.Page,
        api_key: str,
        secret_key: str,
        dpi: int = 150,
    ) -> dict[str, Any]:
        """Run Baidu OCR for a page and return normalized token metadata."""

        if not api_key or not secret_key:
            raise ValueError("api_key and secret_key cannot be empty")
        dpi = self._scan_dpi(page, dpi)
        pix = page.get_pixmap(dpi=dpi, alpha=False)
        check_pdf_errors(page.number)
        image_b64 = base64.b64encode(pix.tobytes("png")).decode()
        token = self._get_baidu_token(api_key, secret_key)
        url = f"https://aip.baidubce.com/rest/2.0/ocr/v1/general?access_token={token}"
        try:
            for attempt in range(2):
                http_response = requests.post(url, data={"image": image_b64, "detect_direction": "false"}, timeout=request_timeout(30), allow_redirects=False)
                if 300 <= http_response.status_code < 400:
                    http_response.close()
                    raise UserFacingError("Baidu OCR redirects are not allowed")
                http_response.raise_for_status()
                response = http_response.json()
                if not isinstance(response, dict):
                    raise ValueError("Baidu OCR returned an invalid response")
                if response.get("error_code") == 18 and attempt == 0:
                    wait_for(1)
                    continue
                break
            if "error_code" in response:
                if response["error_code"] in (110, 111):
                    raise UserFacingError("Baidu OCR error: invalid access token")
                raise UserFacingError("Baidu OCR error")
            if not isinstance(response.get("words_result"), list):
                raise ValueError("Baidu OCR returned no valid words_result")
            tokens: list[dict[str, Any]] = []
            for index, item in enumerate(response["words_result"]):
                location = item["location"]
                tokens.append(
                    {
                        "text": item["words"],
                        "x": float(location["left"]),
                        "y": float(location["top"]),
                        "w": float(location["width"]),
                        "h": float(location["height"]),
                        "line_id": f"line-{index}",
                        "block_id": "",  # This response identifies lines, not paragraphs.
                        "source": "baidu",
                        "coarse": True,
                    }
                )
            wait_for(0.15)
            return {"tokens": tokens, "scale_to_pdf": 72.0 / dpi}
        except (requests.RequestException, KeyError, ValueError, TypeError) as exc:
            raise _ocr_http_failure("Failed to call Baidu OCR", exc) from exc

    def _fetch_paddle_all_pages(
        self,
        file_path: str,
        api_url: str,
        token: str,
        dpi: int = 150,
        progress_callback: Optional[ProgressCallback] = None,
    ) -> list[dict[str, Any]]:
        """Fetch Paddle OCR results for a full PDF and cache line/block metadata."""

        import json as json_module

        normalized_path = os.path.normpath(file_path)
        try:
            base_url = normalize_paddle_url(api_url.strip(), base=True)
        except ValueError as exc:
            raise UserFacingError("PaddleOCR requires a valid https service URL") from exc
        headers = {"Authorization": f"bearer {token}"}
        try:
            job_url = f"{base_url.rstrip('/')}/api/v2/ocr/jobs"
            for attempt in range(5):
                report_progress('ocr', f'正在提交 OCR 任务（第{attempt + 1}次）')
                with open(normalized_path, "rb") as handle:
                    response = paddle_request(
                        "POST", job_url,
                        headers=headers,
                        data={
                            "model": "PaddleOCR-VL-1.5",
                            "optionalPayload": json_module.dumps({
                                "useDocOrientationClassify": False,
                                "useDocUnwarping": False,
                            }),
                        },
                        files={"file": handle},
                        timeout=request_timeout(30),
                    )
                if response.status_code == 200:
                    break
                error_payload = (
                    response.json()
                    if response.headers.get("content-type", "").startswith("application/json")
                    else {}
                )
                if error_payload.get("code") == 10010:
                    wait_for((attempt + 1) * 10)
                    continue
                if response.status_code in (401, 403):
                    raise UserFacingError(f"PaddleOCR job submit failed (HTTP {response.status_code})")
                raise UserFacingError("PaddleOCR job submit failed")
            else:
                raise UserFacingError("PaddleOCR job submit failed: queue full after 5 retries")

            job_id = response.json()["data"]["jobId"]
            if not isinstance(job_id, str) or not job_id:
                raise ValueError("PaddleOCR returned an invalid job ID")
            poll_url = f"{job_url}/{quote(job_id, safe='')}"

            jsonl_url = ""
            poll_started = time.monotonic()
            for attempt in range(120):
                if progress_callback:
                    progress_callback(f"PaddleOCR 处理中...（已等待{int(time.monotonic() - poll_started)}秒）")
                wait_for(5)
                poll_response = paddle_request("GET", poll_url, headers=headers, timeout=request_timeout(15))
                poll_response.raise_for_status()
                state = poll_response.json()["data"]["state"]
                if state == "done":
                    jsonl_url = poll_response.json()["data"]["resultUrl"]["jsonUrl"]
                    break
                if state == "failed":
                    raise UserFacingError("PaddleOCR job failed")
            else:
                raise UserFacingError("PaddleOCR job did not complete within 120 polls")

            result_response = paddle_request("GET", jsonl_url, timeout=request_timeout(30))
            result_response.raise_for_status()
            lines = result_response.text.strip().split("\n")
            pages: list[dict[str, Any]] = []
            for line in lines:
                if not line.strip():
                    continue
                result = json_module.loads(line).get("result", {})
                for page_index, layout_result in enumerate(result.get("layoutParsingResults", [])):
                    pruned = layout_result.get("prunedResult", {})
                    # Boxes must describe the original rendered page. A cloud
                    # rotation or nonlinear unwarping cannot be undone by the
                    # PDF page's derotation matrix alone.
                    preprocessing = pruned.get("doc_preprocessor_res") or {}
                    preprocessing_settings = preprocessing.get("model_settings", {})
                    angle = preprocessing.get("angle")
                    if (
                        preprocessing_settings.get("use_doc_unwarping")
                        or angle not in (None, -1, 0)
                        or (preprocessing_settings.get("use_doc_orientation_classify") and angle is None)
                        or (pruned.get("model_settings", {}).get("use_doc_preprocessor") and not preprocessing)
                    ):
                        raise UserFacingError("PaddleOCR returned transformed page coordinates; disable orientation and unwarping")
                    image_width = float(pruned.get("width") or 0)
                    image_height = float(pruned.get("height") or 0)
                    tokens: list[dict[str, Any]] = []
                    blocks = pruned.get("parsing_res_list")
                    if not isinstance(blocks, list):
                        raise UserFacingError("PaddleOCR returned an incomplete page result")
                    for block_index, block in enumerate(blocks):
                        if not isinstance(block, dict) or not isinstance(block.get("block_content"), str):
                            raise UserFacingError("PaddleOCR returned an incomplete page result")
                        content = block["block_content"].strip()
                        if not content:
                            continue
                        bbox = block.get("block_bbox", [0, 0, 0, 0])
                        bx1, by1, bx2, by2 = [float(value) for value in bbox]
                        block_width = bx2 - bx1
                        block_height = by2 - by1
                        block_id = f"page-{page_index}-block-{block_index}"
                        lines_in_block = [entry for entry in content.split("\n") if entry.strip()] or [content]
                        line_height = block_height / len(lines_in_block) if lines_in_block else block_height
                        for line_index, line_text in enumerate(lines_in_block):
                            line_y = by1 + line_index * line_height
                            tokens.append(
                                {
                                    "text": line_text,
                                    "x": bx1,
                                    "y": line_y,
                                    "w": block_width,
                                    "h": line_height,
                                    "line_id": f"{block_id}-line-{line_index}",
                                    "block_id": block_id,
                                    "source": "paddle",
                                    "coarse": True,
                                }
                            )
                    pages.append({"tokens": tokens, "img_w": image_width, "img_h": image_height})
            return pages
        except (requests.RequestException, KeyError, ValueError) as exc:
            raise _ocr_http_failure("Failed to call PaddleOCR", exc) from exc

    def _get_page_ocr_data_by_mode(self, page: fitz.Page, settings: RedactionSettings, page_key: str) -> dict[str, Any]:
        """Return OCR data for a page according to the configured OCR mode."""

        if settings.ocr_mode == "baidu":
            return self._get_page_ocr_data_baidu(page, settings.baidu_api_key, settings.baidu_secret_key, dpi=settings.export_dpi)
        if settings.ocr_mode == "paddle":
            cached = self._ocr_cache.get(page_key)
            if cached is not None:
                return cached
            raise RuntimeError(f"PaddleOCR cache miss for page_key={page_key}. 请确保已调用预取。")

        return self._get_page_ocr_data(page, dpi=settings.export_dpi)

    def _normalize_for_match(self, text: str) -> str:
        """Normalize text for matching by removing all whitespace."""

        return "".join(character for character in text if not character.isspace())

    def _iter_match_positions(self, text: str, keyword: str) -> Iterator[int]:
        """Yield all exact match positions for keyword inside text."""

        if not text or not keyword:
            return
        start = 0
        while True:
            position = text.find(keyword, start)
            if position == -1:
                return
            yield position
            start = position + 1

    def _iter_approximate_ranges(self, text: str, keyword: str, threshold: float) -> Iterator[tuple[int, int]]:
        """Yield approximate matches in a normalized text stream."""

        if not text or not keyword or len(keyword) < 4:
            return
        seen: set[tuple[int, int]] = set()
        target_length = len(keyword)
        exact_positions = list(self._iter_match_positions(text, keyword))
        min_length = max(1, target_length - 1)
        max_length = min(len(text), target_length + 1)
        for size in range(min_length, max_length + 1):
            exact_index = 0
            for start in range(0, len(text) - size + 1):
                end = start + size
                while exact_index < len(exact_positions) and exact_positions[exact_index] + target_length <= start:
                    exact_index += 1
                if exact_index < len(exact_positions) and exact_positions[exact_index] < end:
                    continue
                window = text[start:end]
                if difflib.SequenceMatcher(None, window, keyword).ratio() < threshold:
                    continue
                key = (start, end)
                if key in seen:
                    continue
                seen.add(key)
                yield key

    def _append_unique_rect(self, rects: list[fitz.Rect], rect: fitz.Rect) -> None:
        """Discard fully covered rectangles; preserve partial overlaps."""

        if any(existing.contains(rect) for existing in rects):
            return
        rects[:] = [existing for existing in rects if not rect.contains(existing)]
        rects.append(rect)

    def _search_text_stream(
        self, selection: TextSelection, keyword: str, approximate: bool = False,
        threshold: float = DEFAULT_FUZZY_THRESHOLD,
    ) -> list[TextStreamMatch]:
        # Whitespace-insensitive exact and approximate searches are case sensitive.
        key = self._normalize_for_match(keyword)
        source, stream = selection.normalized, selection.stream
        if approximate:
            ranges = sorted(self._iter_approximate_ranges(source, key, threshold))
        else:
            ranges = [(i, i + len(key)) for i in self._iter_match_positions(source, key)]
        spans: list[tuple[int, int]] = []
        for start, end in ranges:
            if approximate and any(g.line != stream[start].line for g in stream[start + 1:end]):
                continue
            if spans and start < spans[-1][1]:
                spans[-1] = spans[-1][0], max(end, spans[-1][1])
            else:
                spans.append((start, end))
        matches = [TextStreamMatch(stream[start:end], approximate) for start, end in spans]
        if not approximate:
            # Native literal matches are non-overlapping. Map both kinds of
            # exact hits to the same glyph instances before expanding scope.
            covered = {g.index for match in matches for g in match.letters}
            literal = " ".join(keyword.split()).translate(ASCII_LOWER)
            start = 0
            while literal:
                start = selection.native.find(literal, start)
                if start < 0:
                    break
                end = start + len(literal)
                letters = [g for g in selection.native_letters[start:end] if g is not None]
                if any(g.index not in covered for g in letters):
                    matches.append(TextStreamMatch(letters, False))
                start = end
        return matches

    def _pad_rect(self, rect: fitz.Rect, padding: float, page_width: float, page_height: float) -> fitz.Rect:
        """Pad a rectangle and clip it to the page bounds."""

        return fitz.Rect(
            max(0, rect.x0 - padding),
            max(0, rect.y0 - padding),
            min(page_width, rect.x1 + padding),
            min(page_height, rect.y1 + padding),
        )

    def _padding_for_scope(self, scope: str) -> float:
        """Return the configured padding for a redaction scope."""

        return {"strict": 1.0, "loose": 3.0}.get(scope, 2.0)

    def _page_derotation_matrix(self, page: Any) -> fitz.Matrix:
        """Map displayed points to the unrotated visible page origin."""

        matrix = getattr(page, "derotation_matrix", None)
        if matrix is None:
            return fitz.Matrix(1, 1)
        matrix = fitz.Matrix(matrix)
        bounds = page.rect * matrix
        # In PyMuPDF 1.24.14 the rotation matrix translations can omit
        # /UserUnit. Anchor the transformed visible bounds at (0, 0) instead
        # of trusting those unscaled translations or adding CropBox offsets.
        return fitz.Matrix(
            matrix.a, matrix.b, matrix.c, matrix.d,
            matrix.e - bounds.x0, matrix.f - bounds.y0,
        )

    def _find_text_rects(
        self, page: Any, keywords: Sequence[str], settings: RedactionSettings,
        match_details: Optional[list[tuple[str, fitz.Rect, bool]]] = None,
        *, selection: Optional[TextSelection] = None,
    ) -> tuple[list[fitz.Rect], list[WarningDict]]:
        selection = selection or TextSelection.read(page)
        page_rect = page.rect * self._page_derotation_matrix(page)
        scope = settings.redaction_scope
        padding = self._padding_for_scope(scope)
        warnings: list[WarningDict] = []
        parts = []
        for keyword in keywords:
            check_deadline()
            matches = self._search_text_stream(selection, keyword)
            if settings.fuzzy_match_enabled:
                matches.extend(self._search_text_stream(selection, keyword, True, settings.fuzzy_match_threshold))
            for match in matches:
                lines = list(dict.fromkeys(g.line for g in match.letters))
                if len(lines) > 1:
                    words = ["".join(g.text for g in selection.glyphs if g.line == row).strip() for row in lines]
                    warnings.append(_cross_line_warning(
                        keyword, words, f'关键词"{keyword}"跨越{len(words)}行，已按当前范围逐行打码，请复核各行。',
                    ))
                for box, targets in selection.fragments(match.letters, scope):
                    parts.append((keyword, box, targets, match.approximate))

        rects: list[fitz.Rect] = []
        for keyword, box, targets, approximate in parts:
            padded = self._pad_rect(box, padding, page_rect.width, page_rect.height)
            region = selection.protect(box, padded, targets=targets)
            self._append_unique_rect(selection.areas, box & region)
            if match_details is not None:
                match_details.append((keyword, region, approximate))
            self._append_unique_rect(rects, region)
        return rects, warnings

    def _native_redactions(
        self, page: fitz.Page, keywords: Sequence[str], settings: RedactionSettings,
        selection: TextSelection,
    ) -> NativeRedactions:
        details: list[tuple[str, fitz.Rect, bool]] = []
        masks: list[fitz.Rect] = []
        warnings: list[WarningDict] = []
        if selection.stream:
            selection.check_overprints()
            masks, warnings = self._find_text_rects(page, keywords, settings, details, selection=selection)
        check_pdf_errors(page.number)
        return NativeRedactions(selection.selected, selection.areas, masks, details, warnings)

    def _coerce_ocr_tokens(self, tokens: Sequence[OcrTokenLike]) -> list[OCRToken]:
        """Normalize mixed OCR token inputs into a consistent internal token structure."""

        normalized: list[OCRToken] = []
        current_line = 0
        line_anchor_y: Optional[float] = None
        line_height = 0.0

        for index, token in enumerate(tokens):
            if isinstance(token, Mapping):
                text = str(token.get("text", ""))
                x = float(token.get("x", 0))
                y = float(token.get("y", 0))
                w = float(token.get("w", 0))
                h = float(token.get("h", 0))
                line_id = str(token.get("line_id") or "")
                block_id = str(token.get("block_id") or "")
                source = str(token.get("source", "local"))
                coarse = bool(token.get("coarse", False))
            else:
                if len(token) < 5:
                    continue
                text = str(token[0])
                x = float(token[1])
                y = float(token[2])
                w = float(token[3])
                h = float(token[4])
                line_id = ""
                block_id = ""
                source = "local"
                coarse = False

            if not text:
                continue

            if not line_id:
                if line_anchor_y is None:
                    current_line += 1
                    line_anchor_y = y
                    line_height = h or 1
                elif abs(y - line_anchor_y) > max(line_height, h or 1) * 0.6:
                    current_line += 1
                    line_anchor_y = y
                    line_height = h or line_height or 1
                line_id = f"line-{current_line}"
            block_inferred = not block_id
            if not block_id:
                block_id = line_id

            normalized.append(
                OCRToken(
                    text=text,
                    x=x,
                    y=y,
                    w=w,
                    h=h,
                    line_id=line_id,
                    block_id=block_id,
                    source=source,
                    coarse=coarse,
                    block_inferred=block_inferred,
                )
            )
        return normalized

    def _build_ocr_char_stream(self, tokens: Sequence[OCRToken]) -> tuple[str, list[int]]:
        """Build a normalized character stream for OCR tokens."""

        stream_chars: list[str] = []
        token_indexes: list[int] = []
        for index, token in enumerate(tokens):
            for character in token.text:
                if character.isspace():
                    continue
                stream_chars.append(character)
                token_indexes.append(index)
        return "".join(stream_chars), token_indexes

    def _build_ocr_group_rects(self, tokens: Sequence[OCRToken], group: str) -> dict[str, fitz.Rect]:
        """Build union rectangles for OCR line or block groups."""

        result: dict[str, fitz.Rect] = {}
        for token in tokens:
            key = token.line_id if group == "line" else token.block_id
            rect = fitz.Rect(token.x, token.y, token.x + token.w, token.y + token.h)
            if key in result:
                result[key] = result[key] | rect
            else:
                result[key] = rect
        return result

    @staticmethod
    def _horizontal_rules(gray: Any, left: int, right: int, top: int, bottom: int) -> Any:
        return ((gray[top:bottom, left:right] < 160).mean(axis=1) > 0.9).nonzero()[0] + top

    @classmethod
    def _local_paragraphs(cls, lines: dict[str, fitz.Rect], gray: Any) -> dict[str, fitz.Rect]:
        """Map lines to shared bounds for expansion only, preserving OCR reading order."""
        blocks: list[tuple[fitz.Rect, fitz.Rect]] = []
        by_line: dict[str, fitz.Rect] = {}
        for key, line in sorted(lines.items(), key=lambda item: item[1].y0):
            for i in reversed(range(len(blocks))):
                block, previous = blocks[i]
                gap = line.y0 - previous.y1
                height = min(previous.height, line.height)
                if (-0.25 * height <= gap <= 0.75 * height
                        and abs(line.x0 - block.x0) <= 2 * line.height
                        and line.x0 < block.x1 and block.x0 < line.x1):
                    # A horizontal rule separating cells breaks a column of aligned text.
                    top = round((previous.y0 + previous.y1) / 2)
                    bottom = round((line.y0 + line.y1) / 2)
                    left, right = round(min(previous.x0, line.x0)), round(max(previous.x1, line.x1))
                    if cls._horizontal_rules(gray, left, right, top, bottom).size:
                        continue
                    block.include_rect(line)
                    blocks[i] = (block, line)
                    by_line[key] = block
                    break
            else:
                by_line[key] = fitz.Rect(line)
                blocks.append((by_line[key], line))
        return by_line

    def _needs_coarse_location(self, match: OCRMatch, tokens: Sequence[OCRToken], keyword: str) -> bool:
        """A partial hit in a coarse OCR box cannot isolate the matched characters."""

        normalized_keyword = self._normalize_for_match(keyword)
        return any(tokens[index].coarse and self._normalize_for_match(tokens[index].text) != normalized_keyword
                   for index in match.token_indexes)

    def _build_ocr_warning(self, keyword: str, line_ids: Sequence[str], scope: str,
                           tokens: Sequence[OCRToken]) -> WarningDict:
        """Describe the actual area covered by a coarse OCR box."""

        target = "文本块" if scope == "paragraph" else "整行"

        blocks = {token.block_id for token in tokens if token.line_id in line_ids}
        selected = [token for token in tokens if
                    (token.block_id in blocks if scope == "paragraph" else token.line_id in line_ids)]
        groups: dict[str, list[str]] = {}
        for token in selected:
            key = token.block_id if scope == "paragraph" else token.line_id
            groups.setdefault(key, []).append(token.text)
        lines = [" ".join(parts) for parts in groups.values()]
        warning = _warning("coarse_location", keyword, lines,
                        f'无法准确定位“{keyword}”，已遮盖{target}。',
                        "OCR仅提供粗粒度坐标，无法可靠定位到单字。",
                        "请检查该行或文本块是否覆盖完整敏感内容，同时确认公开文字是否被误遮盖。",
                        "block" if scope == "paragraph" else "line")
        for region, group_id in zip(warning["affectedRegions"], groups):
            region["id"] = group_id
        return warning

    def _find_ocr_exact_matches(self, tokens: Sequence[OCRToken], keyword: str) -> list[OCRMatch]:
        """Find exact OCR matches either within a token or across contiguous tokens in a line."""

        normalized_keyword = self._normalize_for_match(keyword)
        if not normalized_keyword:
            return []

        matches: list[OCRMatch] = []
        tokens_by_line: dict[str, list[int]] = {}
        for index, token in enumerate(tokens):
            tokens_by_line.setdefault(token.line_id, []).append(index)

        for line_indexes in tokens_by_line.values():
            line_tokens = [tokens[index] for index in line_indexes]
            stream_text, token_index_by_char = self._build_ocr_char_stream(line_tokens)
            for start in self._iter_match_positions(stream_text, normalized_keyword):
                end = start + len(normalized_keyword)
                matched_local_indexes = token_index_by_char[start:end]
                if not matched_local_indexes:
                    continue
                matched_indexes = tuple(_unique_in_order([line_indexes[index] for index in matched_local_indexes]))
                rects = [
                    fitz.Rect(tokens[index].x, tokens[index].y, tokens[index].x + tokens[index].w, tokens[index].y + tokens[index].h)
                    for index in matched_indexes
                ]
                matches.append(
                    OCRMatch(
                        rect=fitz.Rect(
                            min(rect.x0 for rect in rects),
                            min(rect.y0 for rect in rects),
                            max(rect.x1 for rect in rects),
                            max(rect.y1 for rect in rects),
                        ),
                        token_indexes=matched_indexes,
                        line_ids=tuple(_unique_in_order([tokens[index].line_id for index in matched_indexes])),
                        block_ids=tuple(_unique_in_order([tokens[index].block_id for index in matched_indexes])),
                    )
                )
        return matches

    def _find_ocr_cross_line_matches(
        self, tokens: Sequence[OCRToken], keyword: str,
    ) -> tuple[list[OCRMatch], list[WarningDict]]:
        """Join only adjacent, geometrically aligned lines in reading order."""

        groups: list[list[int]] = []
        seen_lines: set[str] = set()
        for index, token in enumerate(tokens):
            if not groups or tokens[groups[-1][0]].line_id != token.line_id:
                if token.line_id in seen_lines:
                    return [], []  # Interleaved line identities have ambiguous order.
                seen_lines.add(token.line_id)
                groups.append([])
            groups[-1].append(index)

        runs: list[list[int]] = []
        previous: Optional[tuple[list[int], fitz.Rect]] = None
        for indexes in groups:
            entries = [tokens[index] for index in indexes]
            valid = all(math.isfinite(value) for token in entries for value in (token.x, token.y, token.w, token.h))
            valid = valid and all(token.w > 0 and token.h > 0 for token in entries)
            valid = valid and all(left.x <= right.x for left, right in zip(entries, entries[1:]))
            if not valid:
                previous = None
                continue
            rect = fitz.Rect(min(t.x for t in entries), min(t.y for t in entries),
                             max(t.x + t.w for t in entries), max(t.y + t.h for t in entries))
            join = False
            if previous:
                previous_indexes, prior = previous
                combined = [tokens[index] for index in previous_indexes + indexes]
                inferred = all(token.block_inferred for token in combined)
                same_block = not any(token.block_inferred for token in combined) and len({t.block_id for t in combined}) == 1
                height = min(prior.height, rect.height)
                gap = rect.y0 - prior.y1
                join = (inferred or same_block) and max(prior.height, rect.height) <= height * 2
                join = join and rect.y0 >= prior.y0 + height * 0.5 and -height * 0.25 <= gap <= height * 1.5
                join = join and abs(rect.x0 - prior.x0) <= height * 2 and min(prior.x1, rect.x1) > max(prior.x0, rect.x0)
            if join:
                runs[-1].extend(indexes)
            else:
                runs.append(list(indexes))
            previous = indexes, rect

        matches: list[OCRMatch] = []
        warnings: list[WarningDict] = []
        seen: set[tuple[int, ...]] = set()
        normalized_keyword = self._normalize_for_match(keyword)
        line_text = {tokens[group[0]].line_id: " ".join(tokens[i].text for i in group) for group in groups}
        for run in runs:
            stream, mapping = self._build_ocr_char_stream([tokens[index] for index in run])
            for start in self._iter_match_positions(stream, normalized_keyword):
                matched_indexes = tuple(_unique_in_order([run[i] for i in mapping[start:start + len(normalized_keyword)]]))
                line_ids = tuple(_unique_in_order([tokens[i].line_id for i in matched_indexes]))
                if len(line_ids) < 2 or matched_indexes in seen:
                    continue
                seen.add(matched_indexes)
                for line_id in line_ids:
                    selected = tuple(i for i in matched_indexes if tokens[i].line_id == line_id)
                    entries = [tokens[i] for i in selected]
                    rect = fitz.Rect(min(t.x for t in entries), min(t.y for t in entries),
                                     max(t.x + t.w for t in entries), max(t.y + t.h for t in entries))
                    matches.append(OCRMatch(rect, selected, (line_id,), tuple(_unique_in_order([t.block_id for t in entries]))))
                warnings.append(_cross_line_warning(keyword, [line_text[line] for line in line_ids],
                    f'关键词"{keyword}"跨越{len(line_ids)}行，已按各行分别打码，请复核识别内容与阅读顺序。'))
        return matches, warnings

    def _find_ocr_approximate_matches(
        self, tokens: Sequence[OCRToken], keyword: str, threshold: float,
    ) -> list[OCRMatch]:
        """Find approximate OCR matches inside a single line."""

        normalized_keyword = self._normalize_for_match(keyword)
        if not normalized_keyword:
            return []

        matches: list[OCRMatch] = []
        tokens_by_line: dict[str, list[int]] = {}
        for index, token in enumerate(tokens):
            tokens_by_line.setdefault(token.line_id, []).append(index)

        for line_indexes in tokens_by_line.values():
            line_tokens = [tokens[index] for index in line_indexes]
            stream_text, token_index_by_char = self._build_ocr_char_stream(line_tokens)
            for start, end in self._iter_approximate_ranges(stream_text, normalized_keyword, threshold):
                matched_local_indexes = token_index_by_char[start:end]
                if not matched_local_indexes:
                    continue
                matched_indexes = tuple(_unique_in_order([line_indexes[index] for index in matched_local_indexes]))
                rects = [
                    fitz.Rect(tokens[index].x, tokens[index].y, tokens[index].x + tokens[index].w, tokens[index].y + tokens[index].h)
                    for index in matched_indexes
                ]
                match = OCRMatch(
                    rect=fitz.Rect(
                        min(rect.x0 for rect in rects),
                        min(rect.y0 for rect in rects),
                        max(rect.x1 for rect in rects),
                        max(rect.y1 for rect in rects),
                    ),
                    token_indexes=matched_indexes,
                    line_ids=tuple(_unique_in_order([tokens[index].line_id for index in matched_indexes])),
                    block_ids=tuple(_unique_in_order([tokens[index].block_id for index in matched_indexes])),
                    approximate=True,
                )
                if not any(existing.rect.intersects(match.rect) and existing.line_ids == match.line_ids for existing in matches):
                    matches.append(match)
        return matches

    def _find_ocr_rects_with_warnings(
        self,
        tokens: Sequence[OcrTokenLike],
        keyword: str,
        page_height: float,
        page_width: float,
        scale_to_pdf: float,
        settings: RedactionSettings,
        scale_y_to_pdf: Optional[float] = None,
        match_details: Optional[list[tuple[fitz.Rect, fitz.Rect, bool]]] = None,
        gray: Any = None,
        page_paragraphs: Optional[dict[str, fitz.Rect]] = None,
    ) -> tuple[list[fitz.Rect], list[WarningDict]]:
        """Find OCR redaction rectangles and warnings under the configured scope."""

        normalized_tokens = self._coerce_ocr_tokens(tokens)
        if not normalized_tokens:
            return [], []
        scale_y = scale_to_pdf if scale_y_to_pdf is None else scale_y_to_pdf

        matches = self._find_ocr_exact_matches(normalized_tokens, keyword)
        cross_matches, warnings = self._find_ocr_cross_line_matches(normalized_tokens, keyword)
        matches.extend(cross_matches)
        if settings.fuzzy_match_enabled:
            matches.extend(self._find_ocr_approximate_matches(
                normalized_tokens, keyword, settings.fuzzy_match_threshold,
            ))

        if not matches:
            return [], warnings

        line_rects: dict[str, fitz.Rect] = {}
        block_rects = page_paragraphs if page_paragraphs is not None else {}
        rects: list[fitz.Rect] = []

        for match in matches:
            raw_rect = fitz.Rect(match.rect)
            scope = settings.redaction_scope
            if self._needs_coarse_location(match, normalized_tokens, keyword):
                # A line-only response cannot identify or expand to a paragraph.
                if scope != "paragraph" or any(normalized_tokens[i].block_inferred for i in match.token_indexes):
                    scope = "line"
                warnings.append(self._build_ocr_warning(keyword, match.line_ids, scope, normalized_tokens))

            if scope == "line":
                if not line_rects:
                    line_rects = self._build_ocr_group_rects(normalized_tokens, group="line")
                group_rects = [line_rects[line_id] for line_id in match.line_ids if line_id in line_rects]
            elif scope == "paragraph":
                if not block_rects:
                    if gray is not None:
                        line_rects = self._build_ocr_group_rects(normalized_tokens, group="line")
                        block_rects.update(self._local_paragraphs(line_rects, gray))
                    else:
                        block_rects = self._build_ocr_group_rects(normalized_tokens, group="block")
                group_rects = [block_rects[block_id] for block_id in match.block_ids if block_id in block_rects]
            else:
                group_rects = [raw_rect]

            padding = self._padding_for_scope(settings.redaction_scope)
            for group_rect in group_rects:
                scaled_rect = group_rect * fitz.Matrix(scale_to_pdf, scale_y)
                padded = self._pad_rect(scaled_rect, padding, page_width, page_height)
                if gray is not None:
                    target = (padded if group_rect is raw_rect else
                              self._pad_rect(raw_rect * scale_to_pdf, padding, page_width, page_height))
                    fit_local_span(gray, normalized_tokens, match.token_indexes, raw_rect,
                                   target, scale_to_pdf, settings.redaction_scope == "loose")
                    padded = (padded | target) & fitz.Rect(0, 0, page_width, page_height)
                    if settings.redaction_scope == "paragraph":
                        # Stop extra padding before a cell border, never inside the text box.
                        left, right = round(group_rect.x0), round(group_rect.x1)
                        above = self._horizontal_rules(gray, left, right, int(padded.y0 / scale_y), round(group_rect.y0))
                        below = self._horizontal_rules(gray, left, right, round(group_rect.y1), math.ceil(padded.y1 / scale_y))
                        if above.size:
                            padded.y0 = min(scaled_rect.y0, (above[-1] + 2) * scale_y)
                        if below.size:
                            padded.y1 = max(scaled_rect.y1, (below[0] - 1) * scale_y)
                self._append_unique_rect(rects, padded)
                if match_details is not None:
                    match_details.append((scaled_rect, padded, match.approximate))

        return rects, warnings

    @staticmethod
    def _page_has_inline_images(page: fitz.Page) -> bool:
        """Inspect content tokens, not image digests, on the pinned MuPDF."""

        # get_image_info(xrefs=True) associates by pixel digest: an inline
        # image can inherit an unrelated XObject's xref. MuPDF's lexer skips
        # comments and strings and lets us stop at BI before binary image data.
        # Include nested Form streams. Unused Forms may conservatively reject
        # an image hit, which is preferable to losing unrelated image content.
        streams = [page.read_contents()]
        streams.extend(page.parent.xref_stream(xref) for xref in
                       {entry[0] for entry in page.get_xobjects()})
        mupdf = fitz.mupdf
        for data in streams:
            buffer = mupdf.fz_new_buffer_from_copied_data(data)
            stream = mupdf.fz_open_buffer(buffer)
            lexbuf = mupdf.PdfLexbuf(256)
            while True:
                token = mupdf.pdf_lex(stream, lexbuf)
                if token == mupdf.PDF_TOK_EOF:
                    break
                if token == mupdf.PDF_TOK_KEYWORD and lexbuf.m_internal.scratch == "BI":
                    return True
        return False

    def _visible_page_copy(
        self, source: fitz.Document, *, mappings: Optional[GeneratedMappings] = None,
    ) -> tuple[fitz.Document, list[list[fitz.Quad]], list[bool], dict[str, Any], list[PageText]]:
        """Rewrite visible drawing operations without grafting private objects."""

        if not source.is_pdf:
            raise RuntimeError("仅支持PDF文件")
        if source.needs_pass:
            raise UserFacingError("PDF password required")
        if source.xref_get_key(source.pdf_catalog(), "AcroForm/XFA")[0] != "null":
            raise UserFacingError("暂不支持XFA动态表单，请先生成静态PDF副本")
        pdf = fitz._as_pdf_document(source)
        for xref in range(1, source.xref_length()):
            # Sparse cross-reference tables can leave object numbers unassigned.
            if not fitz.mupdf.pdf_object_exists(pdf, xref):
                continue
            kind = source.xref_get_key(xref, "Type")[1]
            field_type = source.xref_get_key(xref, "FT")[1]
            if (
                kind in ("/Sig", "/DocTimeStamp")
                or source.xref_get_key(xref, "V/Type")[1] in ("/Sig", "/DocTimeStamp")
                or (field_type == "/Sig" and source.xref_get_key(xref, "V")[0] != "null")
                or (source.xref_get_key(xref, "ByteRange")[0] == "array"
                    and source.xref_get_key(xref, "Contents")[0] == "string")
                or (source.xref_get_key(xref, "V/ByteRange")[0] == "array"
                    and source.xref_get_key(xref, "V/Contents")[0] == "string")
            ):
                raise UserFacingError("暂不处理带数字签名的PDF，请先生成无签名的静态副本")

        expected: list[PageText] = []
        geometry: list[tuple[Any, Any, int, float]] = []
        redactions: list[list[fitz.Quad]] = []
        inline_pages: list[bool] = []
        summary: dict[str, Any] = {"policy": "visible-page-content", "form_fields": 0,
                                   "annotations": 0, "applied_redactions": 0}
        for page in source.pages():
            mupdf = fitz.mupdf
            page_object = mupdf.pdf_lookup_page_obj(pdf, page.number)
            unit_object = mupdf.pdf_dict_gets(page_object, "UserUnit")
            if mupdf.pdf_is_null(unit_object):
                unit = 1.0
            elif mupdf.pdf_is_number(unit_object):
                unit = float(mupdf.pdf_to_real(unit_object))
            else:
                raise RuntimeError("PDF页面缩放值无效")
            if not math.isfinite(unit) or unit <= 0:
                raise RuntimeError("PDF页面缩放值无效")
            geometry.append((fitz.Rect(page.mediabox), fitz.Rect(page.cropbox), page.rotation, unit))
            has_images = bool(page.get_image_info())
            inline_pages.append(has_images and self._page_has_inline_images(page))
            page_redactions: list[fitz.Quad] = []
            source_rotation = page.rotation
            try:
                # The pinned engine also misreports annotation rectangles for
                # non-unit UserUnit on rotated pages. Read them at rotation 0.
                page.set_rotation(0)
                summary["form_fields"] += len(list(page.widgets() or []))
                for annotation in list(page.annots() or []):
                    if annotation.type[0] == mupdf.PDF_ANNOT_REDACT:
                        # A rendering rewrite alone would turn this into an
                        # overlay. Keep its deletion intent and apply it below.
                        vertices = annotation.vertices
                        if vertices:
                            if len(vertices) % 4:
                                raise RuntimeError("PDF打码区域的四点坐标不完整")
                            page_redactions.extend(fitz.Quad(vertices[start:start + 4])
                                                   for start in range(0, len(vertices), 4))
                        else:
                            rect = annotation.rect
                            page_redactions.append(fitz.Quad(rect.tl, rect.tr, rect.bl, rect.br))
                        page.delete_annot(annotation)
                    else:
                        summary["annotations"] += 1
            finally:
                page.set_rotation(source_rotation)
            # The image inventory skips zero-opacity paint. Observe actual
            # image and stencil operations even on apparently empty pages.
            expected.append(PageText.read(page, check_images=True, source=True))
            redactions.append(page_redactions)
            summary["applied_redactions"] += len(page_redactions)

        # Rendering to a new PDF keeps drawing operations and current visible
        # appearances, not the source's metadata, forms, Names/AF or actions.
        # Unlike bake(), it respects Invisible/Hidden/NoView annotations and
        # the active layer configuration. Restore the original page geometry.
        encoded = self._render_visible_pdf(source, pages=enumerate(expected), mappings=mappings)
        with fitz.open(stream=encoded, filetype="pdf") as visible, fitz.open() as clean:
            for page in visible:
                self._clear_outside_image_pixels(page)
                check_pdf_errors(page.number)
            summary["font_programs"] = self._clean_font_metadata(visible)
            for index, (media, crop, rotation, unit) in enumerate(geometry):
                page = clean.new_page(width=media.width, height=media.height)
                page.set_mediabox(media)
                page.set_cropbox(crop)
                clean.xref_set_key(page.xref, "UserUnit", str(unit))
                page = clean.reload_page(page)
                if visible[index].get_contents():
                    page.show_pdf_page(page.rect, visible, index, rotate=rotation)
                page.set_rotation(rotation)
            clean.set_metadata({})
            # Decode images before Flate compression so passthrough JPEG EXIF
            # and other compressed-image wrappers cannot retain private data.
            data = clean.tobytes(garbage=4, deflate=True, expand=1)
        return fitz.open(stream=data, filetype="pdf"), redactions, inline_pages, summary, expected

    @staticmethod
    def _render_visible_pdf(
        source: fitz.Document, *, pages: Iterable[tuple[int, PageText]],
        prune_empty: bool = False, mappings: Optional[GeneratedMappings] = None,
        vector_areas: Sequence[fitz.Rect] = (), backgrounds: Sequence[tuple[fitz.Rect, ...]] = (),
    ) -> bytes:
        """Pinned MuPDF PDF-device conversion with invisible text disabled."""

        mupdf = fitz.mupdf
        output = mupdf.PdfDocument()
        output_mappings = OutputMappings(mappings if mappings is not None else GeneratedMappings())
        for index, expected in pages:
            check_deadline()
            page = mupdf.fz_load_page(source.this, index)
            bounds = mupdf.fz_bound_page(page)
            device, resources, contents = mupdf.pdf_page_write(output, bounds)
            # 1.24.14's convert_to_pdf writes ignored text as visible glyphs.
            # Disable that callback for page content AND nested appearances.
            device.m_internal.ignore_text = None
            # The display list omits clips whose enclosed drawing operations
            # were all removed. The writer and observer need the same input.
            # Display lists also discard complete runs with no ink. Keep
            # those spaces and the original clips only on verified viewports.
            preserve_spaces = prune_empty and " " in expected.text and _StructuralClips.needs_direct(page)
            display = mupdf.fz_new_display_list_from_page(page) if prune_empty and not preserve_spaces else None

            def run(target: Any) -> None:
                try:
                    if display is None:
                        mupdf.fz_run_page(page, target, mupdf.FzMatrix(), mupdf.FzCookie())
                    else:
                        mupdf.fz_run_display_list(display, target, mupdf.FzMatrix(), bounds, mupdf.FzCookie())
                finally:
                    mupdf.fz_close_device(target)
                check_pdf_errors(index)

            clip_vectors = not prune_empty and expected.clipped_vectors
            vector_device = (VectorRewrite(device, vector_areas, fitz.Rect(bounds) if clip_vectors else None, backgrounds)
                             if vector_areas or clip_vectors else None)
            if vector_device is None:
                run(device)
            else:
                try:
                    run(vector_device)
                finally:
                    vector_device.release_clips()
                    mupdf.fz_close_device(device)
                check_pdf_errors(index)
            if expected.text:
                replay = TextReplay(POSITION_ERROR.format(index + 1))
                replay.bind(output_mappings, resources,
                            supplementary=any(ord(char) > 0xFFFF for char in expected.text))
                run(replay)
                replay.restore(output, resources, contents)
            if expected.shades:
                # The pinned PDF device emits one shading per paint in drawing
                # order but drops its optional BBox. Restore only the four numbers.
                shades = mupdf.pdf_dict_gets(resources, "Shading")
                if mupdf.pdf_dict_len(shades) != len(expected.shades):
                    raise UserFacingError(SHADE_ERROR.format(index + 1))
                for i, (box, _) in enumerate(expected.shades):
                    if not box.is_infinite:
                        shade = mupdf.pdf_dict_get_val(shades, i)
                        mupdf.pdf_dict_puts(shade, "BBox", mupdf.pdf_new_rect(output, mupdf.FzRect(*box)))
            obj = mupdf.pdf_add_page(output, bounds, 0, resources, contents)
            # Generated transparency Forms inherit these resources. With the
            # indirect page dictionary, MuPDF's sanitizer treats a nested
            # reuse as recursion and drops the inner image reference.
            mupdf.pdf_dict_puts(obj, "Resources", resources)
            mupdf.pdf_insert_page(output, -1, obj)
        output_mappings.finish(output)
        options = mupdf.PdfWriteOptions()
        options.do_garbage = 4
        options.do_compress = options.do_compress_images = options.do_compress_fonts = 1
        options.do_sanitize = options.do_clean = 1
        buffer = mupdf.fz_new_buffer(8192)
        target = mupdf.FzOutput(buffer)
        mupdf.pdf_write_document(output, target, options)
        target.fz_close_output()
        check_pdf_errors()
        return bytes(mupdf.fz_buffer_extract_copy(buffer))

    @staticmethod
    def _check_redacted_vectors(
        page: fitz.Page, rects: Sequence[Union[fitz.Rect, fitz.Quad]], *, after: bool = False,
        previous_areas: Sequence[fitz.Rect] = (),
    ) -> VectorSplit:
        """Reject unsafe removal; return the proved geometry for the replay."""
        if not rects:
            return False, ()
        quads = [rect if isinstance(rect, fitz.Quad)
                 else fitz.Quad(rect.tl, rect.tr, rect.bl, rect.br) for rect in rects]
        envelopes = [quad.rect for quad in quads]
        axis_aligned = all({(p.x, p.y) for p in (q.ul, q.ur, q.ll, q.lr)} ==
                           {(p.x, p.y) for p in (r.tl, r.tr, r.bl, r.br)}
                           for q, r in zip(quads, envelopes))
        split_needed = False
        split_clip_conflict = False

        def covered(bounds: fitz.Rect, quad: fitz.Quad) -> bool:
            polygon = (quad.ul, quad.ur, quad.lr, quad.ll)
            for point in (bounds.tl, bounds.tr, bounds.br, bounds.bl):
                crosses = [(b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
                           for a, b in zip(polygon, (*polygon[1:], polygon[0]))]
                if not (all(value >= 0 for value in crosses) or all(value <= 0 for value in crosses)):
                    return False
            return True

        drawings = page.get_drawings(extended=True)
        backgrounds = split_backgrounds(drawings, envelopes, previous_areas) if not after and axis_aligned else {}
        simple_lines: dict[int, fitz.Rect] = {}
        splittable: set[int] = set()
        filled_rectangles: dict[int, list[fitz.Rect]] = {}
        for drawing in drawings:
            check_deadline()
            items = drawing.get("items", [])
            if drawing.get("type") == "clip" and (after or axis_aligned):
                points = []
                for item in items:
                    if item[0] not in ("l", "c", "re", "qu"):
                        if after:
                            raise UserFacingError(f"第{page.number + 1}页裁剪图形无法安全处理，已停止处理。")
                        split_clip_conflict = True
                        continue
                    for value in item[1:]:
                        if isinstance(value, fitz.Point):
                            points.append(value)
                        elif isinstance(value, fitz.Rect):
                            points.extend((value.tl, value.tr, value.br, value.bl))
                        elif isinstance(value, fitz.Quad):
                            points.extend((value.ul, value.ur, value.lr, value.ll))
                if not points or not all(math.isfinite(value) for point in points for value in (point.x, point.y)):
                    if after:
                        raise UserFacingError(f"第{page.number + 1}页裁剪图形范围无效，已停止处理。")
                    split_clip_conflict = True
                    continue
                bounds = fitz.Rect(min(point.x for point in points), min(point.y for point in points),
                                   max(point.x for point in points), max(point.y for point in points))
                overlaps = [area for area in envelopes if bounds.intersects(area)]
                if overlaps:
                    # The page/Form viewport is structural. Its four edges are
                    # outside the selected region; other clip geometry can
                    # encode the sensitive shape even after all paint is gone.
                    corners = {(point.x, point.y) for point in (bounds.tl, bounds.tr, bounds.br, bounds.bl)}
                    rectangular = (
                        len(items) == 1 and items[0][0] in ("re", "qu")
                        and {(point.x, point.y) for point in points} == corners
                    ) or (
                        len(items) == 4 and all(item[0] == "l" and
                            (item[1].x == item[2].x or item[1].y == item[2].y) for item in items)
                        and {(point.x, point.y) for point in points} == corners
                    )
                    if not (rectangular and (bounds.contains(page.rect)
                            or all(bounds.contains(area) for area in overlaps))):
                        if after:
                            raise UserFacingError(f"第{page.number + 1}页裁剪图形与打码区域相交，已停止处理。")
                        split_clip_conflict = True
            seq = drawing.get("seqno")
            if drawing.get("type") == "f" and isinstance(seq, int):
                if items and all(item[0] == "re" for item in items):
                    filled_rectangles[seq] = [item[1] for item in items]
                if drawing.get("fill_opacity") == 1 and (drawing_rect(drawing) is not None or seq in backgrounds):
                    splittable.add(seq)
            if (drawing.get("type") == "s" and len(items) == 1 and items[0][0] == "l"
                    and not drawing.get("closePath") and isinstance(drawing.get("seqno"), int)):
                width = float(drawing.get("width", 0))
                if math.isfinite(width) and width > 0:
                    a, b = items[0][1:]
                    if (a != b and (a.x == b.x or a.y == b.y)
                            and drawing.get("stroke_opacity") == 1
                            and drawing.get("lineCap") == (0, 0, 0)
                            and drawing.get("dashes") == "[] 0"):
                        splittable.add(drawing["seqno"])
                    # A single segment has no miter join. One line width
                    # conservatively contains every cap style without MuPDF's
                    # unrelated 10x miter expansion into nearby selected text.
                    simple_lines[drawing["seqno"]] = fitz.Rect(min(a.x, b.x) - width, min(a.y, b.y) - width,
                                                               max(a.x, b.x) + width, max(a.y, b.y) + width)

        for sequence, (kind, coordinates) in enumerate(page.get_bboxlog()):
            if kind not in ("fill-path", "stroke-path", "fill-shade"):
                continue
            check_deadline()
            bounds = simple_lines.get(sequence, fitz.Rect(coordinates)) if kind == "stroke-path" else fitz.Rect(coordinates)
            if not all(math.isfinite(value) for value in (bounds.x0, bounds.y0, bounds.x1, bounds.y1)) or bounds.is_infinite:
                raise UserFacingError(f"第{page.number + 1}页图形范围无效，已停止处理。")
            # Hairlines can have zero area while their path still carries data.
            if bounds.is_empty:
                bounds = fitz.Rect(bounds.x0 - 0.001, bounds.y0 - 0.001,
                                   bounds.x1 + 0.001, bounds.y1 + 0.001)
            parts = filled_rectangles.get(sequence, [bounds]) if kind == "fill-path" else [bounds]
            if not any(part.intersects(area) for part in parts for area in envelopes):
                continue
            if after:
                if kind == "stroke-path" and sequence in splittable:
                    # The generic cap expansion reaches beyond a butt end.
                    # Check the real stroke against all masks below.
                    split_needed = True
                    continue
                raise UserFacingError(f"第{page.number + 1}页图形未能安全移除，已停止处理。")
            if kind == "fill-shade" or not any(covered(bounds, quad) for quad in quads):
                if axis_aligned and sequence in splittable:
                    split_needed = True
                else:
                    raise UserFacingError(f"第{page.number + 1}页图形跨越打码区域，已停止处理。")
        if split_needed and (split_clip_conflict or not can_split_rules(page, envelopes, after=after)):
            raise UserFacingError(f"第{page.number + 1}页图形跨越打码区域，已停止处理。")
        return split_needed, tuple(backgrounds.values()) if split_needed else ()

    @staticmethod
    def _rectangular_prior(rects: Sequence[fitz.Quad]) -> list[fitz.Rect]:
        return [q.rect for q in rects if {(p.x, p.y) for p in (q.ul, q.ur, q.ll, q.lr)} ==
                {(p.x, p.y) for p in (q.rect.tl, q.rect.tr, q.rect.bl, q.rect.br)}]

    def _check_inline_overlap(
        self, page: fitz.Page, rects: Sequence[Union[fitz.Rect, fitz.Quad]],
        source_inline: bool, images: Sequence[Mapping[str, Any]],
    ) -> None:
        image_hit = any(
            (rect.rect if isinstance(rect, fitz.Quad) else rect).intersects(fitz.Rect(info["bbox"]))
            for info in images for rect in rects
        )
        if image_hit and (source_inline or self._page_has_inline_images(page)):
            raise UserFacingError(f"第{page.number + 1}页图像无法安全地局部打码，本次未生成结果；请先转换该PDF。")

    def _apply_page_redactions(
        self, page: fitz.Page, rects: Sequence[Union[fitz.Rect, fitz.Quad]], source_inline: bool = False,
        *, mask_rects: Optional[Sequence[Union[fitz.Rect, fitz.Quad]]] = None,
        expected: PageText, selected: Optional[set[int]] = None, prior: bool = False,
        native_only: bool = False, mappings: Optional[GeneratedMappings] = None,
        split_vectors: Optional[VectorSplit] = None, previous_areas: Sequence[fitz.Rect] = (),
    ) -> PageText:
        if rects and not native_only:
            self._check_inline_overlap(page, rects, source_inline, page.get_image_info())
        rotation = page.rotation
        try:
            page.set_rotation(0)
            # Retain the proved partition before removal can delete an old mask.
            split_needed, backgrounds = (self._check_redacted_vectors(page, rects, previous_areas=previous_areas)
                                         if split_vectors is None else split_vectors)
            vector_areas = [r.rect if isinstance(r, fitz.Quad) else r for r in rects] if split_needed else []
            if selected:
                expected = _TextRemovalFilter(page, expected, selected).apply(page)
            for rect in rects:
                page.add_redact_annot(rect, fill=None)
            if rects:
                page.apply_redactions(fitz.mupdf.PDF_REDACT_IMAGE_PIXELS,
                                      fitz.mupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
                                      fitz.mupdf.PDF_REDACT_TEXT_REMOVE if prior else fitz.mupdf.PDF_REDACT_TEXT_NONE)
                # Remove now-empty clip scopes before checking retained
                # geometry. This also handles a Form viewport intersecting a
                # padded keyword or entirely covered by an existing Redact.
                encoded = self._render_visible_pdf(
                    page.parent, pages=[(page.number, expected)], prune_empty=True,
                    mappings=mappings, vector_areas=vector_areas, backgrounds=backgrounds,
                )
                with fitz.open(stream=encoded, filetype="pdf") as visible:
                    contents = page.parent.get_new_xref()
                    page.parent.update_object(contents, "<<>>")
                    page.parent.update_stream(contents, b"")
                    page.set_contents(contents)
                    page.parent.xref_set_key(page.xref, "Resources", "<<>>")
                    if visible[0].get_contents():
                        page.show_pdf_page(page.rect, visible, 0)
                self._check_redacted_vectors(page, rects, after=True)
            masks = rects if mask_rects is None else mask_rects
            if masks:
                shape = page.new_shape()
                for rect in masks:
                    shape.draw_quad(rect if isinstance(rect, fitz.Quad) else fitz.Quad(rect.tl, rect.tr, rect.bl, rect.br))
                    shape.finish(color=None, fill=(0, 0, 0))
                shape.commit()
        finally:
            page.set_rotation(rotation)

        if rects:
            expected.verify(page)
        return expected

    def _review_region(
        self, page: fitz.Page, rect: Union[fitz.Rect, fitz.Quad], origin: str,
        keywords: Sequence[str], identifier: str,
    ) -> Optional[dict[str, Any]]:
        """Describe the visible mask, in displayed-page normalized coordinates.

        This is geometry from an applied mask, not another text search. Use
        the inverse of our UserUnit-corrected derotation, including quads from
        source Redact annotations. Clip the polygon, not its bounding box.
        """
        quad = rect if isinstance(rect, fitz.Quad) else fitz.Quad(rect.tl, rect.tr, rect.bl, rect.br)
        matrix = ~self._page_derotation_matrix(page)
        frame = page.rect
        polygon = [[(point.x - frame.x0) / frame.width, (point.y - frame.y0) / frame.height]
                   for point in (corner * matrix for corner in (quad.ul, quad.ur, quad.lr, quad.ll))]
        if not all(math.isfinite(value) for point in polygon for value in point):
            raise ValueError("遮盖位置无效，本次未生成结果")
        for axis, boundary, direction in ((0, 0.0, 1), (0, 1.0, -1), (1, 0.0, 1), (1, 1.0, -1)):
            clipped: list[list[float]] = []
            for start, end in zip(polygon, polygon[1:] + polygon[:1]):
                start_in = direction * (start[axis] - boundary) >= 0
                end_in = direction * (end[axis] - boundary) >= 0
                if start_in != end_in:
                    fraction = (boundary - start[axis]) / (end[axis] - start[axis])
                    intersection = [start[i] + fraction * (end[i] - start[i]) for i in (0, 1)]
                    intersection[axis] = boundary
                    clipped.append(intersection)
                if end_in:
                    clipped.append(end)
            polygon = clipped
        area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(polygon, polygon[1:] + polygon[:1]))) / 2
        if len(polygon) < 3 or area <= 0:
            return None
        return {"id": identifier, "page": page.number + 1, "origin": origin,
                "keywords": list(_unique_in_order(keywords)), "polygon": polygon}

    @staticmethod
    def _clear_outside_image_pixels(page: fitz.Page) -> None:
        """Remove image pixels beyond the visible viewport without touching text."""

        frame = page.rect
        bounds = fitz.Rect(frame)
        for info in page.get_image_info():
            bounds |= fitz.Rect(info["bbox"])
        strips = [fitz.Rect(bounds.x0, bounds.y0, frame.x0, bounds.y1),
                  fitz.Rect(frame.x1, bounds.y0, bounds.x1, bounds.y1),
                  fitz.Rect(frame.x0, bounds.y0, frame.x1, frame.y0),
                  fitz.Rect(frame.x0, frame.y1, frame.x1, bounds.y1)]
        outside = [rect for rect in strips if not rect.is_empty]
        for rect in outside:
            page.add_redact_annot(rect, fill=None)
        if outside:
            page.apply_redactions(fitz.mupdf.PDF_REDACT_IMAGE_PIXELS, fitz.mupdf.PDF_REDACT_LINE_ART_NONE,
                                  fitz.mupdf.PDF_REDACT_TEXT_NONE)

    @staticmethod
    def _clean_cff_metadata(cff: Any, name: str) -> None:
        cff.fontNames = [name if index == 0 else f"{name}-{index}" for index in range(len(cff.fontNames))]
        for top in cff.topDictIndex:
            for key in ("version", "Notice", "Copyright", "FullName", "FamilyName", "PostScript", "BaseFontName"):
                top.rawDict.pop(key, None)
                top.__dict__.pop(key, None)
            # Weight and ItalicAngle affect FreeType's style interpretation.
            # Keep only a standard weight label, never arbitrary descriptions.
            weight = str(getattr(top, "Weight", "Regular")).lower()
            top.Weight = next((label for label in ("Black", "Bold", "Light", "Medium")
                               if label.lower() in weight), "Regular")
            if "FontName" in top.rawDict or "FontName" in top.__dict__:
                top.FontName = name
            for index, fd in enumerate(getattr(top, "FDArray", [])):
                fd.FontName = f"{name}-{index}"

    def _clean_font_metadata(self, document: fitz.Document) -> int:
        """Use a font parser to clear descriptive tables without editing glyphs."""

        names: dict[int, str] = {}
        streams: dict[int, str] = {}
        for descriptor in range(1, document.xref_length()):
            for key in ("FontFile", "FontFile2", "FontFile3"):
                reference = document.xref_get_key(descriptor, key)
                if reference[0] != "xref":
                    continue
                xref = int(reference[1].split()[0])
                name = streams.get(xref, f"CLEANF+Sanitized{len(streams)}")
                if xref not in streams:
                    data = document.xref_stream(xref)
                    buffer = io.BytesIO()
                    try:
                        if data[:4] in (b"\x00\x01\x00\x00", b"OTTO", b"true"):
                            with TTFont(io.BytesIO(data), recalcBBoxes=False, recalcTimestamp=False) as font:
                                for tag in ("name", "meta", "DSIG", "FFTM", "Debg", "PfEd"):
                                    if tag in font:
                                        del font[tag]
                                if "head" in font:
                                    font["head"].created = font["head"].modified = 2082844800
                                if "OS/2" in font:
                                    font["OS/2"].achVendID = "NONE"
                                for tag in ("CFF ", "CFF2"):
                                    if tag in font:
                                        self._clean_cff_metadata(font[tag].cff, name)
                                font.save(buffer)
                        elif data and data[0] in (1, 2):
                            cff = CFFFontSet()
                            font_context = TTFont(recalcBBoxes=False)
                            cff.decompile(io.BytesIO(data), font_context)
                            self._clean_cff_metadata(cff, name)
                            cff.compile(buffer, font_context)
                        else:
                            raise ValueError("unsupported embedded font format")
                    except Exception as error:
                        raise UserFacingError("无法安全清理嵌入字体，请先生成标准静态PDF副本") from error
                    document.update_stream(xref, buffer.getvalue())
                    streams[xref] = name
                names[descriptor] = name
                document.xref_set_key(descriptor, "FontName", f"/{name}")
                document.xref_set_key(descriptor, "FontFamily", "null")
        mupdf = fitz.mupdf
        pdf = fitz._as_pdf_document(document)
        for xref in range(1, document.xref_length()):
            if document.xref_get_key(xref, "Type")[1] != "/Font":
                continue
            obj = mupdf.pdf_load_object(pdf, xref)
            descendant = mupdf.pdf_array_get(mupdf.pdf_dict_gets(obj, "DescendantFonts"), 0)
            owner = descendant if not mupdf.pdf_is_null(descendant) else obj
            descriptor = mupdf.pdf_to_num(mupdf.pdf_dict_gets(owner, "FontDescriptor"))
            if descriptor in names:
                document.xref_set_key(xref, "BaseFont", f"/{names[descriptor]}")
        return len(streams)

    def desensitize(
        self,
        file_path: str,
        keywords: Sequence[str],
        settings: Optional[Mapping[str, object]] = None,
        progress_callback: Optional[ProgressCallback] = None,
    ) -> dict[str, Any]:
        """Apply redactions to a PDF and return the temporary output path."""

        normalized_settings = normalize_settings(settings)
        report_progress('preparing', '正在准备文件…')
        normalized_path = os.path.normpath(file_path)
        if not keywords:
            raise ValueError("keywords cannot be empty")

        fd, output_path = tempfile.mkstemp(suffix=".pdf")
        os.close(fd)
        self._temp_files.append(output_path)
        self._ocr_cache = {}
        self._baidu_token_cache.clear()
        warnings: list[WarningDict] = []
        matched_keywords: set[str] = set()
        review_regions: list[dict[str, Any]] = []

        fitz.TOOLS.reset_mupdf_warnings()
        mappings = GeneratedMappings()
        with fitz.open(normalized_path) as source:
            clean_document, existing_redactions, source_inline, sanitization, expected = self._visible_page_copy(source, mappings=mappings)
        with ExitStack() as processing:
            # The serial worker can reuse the token across pages of this document.
            processing.callback(self._baidu_token_cache.clear)
            document = processing.enter_context(clean_document)
            check_pdf_errors()
            ocr_pages = set()
            native_pages: list[NativeRedactions] = []
            for index, prior_rects in enumerate(existing_redactions):
                check_deadline()
                page = document[index]
                cleaned_origins = expected[index].verify(page)
                if prior_rects:
                    # Existing annotations authorize geometric removal. Predict the
                    # retained text before asking MuPDF to apply their original quads.
                    original = TextSelection.read(page, expected[index])
                    quads = [fitz.JM_quad_from_py(rect) for rect in prior_rects]
                    removed = {g.index for g in original.glyphs
                               if any(fitz.mupdf.fz_is_quad_intersecting_quad(
                                   fitz.JM_quad_from_py(g.rect.quad), quad) for quad in quads)}
                    expected[index] = self._apply_page_redactions(
                        page, prior_rects, source_inline[index], mask_rects=[],
                        expected=expected[index].without(removed, before_prior=cleaned_origins), prior=True,
                        mappings=mappings,
                    )
                    for prior_rect in prior_rects:
                        region = self._review_region(document[index], prior_rect, "existing", [], f"r{len(review_regions) + 1}")
                        if region is not None:
                            review_regions.append(region)
                if (normalized_settings.ocr_mode != "local" and expected[index].clipped_vectors
                        and has_clipped_vectors(page)):
                    raise UserFacingError(f"第{index + 1}页裁剪图形无法安全处理，已停止处理。")
                images = page.get_image_info()
                if not expected[index].text.strip() or images:
                    ocr_pages.add(index)
                if normalized_settings.ocr_mode != "local":
                    plan = self._native_redactions(
                        page, keywords, normalized_settings, TextSelection.read(page, expected[index]),
                    )
                    native_pages.append(plan)
                    if plan.areas:
                        # OCR can cover a crossing vector with a larger area, but
                        # cannot undo an existing hit on an inline image.
                        if images:
                            self._check_inline_overlap(page, plan.areas, source_inline[index], images)
                            # MuPDF also reports shading as an image. Unlike a
                            # path, even a fully covered shade cannot be removed.
                            for kind, coords in page.get_bboxlog():
                                if kind != "fill-shade":
                                    continue
                                bounds = fitz.Rect(coords)
                                if bounds.is_infinite or any(area.intersects(bounds) for area in plan.areas):
                                    raise UserFacingError(f"第{index + 1}页渐变跨越打码区域，无法安全保留其他内容。")
                        elif index not in ocr_pages:
                            rotation = page.rotation
                            try:
                                page.set_rotation(0)
                                outlines = self._has_outline_candidates(page)
                                if not outlines or not self._fits_ocr_budget(page, normalized_settings.export_dpi):
                                    plan.split_vectors = self._check_redacted_vectors(
                                        page, plan.areas, previous_areas=self._rectangular_prior(prior_rects))
                                    # Oversized outline pages still need the skipped-OCR warning.
                                    plan.native_only = not outlines
                            finally:
                                page.set_rotation(rotation)
                check_pdf_errors(index)
            if normalized_settings.ocr_mode == "paddle" and ocr_pages:
                fd, ocr_path = tempfile.mkstemp(suffix=".pdf")
                os.close(fd)
                self._temp_files.append(ocr_path)
                mappings.prune(document, "PDF文字映射无法安全保留，已停止处理。")
                document.save(ocr_path, garbage=4, deflate=True)
                with fitz.open(ocr_path) as upload:
                    if upload.page_count != len(expected):
                        raise UserFacingError("PDF内容解析失败，已停止处理。")
                    for page in upload:
                        check_deadline()
                        expected[page.number].verify(page)
                        if expected[page.number].clipped_vectors and has_clipped_vectors(page):
                            raise UserFacingError(f"第{page.number + 1}页裁剪图形无法安全处理，已停止处理。")
                all_pages = self._fetch_paddle_all_pages(
                    ocr_path,
                    normalized_settings.paddle_api_url,
                    normalized_settings.paddle_token,
                    dpi=normalized_settings.export_dpi,
                    progress_callback=progress_callback,
                )
                if len(all_pages) != len(document):
                    raise ValueError("PaddleOCR page count does not match PDF")
                for page_index, page_data in enumerate(all_pages):
                    if page_index not in ocr_pages:
                        continue
                    pdf_page = document[page_index]
                    image_width = float(page_data.get("img_w") or 0)
                    image_height = float(page_data.get("img_h") or 0)
                    if not all(math.isfinite(size) and size > 0 for size in (image_width, image_height)):
                        raise ValueError("PaddleOCR returned invalid page image dimensions")
                    page_data["scale_to_pdf"] = float(pdf_page.rect.width) / image_width
                    page_data["scale_y_to_pdf"] = float(pdf_page.rect.height) / image_height
                    self._ocr_cache[f"{normalized_path}_{page_index}"] = page_data

            for page_num in range(len(document)):
                report_progress('redacting', f'正在处理第{page_num + 1}/{len(document)}页', page_num, len(document))
                page = document[page_num]
                ocr_bounds = page.rect
                ocr_to_pdf = self._page_derotation_matrix(page)
                selection = None
                if native_pages:
                    plan = native_pages[page_num]
                else:
                    selection = TextSelection.read(page, expected[page_num])
                    plan = self._native_redactions(page, keywords, normalized_settings, selection)
                page_redactions, keyword_details, page_warnings = plan.masks, plan.details, plan.warnings
                ocr_data: Optional[dict[str, Any]] = None
                if page_num in ocr_pages:
                    page_key = f"{normalized_path}_{page_num}"
                    ocr_data = self._get_page_ocr_data_by_mode(page, normalized_settings, page_key)
                elif not plan.native_only:
                    ocr_data, outline_warning = self._get_outline_ocr_data(page, normalized_settings)
                    if outline_warning is not None:
                        warnings.append(outline_warning)
                        ocr_bounds = ocr_bounds * ocr_to_pdf
                        ocr_to_pdf = fitz.Matrix(1, 1)
                if ocr_data is not None:
                    low_score_text = ocr_data.get("low_confidence_lines", [])
                    if low_score_text:
                        warning = _warning("low_confidence", "", low_score_text,
                            "本页有些字可能识别不准。",
                            "漏字或错字可能导致关键词没有被遮盖。",
                            "请对照原件逐页核对识别内容与打码结果。", "page")
                        warning["page"] = page_num + 1
                        warnings.append(warning)

                if ocr_data is not None:
                    page_paragraphs: dict[str, fitz.Rect] = {}
                    native_hits = keyword_details.copy()
                    for keyword in keywords:
                        check_deadline()
                        ocr_details: list[tuple[fitz.Rect, fitz.Rect, bool]] = []
                        _, ocr_warnings = self._find_ocr_rects_with_warnings(
                            tokens=ocr_data["tokens"],
                            keyword=keyword,
                            page_height=float(ocr_bounds.height),
                            page_width=float(ocr_bounds.width),
                            scale_to_pdf=float(ocr_data["scale_to_pdf"]),
                            settings=normalized_settings,
                            scale_y_to_pdf=ocr_data.get("scale_y_to_pdf"),
                            match_details=ocr_details,
                            gray=ocr_data.get("gray"),
                            page_paragraphs=page_paragraphs,
                        )
                        page_warnings.extend(ocr_warnings)
                        for box, mask, approximate in ocr_details:
                            box = box * ocr_to_pdf
                            # An online OCR hit needs the page geometry again,
                            # but must use the original native selection.
                            if selection is None:
                                selection = TextSelection.read(page, expected[page_num])
                                selection.selected = plan.selected
                            area = selection.protect(box, mask * ocr_to_pdf, ocr=True)
                            # Full-page OCR sees native text too. Reuse its mask only
                            # if it covers the OCR box and there is no other artwork.
                            native = next((rect for word, rect, _ in native_hits
                                           if word == keyword and rect.contains(box)), None)
                            if native is not None and not any(area.intersects(g) for g in selection.graphics):
                                keyword_details.append((keyword, native, approximate))
                                continue
                            self._append_unique_rect(plan.areas, area)
                            self._append_unique_rect(page_redactions, area)
                            keyword_details.append((keyword, area, approximate))

                for warning in page_warnings:
                    warning["page"] = page_num + 1
                    warnings.append(warning)
                matched_keywords.update(word for word, _, _ in keyword_details)
                expected[page_num] = self._apply_page_redactions(
                    page, plan.areas, source_inline[page_num],
                    mask_rects=[*existing_redactions[page_num], *page_redactions],
                    expected=expected[page_num], selected=plan.selected, native_only=plan.native_only,
                    split_vectors=plan.split_vectors if plan.native_only else None,
                    previous_areas=self._rectangular_prior(existing_redactions[page_num]),
                    mappings=mappings,
                )
                check_pdf_errors(page_num)
                for rect in page_redactions:
                    region = self._review_region(page, rect, "keyword",
                        [keyword for keyword, candidate, _ in keyword_details if rect.contains(candidate)],
                        f"r{len(review_regions) + 1}")
                    if region is not None:
                        kinds: dict[str, str] = {}
                        for word in region["keywords"]:
                            methods = {method for matched_word, candidate, method in keyword_details
                                       if word == matched_word and rect.contains(candidate)}
                            if methods:
                                kinds[word] = "mixed" if len(methods) > 1 else "approximate" if True in methods else "exact"
                        if kinds:
                            region["matchKinds"] = kinds
                        review_regions.append(region)
                if len(review_regions) > 100_000:
                    raise ValueError("遮盖区域过多，请减少要遮盖的文字或拆分文件后重试")
                report_progress('redacting', f'已处理{page_num + 1}/{len(document)}页', page_num + 1, len(document))

            # Redaction replaces page streams/images. Remove their discarded
            # originals from the file, not only from the visible page contents.
            report_progress('finalizing', '正在保存处理结果...')
            mappings.prune(document, "PDF文字映射无法安全保留，已停止处理。")
            document.save(output_path, garbage=4, deflate=True)

        for keyword in _unique_in_order(keywords):
            if keyword not in matched_keywords:
                warnings.append(_warning("no_match", keyword, [],
                    f'未找到“{keyword}”。',
                    "未找到不代表文件中没有敏感内容，可能有文字未被识别。",
                    "请核对原件和输入内容，必要时更换识别方式重试。", "document"))
        review = {"version": 1, "pageCount": len(existing_redactions), "regions": review_regions}
        report_progress('validating', '正在检查输出文件…')
        self._validate_final_output(output_path, review, expected)
        result: dict[str, Any] = {"output_path": output_path, "sanitization": sanitization, "review": review}
        if warnings:
            result["warnings"] = warnings
        return result

    @staticmethod
    def _validate_final_output(output_path: str, report: dict[str, Any], expected: Sequence[PageText]) -> None:
        """Check the closed, saved file before it can become an exportable result.

        This checks file/report integrity, not whether OCR found every secret.
        Content removal is independently covered by the final-file regressions.
        """
        invalid = "输出文件检查未通过，请重新处理"
        count, regions = report.get("pageCount"), report.get("regions")
        if (report.get("version") != 1 or type(count) is not int or count < 1
                or not isinstance(regions, list) or len(regions) > 100_000):
            raise ValueError(invalid)
        try:
            with fitz.open(output_path) as saved:
                if (not saved.is_pdf or saved.needs_pass or saved.is_repaired
                        or saved.page_count != count):
                    raise ValueError(invalid)
                for page in saved:
                    check_deadline()
                    if not all(math.isfinite(value) and value > 0 for value in (page.rect.width, page.rect.height)):
                        raise ValueError(invalid)
                    expected[page.number].verify(page)
                    if expected[page.number].clipped_vectors and has_clipped_vectors(page):
                        raise UserFacingError(f"第{page.number + 1}页裁剪图形无法安全处理，已停止处理。")
        except UserFacingError:
            raise
        except (RuntimeError, fitz.FileDataError, fitz.EmptyFileError) as error:
            raise ValueError(invalid) from error
        ids: set[str] = set()
        for region in regions:
            check_deadline()
            if not isinstance(region, dict):
                raise ValueError(invalid)
            page, identity, points = region.get("page"), region.get("id"), region.get("polygon")
            words, origin = region.get("keywords"), region.get("origin")
            if (type(page) is not int or not 1 <= page <= count or not isinstance(identity, str)
                    or not identity or identity in ids or origin not in ("keyword", "existing")
                    or not isinstance(words, list) or not all(isinstance(word, str) and word for word in words)
                    or (origin == "keyword" and not words) or (origin == "existing" and words)
                    or not isinstance(points, list) or not 3 <= len(points) <= 8):
                raise ValueError(invalid)
            kinds = region.get("matchKinds")
            if "matchKinds" in region and (origin != "keyword" or not isinstance(kinds, dict)
                    or any(word not in words or kind not in ("exact", "approximate", "mixed")
                           for word, kind in kinds.items())):
                raise ValueError(invalid)
            if not all(isinstance(point, (list, tuple)) and len(point) == 2
                       and all(type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 1
                               for value in point) for point in points):
                raise ValueError(invalid)
            area = abs(sum(point[0] * points[(i + 1) % len(points)][1]
                           - points[(i + 1) % len(points)][0] * point[1] for i, point in enumerate(points)))
            if area <= 0:
                raise ValueError(invalid)
            ids.add(identity)

    def export(self, file_path: str, format_type: str, *, dpi: int = 150) -> dict[str, str]:
        """Export each processed page as a PNG in a temporary ZIP."""

        report_progress('exporting', '正在生成导出文件...')
        if type(dpi) is not int or dpi not in ALLOWED_EXPORT_DPI:
            raise ValueError("dpi must be one of 150, 200, 300")
        if format_type != "png_zip":
            raise ValueError("Unsupported export format")

        # Keep only one intermediate PNG at a time.
        temp_dir = tempfile.mkdtemp()
        self._temp_files.append(temp_dir)
        png_file = os.path.join(temp_dir, "page.png")
        zip_path: str | None = None
        try:
            fd, zip_path = tempfile.mkstemp(suffix=".zip")
            self._temp_files.append(zip_path)
            os.close(fd)
            with fitz.open(os.path.normpath(file_path)) as document, zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
                for page_num in range(len(document)):
                    report_progress('exporting', f'正在渲染第{page_num + 1}/{len(document)}页', page_num, len(document))
                    page = document[page_num]
                    pix = page.get_pixmap(dpi=dpi)
                    pix.save(png_file)
                    del pix
                    check_deadline()
                    archive.write(png_file, f"page_{page_num + 1}.png")
                    os.remove(png_file)
                    report_progress('exporting', f'已渲染{page_num + 1}/{len(document)}页', page_num + 1, len(document))
            check_deadline()
        except BaseException:
            # No partial archive is returned or granted to Main. Keep the
            # tracked paths for the normal worker cleanup if removal fails.
            if zip_path is not None:
                self._remove_path(zip_path)
            raise
        finally:
            self._remove_path(temp_dir)

        return {"zip_path": zip_path}
