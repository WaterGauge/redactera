"""Limited geometry operations for the pinned MuPDF replay device.

Only filled rectangles and simple, solid, butt-ended axis-aligned rules
are split. Other paths are left to the existing removal/verification
boundary. A clip is never treated as physical removal.
"""
from __future__ import annotations

import math
from typing import Any, Iterable, Mapping, Optional, Sequence

from diagnostics import UserFacingError

import pymupdf as fitz

m = fitz.mupdf


def subtract(box: fitz.Rect, areas: Sequence[fitz.Rect], *, columns: bool = False) -> list[fitz.Rect]:
    parts = [box]
    for area in areas:
        next_parts = []
        for part in parts:
            hit = part & area
            if hit.is_empty:
                next_parts.append(part)
                continue
            # Separate untouched lengths of a rule first. Only the
            # short section alongside a partial cut changes thickness.
            if columns:
                pieces = (
                    fitz.Rect(part.x0, part.y0, hit.x0, part.y1),
                    fitz.Rect(hit.x1, part.y0, part.x1, part.y1),
                    fitz.Rect(hit.x0, part.y0, hit.x1, hit.y0),
                    fitz.Rect(hit.x0, hit.y1, hit.x1, part.y1),
                )
            else:
                pieces = (
                    fitz.Rect(part.x0, part.y0, part.x1, hit.y0),
                    fitz.Rect(part.x0, hit.y1, part.x1, part.y1),
                    fitz.Rect(part.x0, hit.y0, hit.x0, hit.y1),
                    fitz.Rect(hit.x1, hit.y0, part.x1, hit.y1),
                )
            next_parts.extend(p for p in pieces if not p.is_empty)
        parts = next_parts
    return parts


def _plain_rect(points: Sequence[fitz.Point]) -> Optional[fitz.Rect]:
    if len(points) == 5 and points[0] == points[-1]:
        points = points[:-1]
    if len(points) != 4:
        return None
    box = fitz.Rect(min(p.x for p in points), min(p.y for p in points),
                    max(p.x for p in points), max(p.y for p in points))
    if (box.is_empty or box.is_infinite or
            not all(math.isfinite(v) for v in (box.x0, box.y0, box.x1, box.y1)) or
            {(p.x, p.y) for p in points} != {(p.x, p.y) for p in _corners(box)} or
            not all(a.x == b.x or a.y == b.y for a, b in _edges(points))):
        return None
    return box


def drawing_rect(drawing: Mapping[str, Any]) -> Optional[fitz.Rect]:
    items = drawing.get("items", [])
    if len(items) == 1 and items[0][0] == "re":
        return _plain_rect(_corners(items[0][1]))
    if (len(items) == 4 and all(item[0] == "l" for item in items) and
            all(a[2] == b[1] for a, b in zip(items, (*items[1:], items[0])))):
        return _plain_rect([item[1] for item in items])
    return None


def split_backgrounds(drawings: Sequence[Mapping[str, Any]], areas: Sequence[fitz.Rect],
                      prior: Sequence[fitz.Rect] = ()) -> dict[int, tuple[fitz.Rect, ...]]:
    """Recognize an already cut rectangle by its actual visible complement.

    A compound fill by itself may be a sensitive outline. Only disjoint,
    equally wound rectangular pieces forming a solid rectangle together
    with prior black regions qualify. No producer or private marker is used.
    """
    masks: list[tuple[int, fitz.Rect]] = []
    candidates: dict[int, tuple[tuple[fitz.Rect, ...], bool]] = {}
    scopes: list[tuple[int, Optional[fitz.Rect]]] = []
    for drawing in drawings:
        level = drawing.get("level", 0)
        while scopes and scopes[-1][0] >= level:
            scopes.pop()
        kind = drawing.get("type")
        if kind in ("clip", "group"):
            scopes.append((level, drawing_rect(drawing) if kind == "clip" else None))
            continue
        if kind != "f" or drawing.get("fill_opacity") != 1:
            continue
        seq = drawing.get("seqno")
        if not isinstance(seq, int):
            continue
        black = (drawing.get("fill") == (0, 0, 0) and
                 all(clip is not None and clip.contains(drawing["rect"]) for _, clip in scopes))
        if black:
            rect = drawing_rect(drawing)
            if rect is not None:
                masks.append((seq, rect))
        items = drawing.get("items", [])
        if (len(items) < 2 or drawing.get("even_odd")
                or (not black and not any(drawing["rect"].intersects(area) for area in areas))
                or any(item[0] != "re" or item[2] != items[0][2] for item in items)):
            continue
        parts = tuple(item[1] for item in items)
        if (any(_plain_rect(_corners(part)) is None for part in parts) or
                any(a.intersects(b) for i, a in enumerate(parts) for b in parts[i+1:])):
            continue
        candidates[seq] = parts, black
    result = {}
    # Later black pieces may themselves be split by a subsequent mark.
    # Certify those first before using their actual, non-overlapping paint
    # as a part of an older background's geometric complement.
    for seq, (parts, black) in sorted(candidates.items(), reverse=True):
        box = fitz.Rect(parts[0])
        for part in parts[1:]:
            box |= part
        # Only the portions inside the bounding rectangle are relevant;
        # a black region must not cover retained paint from this compound.
        covered = [rect & box for n, rect in masks if n > seq and rect.intersects(box)]
        covered.extend(rect & box for rect in prior if rect.intersects(box))
        covered = [rect for rect in covered if not any(part.intersects(rect) for part in parts)]
        if covered and not subtract(box, [*parts, *covered]):
            result[seq] = parts
            if black:
                masks.extend((seq, part) for part in parts)
    return result


