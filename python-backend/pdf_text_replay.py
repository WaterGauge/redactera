"""Preserve glyph placement and fill/stroke identity in the pinned PDF writer."""

from collections import deque
from ctypes import c_float
from typing import Any, Iterator, Optional

from pymupdf import mupdf as m

from diagnostics import UserFacingError
from request_context import check_deadline
from pdf_unicode_replay import OutputMappings


class TextPaintDevice(m.FzDevice2):
    """MuPDF paints a PDF mode-2 text object twice, but encodes it once."""

    def __init__(self) -> None:
        super().__init__()
        self._fill: Optional[m.FzText] = None
        self.fill_start = 0
        self.use_virtual_fill_text()
        self.use_virtual_stroke_text()

    def remember_fill(self, text: Any, start: int) -> None:
        # Retaining the object prevents address reuse by a later draw.
        self._fill = m.FzText(m.ll_fz_keep_text(text))
        self.fill_start = start

    def paired(self, text: Any) -> bool:
        fill, self._fill = self._fill, None
        return fill is not None and int(fill.m_internal.this) == int(text.this)


# pdf-font-add.c truncates the font advance to a PDF width W. The
# interpreter converts W back to em in single precision, including 0.001f.
_UNIT = c_float(0.001).value


def _operators(data: bytes, reason: str) -> Iterator[tuple[str, int, int, bytes]]:
    """Walk newly emitted device operators only. Strings are hex CID runs."""
    stream = m.fz_open_buffer(m.fz_new_buffer_from_copied_data(data))
    lex = m.PdfLexbuf(256)
    start = 0
    codes = bytearray()
    while True:
        pos = m.fz_tell(stream)
        token = m.pdf_lex(stream, lex)
        if token == m.PDF_TOK_EOF:
            return
        if token == m.PDF_TOK_STRING:
            raw = data[pos:m.fz_tell(stream)].strip()
            if not raw.startswith(b"<"):
                raise UserFacingError(reason)
            codes.extend(bytes.fromhex(raw[1:-1].decode("ascii")))
        if token == m.PDF_TOK_KEYWORD:
            op = lex.m_internal.scratch
            if op == "BI":
                raise UserFacingError(reason)
            end = m.fz_tell(stream)
            yield op, start, end, bytes(codes)
            codes.clear()
            start = end