class PathPoints(fitz.mupdf.FzPathWalker2):
    def __init__(self, path: Any, ctm: Any) -> None:
        super().__init__()
        self.ctm = ctm
        self.parts: list[list[fitz.Point]] = []
        self.curved = False
        self.closed = False
        for name in ("moveto", "lineto", "curveto", "closepath"):
            getattr(self, "use_virtual_" + name)()
        m.ll_fz_walk_path(path, self.m_internal, self.m_internal)

    def moveto(self, ctx: Any, x: float, y: float) -> None:
        self.parts.append([])
        self.lineto(ctx, x, y)

    def lineto(self, ctx: Any, x: float, y: float) -> None:
        point = m.ll_fz_transform_point_xy(x, y, self.ctm)
        self.parts[-1].append(fitz.Point(point.x, point.y))

    def curveto(self, *args: Any) -> None:
        self.curved = True

    def closepath(self, ctx: Any) -> None:
        self.closed = True

    def polygon(self) -> Optional[list[fitz.Point]]:
        if self.curved or len(self.parts) != 1:
            return None
        points: list[fitz.Point] = []
        for point in self.parts[0]:
            if not points or points[-1] != point:
                points.append(point)
        if len(points) > 1 and points[0] == points[-1]:
            points.pop()
        if len(points) < 3 or len(points) > 8 or len({(p.x, p.y) for p in points}) != len(points):
            return None
        # A convex clip is the only nonrectangular clip we reconstruct.
        # Check every vertex against every directed edge; this excludes
        # self-intersection, concavity and winding ambiguities.
        for sign in (1, -1):
            if all(sign * _cross(a, b, p) >= 0 for a, b in _edges(points) for p in points):
                if any(_cross(a, b, p) != 0 for a, b in _edges(points) for p in points):
                    return points if sign == 1 else list(reversed(points))
        return None

    def rectangles(self) -> Optional[tuple[fitz.Rect, ...]]:
        if self.curved:
            return None
        boxes: list[fitz.Rect] = []
        winding: Optional[bool] = None
        for points in self.parts:
            rect = _plain_rect(points)
            if rect is None:
                return None
            this_winding = _cross(points[0], points[1], points[2]) > 0
            if winding is not None and this_winding != winding:
                return None
            winding = this_winding
            boxes.append(rect)
        return tuple(boxes)

    def line(self) -> Optional[tuple[fitz.Point, fitz.Point]]:
        if not self.curved and not self.closed and len(self.parts) == 1 and len(self.parts[0]) == 2:
            a, b = self.parts[0]
            if a != b and (a.x == b.x or a.y == b.y):
                return a, b
        return None


def native_rule(path: Any, stroke: Any, ctm: Any) -> Optional[tuple[fitz.Point, fitz.Point, float]]:
    # Do not convert dashes, caps, joined contours or non-uniform transforms.
    if (stroke.dash_len or stroke.start_cap or stroke.end_cap or stroke.dash_cap
            or stroke.linewidth <= 0 or not m.ll_fz_is_rectilinear(ctm)):
        return None
    scale_x, scale_y = math.hypot(ctm.a, ctm.b), math.hypot(ctm.c, ctm.d)
    if not scale_x or scale_x != scale_y:
        return None
    line = PathPoints(path, ctm).line()
    if line:
        return *line, stroke.linewidth * scale_x
    return None


def rule_box(a: fitz.Point, b: fitz.Point, width: float) -> fitz.Rect:
    # Intersections use native single-precision page coordinates. Both
    # operands must use the same representation to subtract a covered
    # strip exactly, including the long edges of a fractional-width rule.
    half = width / 2
    if a.y == b.y:
        bounds = min(a.x, b.x), a.y-half, max(a.x, b.x), a.y+half
    else:
        bounds = a.x-half, min(a.y, b.y), a.x+half, max(a.y, b.y)
    return fitz.Rect(m.ll_fz_make_rect(*bounds))


def _edges(points: Sequence[fitz.Point]) -> Iterable[tuple[fitz.Point, fitz.Point]]:
    return zip(points, (*points[1:], points[0]))


def _cross(a: fitz.Point, b: fitz.Point, p: fitz.Point) -> float:
    return float((b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x))


def _corners(box: fitz.Rect) -> list[fitz.Point]:
    return [box.tl, box.tr, box.br, box.bl]


def _intersect_polygon(points: list[fitz.Point], clip: Sequence[fitz.Point]) -> list[fitz.Point]:
    for a, b in _edges(clip):
        if not points:
            break
        result = []
        for start, end in _edges(points):
            x, y = _cross(a, b, start), _cross(a, b, end)
            if (x >= 0) != (y >= 0):
                result.append(start + (end-start) * (x / (x-y)))
            if y >= 0:
                result.append(end)
        points = result
    if len(points) < 3 or not any(_cross(a, b, p) != 0 for a, b in _edges(points) for p in points):
        return []
    return points


class ClipState:
    def __init__(self, frame: fitz.Rect) -> None:
        self.clips: list[tuple[int, fitz.Rect, Optional[list[fitz.Point]]]] = [(0, frame, _corners(frame))]

    def push(self, level: int, box: fitz.Rect, polygon: Optional[list[fitz.Point]]) -> None:
        self.clips.append((level, box, polygon))

    def pop(self, level: int) -> None:
        while len(self.clips) > 1 and self.clips[-1][0] > level:
            self.clips.pop()

    def path(self, level: int, path: Any, ctm: Any) -> None:
        box = fitz.Rect(m.ll_fz_bound_path(path, None, ctm))
        polygon = _corners(box) if m.ll_fz_path_is_rect(path, ctm) else PathPoints(path, ctm).polygon()
        self.push(level, box, polygon)

    def classify(self, path: Any, ctm: Any, stroke: Any = None) -> tuple[bool, Optional[list[fitz.Point]]]:
        """Return (path extends outside clip, physically trimmed polygon if proven)."""
        line = native_rule(path, stroke, ctm) if stroke is not None else None
        box = (rule_box(*line) if line is not None
               else fitz.Rect(m.ll_fz_bound_path(path, stroke, ctm)))
        # Do not discard a hairline simply because its centreline has a
        # zero-area bounding box. Strict separation is enough to drop it.
        if any(bounds.is_empty or box.x1 < bounds.x0 or box.x0 > bounds.x1
               or box.y1 < bounds.y0 or box.y0 > bounds.y1 for _, bounds, _ in self.clips):
            return True, []
        def contains(points: Sequence[fitz.Point]) -> bool:
            return all(clip is not None and all(_cross(a, b, p) >= 0
                       for a, b in _edges(clip) for p in points) for _, _, clip in self.clips)
        if contains(_corners(box)):
            return False, None
        # Only walk a path whose bounding rectangle cannot prove containment.
        # Straight vertices can prove it at a diagonal clip edge.
        polygon = PathPoints(path, ctm).polygon() if stroke is None else None
        if polygon is not None and contains(polygon):
            return False, None
        # A simple single convex filled contour can be intersected exactly.
        if not box.is_empty and stroke is None and (polygon is not None or m.ll_fz_path_is_rect(path, ctm)):
            clipped = polygon if polygon is not None else _corners(box)
            for _, _, clip in self.clips:
                if clip is None:
                    return True, None
                clipped = _intersect_polygon(clipped, clip)
                if not clipped:
                    break
            return True, clipped
        return True, None