class TextReplay(TextPaintDevice):
    """Record steps from the actual input to this pass, never the expected result."""

    def __init__(self, reason: str) -> None:
        super().__init__()
        self.reason = reason
        self.error: Optional[Exception] = None
        self.rows: list[tuple[int, Optional[float]]] = []
        self.pairs: dict[int, int] = {}
        self.offset = 0
        self.mappings: Optional[OutputMappings] = None
        self.font_refs: dict[str, Any] = {}
        self.absent: set[str] = set()
        self.supplementary = False
        self.evidence: list[tuple[Optional[int], int]] = []
        self.sources: dict[int, Any] = {}

    def bind(self, mappings: OutputMappings, resources: Any, *, supplementary: bool = False) -> None:
        fonts = m.pdf_dict_gets(resources, "Font")
        self.font_refs = {m.pdf_to_name(m.pdf_dict_get_key(fonts, i)): m.pdf_dict_get_val(fonts, i)
                          for i in range(m.pdf_dict_len(fonts))}
        self.absent = {name for name, ref in self.font_refs.items()
                       if m.pdf_is_null(m.pdf_dict_gets(ref, "ToUnicode")) and mappings.prepare(ref)}
        self.supplementary = supplementary
        if self.absent or supplementary:
            self.mappings = mappings

    def fill_text(self, ctx: Any, text: Any, *args: Any) -> None:
        self.remember_fill(text, len(self.rows))
        self._record(text)

    def stroke_text(self, ctx: Any, text: Any, *args: Any) -> None:
        if self.paired(text):
            self.pairs[self.fill_start] = len(self.rows) - self.fill_start
        self._record(text)

    def _record(self, text: Any) -> None:
        if self.error:
            return
        try:
            span = text.head
            while span:
                run = m.FzTextSpan(span)
                matrix = run.trm()
                a, b = matrix.a, matrix.b
                scale = a * a + b * b
                use_width = scale > 0 and not span.wmode and not span.font.flags.ft_substitute
                previous: Optional[tuple[float, float, float]] = None
                key: Optional[int] = None
                if self.mappings is not None and use_width and not span.font.flags.ft_stretch and span.font.buffer:
                    key = int(span.font.this)
                    if key not in self.sources:
                        self.sources[key] = run.font()
                for j in range(span.len):
                    if len(self.rows) % 256 == 0:
                        check_deadline()
                    item = run.items(j)
                    if item.gid < 0:
                        continue
                    adjustment: Optional[float] = None
                    if previous is not None:
                        x, y, width = previous
                        # Keep natural runs intact if the PDF advance lands
                        # on the measured next origin at MuPDF precision.
                        adjustment = 0.0
                        if (c_float(x + c_float(a * width).value).value != item.x
                                or c_float(y + c_float(b * width).value).value != item.y):
                            # Project the measured step onto the font x axis,
                            # including rotated and scaled text.
                            step = ((item.x - x) * a + (item.y - y) * b) / scale
                            adjustment = 1000 * (width - step)
                    if self.mappings is not None:
                        self.evidence.append((key, item.ucs))
                    self.rows.append((item.gid, adjustment))
                    if use_width:
                        advance = m.ll_fz_advance_glyph(span.font, item.gid, 0)
                        w = int(c_float(advance * 1000).value)
                        previous = item.x, item.y, c_float(w * _UNIT).value
                span = span.next
        except Exception as exc:
            self.error = exc

    def _positioned(self, codes: bytes, original: bytes) -> bytes:
        # pdf-device.c rounds TJ against the *font* advance. Replaying
        # those adjustments against W instead compounds error on every save.
        # Preserve the writer's glyph codes and only change the spacing.
        count = len(codes) // 2
        rows = self.rows[self.offset:self.offset + count]
        self.offset += count
        if len(codes) % 2 or len(rows) != count:
            raise UserFacingError(self.reason)
        if count < 2:
            return original
        parts = ["[<"]
        start = 0
        for i, (gid, delta) in enumerate(rows):
            if gid != codes[2 * i] * 256 + codes[2 * i + 1] or (i and delta is None):
                # Substituted fonts may emit Unicode codes rather than GIDs.
                return original
            if i and delta:
                # PDF numbers have no exponent syntax. Keep sub-unit TJ
                # adjustments in fixed point without padding natural runs.
                number = format(delta, ".7f").rstrip("0").rstrip(".")
                parts.extend((codes[start:2 * i].hex(), ">", number, "<"))
                start = 2 * i
        parts.extend((codes[start:].hex(), ">]TJ"))
        return "".join(parts).encode("ascii")

    def restore(self, doc: Any, resources: Any, contents: Any) -> None:
        if self.error:
            raise self.error
        self._rewrite(doc, resources, contents)
        if self.offset != len(self.rows) or self.pairs:
            raise UserFacingError(self.reason)

    def _rewrite(self, doc: Any, resources: Any, buf: Any, form: Any = None) -> Optional[bytes]:
        data = bytes(m.fz_buffer_storage_memoryview(buf, False))
        edits: list[tuple[int, int, bytes]] = []
        first = self.offset
        single = self.pairs.get(first) if form is not None else None
        # A single text paint may emit several arrays (e.g. one per
        # line or font). Pair complete paints at their glyph offsets.
        pending: deque[tuple[bytes, bytes, bytes]] = deque()
        stroke_start = 0
        font = matrix = b""
        active: Optional[str] = None
        fonts: list[Optional[str]] = []
        for op, start, end, codes in _operators(data, self.reason):
            if single and op not in ("q", "Q", "cm", "gs", "BT", "ET", "Tf", "Tm", "Td", "Tr", "TJ",
                                     "w", "J", "j", "M", "d", "rg", "g", "k", "RG", "G", "K"):
                single = None
            raw = data[start:end].strip()
            if self.mappings is not None:
                if op == "q":
                    fonts.append(active)
                elif op == "Q":
                    active = fonts.pop()
                elif op == "Tf":
                    active = raw.split()[0][1:].decode("ascii")
                elif op == "TJ":
                    if active is None or active not in self.font_refs:
                        raise UserFacingError(self.reason)
                    end_offset = self.offset + len(codes) // 2
                    if active in self.absent or self.supplementary:
                        ref = self.font_refs[active]
                        glyphs = [gid for gid, _ in self.rows[self.offset:end_offset]]
                        evidence = self.evidence[self.offset:end_offset]
                        if active in self.absent:
                            self.mappings.record(ref, codes, glyphs, evidence, self.sources, self.reason)
                        else:
                            self.mappings.record_supplementary(ref, codes, glyphs, evidence,
                                                               self.sources, self.reason)
            if op == "Tf":
                font = raw
            elif op in ("Tm", "Td"):
                matrix = raw
            elif pending and op != "TJ":
                # Only move the fill across stroke-only settings. In
                # particular, CA sets stroke opacity and ca sets fill opacity.
                if op == "gs" and self.offset == stroke_start:
                    states = m.pdf_dict_gets(resources, "ExtGState")
                    state = m.pdf_dict_gets(states, raw.split()[0][1:].decode("ascii"))
                    if m.pdf_dict_len(state) != 1 or m.pdf_is_null(m.pdf_dict_gets(state, "CA")):
                        raise UserFacingError(self.reason)
                elif raw == b"1 Tr" and self.offset == stroke_start:
                    edits.append((start, end, b" 2 Tr"))
                elif self.offset != stroke_start or op not in ("w", "J", "j", "M", "d", "RG", "G", "K"):
                    raise UserFacingError(self.reason)
            elif op == "Do":
                # Generated transparency Forms share the page resources.
                objects = m.pdf_dict_gets(resources, "XObject")
                obj = m.pdf_dict_gets(objects, raw.split()[0][1:].decode("ascii"))
                if m.pdf_to_name(m.pdf_dict_gets(obj, "Subtype")) == "Form":
                    inline = self._rewrite(doc, resources, m.pdf_load_stream(obj), obj)
                    if inline is not None:
                        edits.append((start, end, b" " + inline))
            elif op == "TJ":
                check_deadline()
                pair = self.pairs.pop(self.offset, 0)
                if pair:
                    stroke_start = self.offset + pair
                filling = self.offset < stroke_start
                new = self._positioned(codes, raw)
                if filling:
                    if (not pending and not matrix.endswith(b" Tm")) or self.offset > stroke_start:
                        raise UserFacingError(self.reason)
                    pending.append((font, matrix, raw))
                    edits.append((start, end, b""))
                elif pending:
                    if pending.popleft() != (font, matrix, raw):
                        raise UserFacingError(self.reason)
                    edits.append((start, end, b" " + new + (b"" if pending else b" 1 Tr")))
                elif new != raw:
                    edits.append((start, end, b" " + new))
                matrix = b""
        if pending:
            raise UserFacingError(self.reason)
        if not edits:
            return None
        parts: list[bytes] = []
        pos = 0
        for a, b, replacement in edits:
            parts.extend((data[pos:a], replacement))
            pos = b
        parts.append(data[pos:])
        result = b"".join(parts)
        if form is None:
            m.fz_clear_buffer(buf)
            m.fz_append_buffer(buf, m.fz_new_buffer_from_copied_data(result))
        else:
            # MuPDF already creates the knockout group for a translucent
            # fill/stroke on replay. Keeping its generated wrapper as well
            # composites the edges twice. Preserve explicit clips and groups.
            if single and self.offset == first + 2 * single:
                group = m.pdf_dict_gets(form, "Group")
                if m.pdf_to_bool(m.pdf_dict_gets(group, "K")) and not m.pdf_to_bool(m.pdf_dict_gets(group, "I")):
                    return result
            m.pdf_update_stream(doc, form, m.fz_new_buffer_from_copied_data(result), 0)
        return None