class VectorScan(fitz.mupdf.FzDevice2):
    """Check actual vector paint against active clip geometry on a page."""

    def __init__(self, frame: fitz.Rect) -> None:
        super().__init__()
        self.clips = ClipState(frame)
        self.clipped = False
        self.mask_depth = 0
        self.unsupported_transparency = False
        self.use_virtual_begin_group()
        for name in ("clip_path", "pop_clip", "clip_stroke_path", "clip_text", "clip_stroke_text",
                     "clip_image_mask", "end_mask", "fill_path", "stroke_path", "fill_shade"):
            getattr(self, "use_virtual_" + name)()

    def begin_group(self, ctx: Any, rect: Any, cs: Any, isolated: int,
                    knockout: int, blend: int, alpha: float) -> None:
        # The pinned PDF writer omits group alpha and fails to restore
        # non-normal blend mode after the Form; neither is safe to replay.
        if alpha != 1 or blend != 0:
            self.unsupported_transparency = True

    def clip_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, scissor: Any) -> None:
        self.clips.path(self.m_internal.container_len, path, ctm)

    def pop_clip(self, ctx: Any) -> None:
        self.clips.pop(self.m_internal.container_len)
        if self.m_internal.container_len < self.mask_depth:
            self.mask_depth = 0

    def clip_stroke_path(self, *args: Any) -> None:
        self.clips.push(self.m_internal.container_len, fitz.Rect(m.fz_device_current_scissor(self)), None)

    clip_text = clip_stroke_text = clip_image_mask = clip_stroke_path

    def end_mask(self, ctx: Any, transfer: Any) -> None:
        # A soft mask becomes an active clip when its construction ends.
        # Its scissor is only a bound, not proof of opaque paint coverage.
        self.clips.push(self.m_internal.container_len, fitz.Rect(m.fz_device_current_scissor(self)), None)
        if not self.mask_depth:
            self.mask_depth = self.m_internal.container_len

    def fill_shade(self, ctx: Any, shade: Any, ctm: Any, alpha: float, params: Any) -> None:
        if alpha == 0:
            self.unsupported_transparency = True
        # As with filled paths, a gradient behind this mask still carries
        # its original paint. Its opacity cannot be proven from a scissor.
        if self.mask_depth:
            self.clipped = True

    def fill_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, cs: Any,
                  color: Any, alpha: float, params: Any) -> None:
        if not self.clipped:
            self.clipped = alpha == 0 or self.clips.classify(path, ctm)[0]

    def stroke_path(self, ctx: Any, path: Any, stroke: Any, ctm: Any, cs: Any,
                    color: Any, alpha: float, params: Any) -> None:
        if not self.clipped:
            self.clipped = alpha == 0 or self.clips.classify(path, ctm, stroke)[0]


def has_clipped_vectors(page: fitz.Page) -> bool:
    scan = VectorScan(page.rect)
    m.fz_run_page(page.this, scan, m.FzMatrix(), m.FzCookie())
    m.fz_close_device(scan)
    if scan.unsupported_transparency:
        raise UserFacingError(f"第{page.number + 1}页透明图层无法可靠保留，已停止处理。")
    return scan.clipped


class RuleSplitProbe(fitz.mupdf.FzDevice2):
    """Confirm native stroke geometry before authorizing a new crossing split."""

    def __init__(self, areas: Sequence[fitz.Rect], after: bool) -> None:
        super().__init__()
        self.areas = areas
        self.supported = True
        self.after = after
        self.use_virtual_stroke_path()

    def stroke_path(self, ctx: Any, path: Any, stroke: Any, ctm: Any, cs: Any,
                    color: Any, alpha: float, params: Any) -> None:
        if not self.supported:
            return
        # The high-level drawing width is a scalar approximation of a
        # potentially anisotropic stroke. Never authorize a split from it.
        line = native_rule(path, stroke, ctm) if alpha == 1 else None
        if line is not None:
            if self.after:
                box = rule_box(*line)
                self.supported = not any(box.intersects(area) for area in self.areas)
            return
        box = fitz.Rect(m.ll_fz_bound_path(path, stroke, ctm))
        if any(box.intersects(area) for area in self.areas) and (self.after or not any(
                area.contains(box) for area in self.areas)):
            self.supported = False


def can_split_rules(page: fitz.Page, areas: Sequence[fitz.Rect], *, after: bool = False) -> bool:
    probe = RuleSplitProbe(areas, after)
    m.fz_run_page(page.this, probe, m.FzMatrix(), m.FzCookie())
    m.fz_close_device(probe)
    return probe.supported

# The callback signatures are those of the pinned device. In particular,
# fill_text's convenience Python wrapper only accepts a four-component
# tuple; the raw callback must pass through the original color pointer.
_FORWARD = (
    "fill_text", "stroke_text", "fill_shade", "fill_image", "fill_image_mask",
    "begin_mask", "begin_group", "end_group",
    "end_tile", "render_flags", "set_default_colorspaces", "begin_layer",
    "end_layer", "begin_structure", "end_structure", "begin_metatext",
    "end_metatext",
)


def _forward(name: str) -> Any:
    function = getattr(m._mupdf if name == "fill_text" else m, "ll_fz_" + name)

    def call(self: Any, ctx: Any, *args: Any) -> Any:
        return function(self.writer.m_internal, *args)
    return call


class VectorRewrite(fitz.mupdf.FzDevice2):
    """Use the existing PDF device, substituting only proven simple geometry."""

    def __init__(self, writer: Any, areas: Sequence[fitz.Rect], frame: Optional[fitz.Rect] = None,
                 backgrounds: Sequence[tuple[fitz.Rect, ...]] = ()) -> None:
        super().__init__()
        self.writer = writer
        self.areas = areas
        self.backgrounds = backgrounds
        self.clips = ClipState(frame) if frame is not None else None
        self.clip_ops: list[tuple[int, Any, int, Any, Any]] = []
        for name in (*_FORWARD, "fill_path", "stroke_path", "begin_tile", "end_mask",
                     "clip_path", "pop_clip", "clip_stroke_path", "clip_text",
                     "clip_stroke_text", "clip_image_mask"):
            getattr(self, "use_virtual_" + name)()

    def clip_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, scissor: Any) -> None:
        if self.clips:
            level = self.m_internal.container_len
            self.clips.path(level, path, ctm)
            self.clip_ops.append((level, m.ll_fz_keep_path(path), even_odd,
                                  m.ll_fz_make_matrix(ctm.a, ctm.b, ctm.c, ctm.d, ctm.e, ctm.f),
                                  m.ll_fz_make_rect(scissor.x0, scissor.y0, scissor.x1, scissor.y1)))
        m.ll_fz_clip_path(self.writer.m_internal, path, even_odd, ctm, scissor)

    def pop_clip(self, ctx: Any) -> None:
        if self.clips:
            level = self.m_internal.container_len
            self.clips.pop(level)
            self.release_clips(level)
        m.ll_fz_pop_clip(self.writer.m_internal)

    def release_clips(self, level: int = -1) -> None:
        while self.clip_ops and self.clip_ops[-1][0] > level:
            _, path, *_ = self.clip_ops.pop()
            m.ll_fz_drop_path(path)

    def _complex_clip(self, name: str, *args: Any) -> None:
        if self.clips:
            self.clips.push(self.m_internal.container_len, fitz.Rect(m.fz_device_current_scissor(self)), None)
        getattr(m, "ll_fz_" + name)(self.writer.m_internal, *args)

    def clip_stroke_path(self, ctx: Any, *args: Any) -> None:
        self._complex_clip("clip_stroke_path", *args)

    def clip_text(self, ctx: Any, *args: Any) -> None:
        self._complex_clip("clip_text", *args)

    def clip_stroke_text(self, ctx: Any, *args: Any) -> None:
        self._complex_clip("clip_stroke_text", *args)

    def clip_image_mask(self, ctx: Any, *args: Any) -> None:
        self._complex_clip("clip_image_mask", *args)

    def begin_tile(self, ctx: Any, *args: Any) -> int:
        return int(m.ll_fz_begin_tile_id(self.writer.m_internal, *args))

    def end_mask(self, ctx: Any, transfer: Any) -> None:
        if self.clips:
            self.clips.push(self.m_internal.container_len, fitz.Rect(m.fz_device_current_scissor(self)), None)
        m.ll_fz_end_mask_tr(self.writer.m_internal, transfer)

    def _plain_clip_stack(self) -> bool:
        return (self.clips is not None and self.m_internal.container_len == len(self.clip_ops)
                and len(self.clips.clips) == len(self.clip_ops) + 1)

    def fill_path(self, ctx: Any, path: Any, even_odd: int, ctm: Any, cs: Any,
                  color: Any, alpha: float, params: Any) -> None:
        if alpha == 0 and self._plain_clip_stack():
            return
        if self.clips:
            clipped, polygon = self.clips.classify(path, ctm)
            if clipped and polygon == []:
                return
            if clipped and polygon is not None and self._can_replace_clip():
                replacement = m.ll_fz_new_path()
                try:
                    m.ll_fz_moveto(replacement, *polygon[0])
                    for point in polygon[1:]:
                        m.ll_fz_lineto(replacement, *point)
                    m.ll_fz_closepath(replacement)
                    # Its geometry already includes every active clip. Avoid
                    # applying antialiasing twice to a diagonal/fractional edge.
                    # Only contiguous path clips can be temporarily popped;
                    # never cross a transparency group or mask.
                    for _ in self.clip_ops:
                        m.ll_fz_pop_clip(self.writer.m_internal)
                    m.ll_fz_fill_path(self.writer.m_internal, replacement, 0, m.fz_identity,
                                      cs, color, alpha, params)
                    for _, clip, eo, matrix, scissor in self.clip_ops:
                        m.ll_fz_clip_path(self.writer.m_internal, clip, eo, matrix, scissor)
                finally:
                    m.ll_fz_drop_path(replacement)
                return
        box = fitz.Rect(m.ll_fz_bound_path(path, None, ctm))
        if alpha == 1 and not box.is_empty and any(box.intersects(area) for area in self.areas):
            boxes: Optional[tuple[fitz.Rect, ...]]
            if m.ll_fz_path_is_rect(path, ctm):
                boxes = (box,)
            else:
                boxes = PathPoints(path, ctm).rectangles()
                if boxes is not None and len(boxes) != 1 and (even_odd or boxes not in self.backgrounds):
                    boxes = None
            if boxes is not None:
                parts = [part for original in boxes for part in subtract(original, self.areas)]
                if tuple(parts) != boxes:
                    if parts:
                        # A later edge cut can leave a plain rectangle. Do
                        # not retain internal seams or a compound identity.
                        if len(parts) > 1:
                            bounds = fitz.Rect(parts[0])
                            for part in parts[1:]:
                                bounds |= part
                            if bounds != box and not subtract(bounds, parts):
                                parts = [bounds]
                        self._fill(parts, cs, color, alpha, params)
                    return
        m.ll_fz_fill_path(self.writer.m_internal, path, even_odd, ctm, cs, color, alpha, params)

    def _can_replace_clip(self) -> bool:
        level = self.m_internal.container_len
        levels = [op[0] for op in self.clip_ops]
        return (not levels or levels == list(range(level-len(levels)+1, level+1))) and (
            self.clips is not None and len(self.clips.clips) == len(levels)+1)

    def _fill(self, parts: Iterable[fitz.Rect], cs: Any, color: Any,
              alpha: float, params: Any) -> None:
        path = m.ll_fz_new_path()
        try:
            for part in parts:
                m.ll_fz_rectto(path, *part)
            m.ll_fz_fill_path(self.writer.m_internal, path, 0, m.fz_identity, cs, color, alpha, params)
        finally:
            m.ll_fz_drop_path(path)

    def stroke_path(self, ctx: Any, path: Any, stroke: Any, ctm: Any, cs: Any,
                    color: Any, alpha: float, params: Any) -> None:
        if alpha == 0 and self._plain_clip_stack():
            return
        if self.clips:
            clipped, polygon = self.clips.classify(path, ctm, stroke)
            if clipped and polygon == []:
                return
        line = native_rule(path, stroke, ctm) if alpha == 1 else None
        if line is not None:
            a, b, width = line
            horizontal = a.y == b.y
            box = rule_box(*line)
            parts = subtract(box, self.areas, columns=horizontal)
            if parts != [box]:
                # Keep the original transformation for every fragment.
                # Repeatedly switching between the source matrix and page
                # coordinates accumulates rounding in the PDF device's cm
                # operators. Full-width fragments also keep the original
                # pen and transverse coordinate for thin-line rasterization.
                import numpy as np

                raw = PathPoints(path, m.fz_identity).parts[0]
                source_axis = 0 if (ctm.a != 0) == horizontal else 1
                start_axis, end_axis = (a.x, b.x) if horizontal else (a.y, b.y)

                def coordinate(value: float, page_x: bool, lower: bool) -> tuple[int, float]:
                    idx = 0 if (ctm.a != 0) == page_x else 1
                    scale = (ctm.a or ctm.c) if page_x else (ctm.b or ctm.d)
                    shift = ctm.e if page_x else ctm.f
                    axis = np.float32((value - shift) / scale)
                    q = m.ll_fz_transform_point_xy(float(axis) if idx == 0 else 0.,
                                                  float(axis) if idx == 1 else 0., ctm)
                    actual = q.x if page_x else q.y
                    # Move to the next representable native coordinate on
                    # the retained side only if nearest rounding enters
                    # the selected area. The final native geometry check
                    # still tests the actual written result.
                    if (actual < value if lower else actual > value):
                        axis = np.nextafter(axis, np.float32(math.inf if lower == (scale > 0) else -math.inf))
                    return idx, float(axis)

                def cut_point(value: float, lower: bool) -> tuple[float, float]:
                    if value == start_axis:
                        return raw[0].x, raw[0].y
                    if value == end_axis:
                        return raw[1].x, raw[1].y
                    _, axis = coordinate(value, horizontal, lower)
                    fixed = raw[0][1 - source_axis]
                    return (axis, fixed) if source_axis == 0 else (fixed, axis)

                def partial_point(x: float, y: float, lower: bool) -> tuple[float, float]:
                    idx, px = coordinate(x, True, lower)
                    _, py = coordinate(y, False, lower)
                    return (px, py) if idx == 0 else (py, px)

                for part in parts:
                    segment = m.FzPath()
                    if horizontal and part.y0 == box.y0 and part.y1 == box.y1:
                        segment.fz_moveto(*cut_point(part.x0, True))
                        segment.fz_lineto(*cut_point(part.x1, False))
                    elif not horizontal and part.x0 == box.x0 and part.x1 == box.x1:
                        segment.fz_moveto(*cut_point(part.y0, True))
                        segment.fz_lineto(*cut_point(part.y1, False))
                    else:
                        u = partial_point(part.x0, part.y0, True)
                        v = partial_point(part.x1, part.y1, False)
                        # Keep one painted stroke instead of changing the
                        # interpreter's thin-line rasterization into a fill.
                        trans = 1 - source_axis
                        center = float(np.float32((u[trans] + v[trans]) / 2))
                        pen = m.FzStrokeState(m.ll_fz_clone_stroke_state(stroke))
                        # Bound the pen by the nearest retained edge after
                        # rounding the new centre to the native float.
                        q = m.ll_fz_transform_point_xy(center if trans == 0 else 0.,
                                                        center if trans == 1 else 0., ctm)
                        page_center = q.y if horizontal else q.x
                        lo, hi = (part.y0, part.y1) if horizontal else (part.x0, part.x1)
                        scale = math.hypot(ctm.a, ctm.b)
                        limit = 2 * min(page_center - lo, hi - page_center) / scale
                        narrow_width = np.float32(limit)
                        if float(narrow_width) > limit:
                            narrow_width = np.nextafter(narrow_width, np.float32(0))
                        if narrow_width <= 0:
                            # Unable to represent the retained strip. Keep
                            # the original path for the existing rejection
                            # boundary instead of silently dropping paint.
                            m.ll_fz_stroke_path(self.writer.m_internal, path, stroke,
                                                 ctm, cs, color, alpha, params)
                            return
                        pen.m_internal.linewidth = float(narrow_width)

                        def narrow_point(q: tuple[float, float]) -> tuple[float, float]:
                            return (q[0], center) if source_axis == 0 else (center, q[1])
                        segment.fz_moveto(*narrow_point(u))
                        segment.fz_lineto(*narrow_point(v))
                        m.ll_fz_stroke_path(self.writer.m_internal, segment.m_internal, pen.m_internal,
                                            ctm, cs, color, alpha, params)
                        continue
                    m.ll_fz_stroke_path(self.writer.m_internal, segment.m_internal, stroke,
                                        ctm, cs, color, alpha, params)
                return
        m.ll_fz_stroke_path(self.writer.m_internal, path, stroke, ctm, cs, color, alpha, params)


for _name in _FORWARD:
    setattr(VectorRewrite, _name, _forward(_name))
