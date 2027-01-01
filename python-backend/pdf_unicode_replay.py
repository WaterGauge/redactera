"""Restore limited Unicode mappings lost by the pinned PDF writer."""

from __future__ import annotations

import hashlib
import io
from typing import Any, Optional, Sequence

import pymupdf as fitz
from fontTools.ttLib import TTFont, TTLibError
from pymupdf import mupdf as m

from diagnostics import UserFacingError
from request_context import check_deadline
from pdf_unicode_supplementary import repair_generated_supplementary


def _cmap(table: dict[int, int]) -> bytes:
    # A GID can map to one Unicode scalar, including a valid UTF-16 pair.
    rows = [f"<{gid:04X}> <{chr(char).encode('utf-16-be').hex().upper()}>"
            for gid, char in sorted(table.items())]
    data = [
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n",
        "/CMapName /Redactera-Replay-UCS def /CMapType 2 def\n",
        "1 begincodespacerange <0000> <FFFF> endcodespacerange\n",
    ]
    for start in range(0, len(rows), 100):
        chunk = rows[start:start + 100]
        data.extend((f"{len(chunk)} beginbfchar\n", "\n".join(chunk), "\nendbfchar\n"))
    data.append("endcmap CMapName currentdict /CMap defineresource pop end end")
    return "".join(data).encode("ascii")


def _write_map(pdf: Any, ref: Any, data: bytes) -> None:
    stream = m.pdf_add_stream(pdf, m.fz_new_buffer_from_copied_data(data), m.PdfObj(), 0)
    m.pdf_dict_puts(ref, "ToUnicode", stream)


class _UsedCodes(m.FzDevice2):
    """Attribute each painted GID to the actual loaded PDF font resource."""

    def __init__(self, lookup: dict[int, int], tables: dict[int, dict[int, int]],
                 live: dict[int, set[int]], reason: str) -> None:
        super().__init__()
        self.lookup = lookup
        self.tables = tables
        self.live = live
        self.reason = reason
        self.error: Optional[Exception] = None
        self.use_virtual_fill_text()
        self.use_virtual_stroke_text()

    def fill_text(self, ctx: Any, text: Any, *args: Any) -> None:
        if self.error:
            return
        try:
            span = text.head
            while span:
                ref = self.lookup[int(span.font.this)]
                if ref in self.tables:
                    run = m.FzTextSpan(span)
                    table = self.tables[ref]
                    used = self.live[ref]
                    for i in range(span.len):
                        if i % 256 == 0:
                            check_deadline()
                        item = run.items(i)
                        if item.gid < 0:
                            continue
                        if table.get(item.gid) != item.ucs:
                            raise UserFacingError(self.reason)
                        used.add(item.gid)
                span = span.next
        except Exception as exc:
            self.error = exc

    stroke_text = fill_text


class GeneratedMappings:
    """Keep actual emitted maps in this operation, not provenance from the PDF."""

    def __init__(self) -> None:
        self.tables: dict[bytes, dict[int, int]] = {}

    def write(self, pdf: Any, ref: Any, table: dict[int, int]) -> None:
        if table:
            data = _cmap(table)
            self.tables[data] = table.copy()
            _write_map(pdf, ref, data)
        else:
            m.pdf_dict_puts(ref, "ToUnicode", m.PdfObj())

    def prune(self, document: fitz.Document, reason: str) -> None:
        """Remove unused entries from synthesized maps before any file leaves."""
        if not self.tables:
            return
        pdf = fitz._as_pdf_document(document)
        known: set[int] = set()
        tables: dict[int, dict[int, int]] = {}
        live: dict[int, set[int]] = {}
        try:
            for page in document.pages():
                check_deadline()
                refs = {font[0] for font in page.get_fonts(full=True)}
                for ref in refs - known:
                    known.add(ref)
                    kind, value = document.xref_get_key(ref, "ToUnicode")
                    if kind != "xref":
                        continue
                    data = document.xref_stream(int(value.split()[0]))
                    table = self.tables.get(data)
                    if table is not None:
                        tables[ref] = table
                        live[ref] = set()
                if not refs.intersection(tables):
                    continue
                # A font program can occur in several distinct resources. The
                # actual loaded font object identifies the active resource;
                # equal bytes, names or an untrusted CMapName do not.
                faces: list[Any] = []
                lookup: dict[int, int] = {}
                try:
                    for ref in refs:
                        indirect = m.pdf_new_indirect(pdf, ref, 0)
                        face = m.ll_pdf_load_font(pdf.m_internal, None, indirect.m_internal)
                        faces.append(face)
                        pointer = int(face.font.this)
                        previous = lookup.setdefault(pointer, ref)
                        if previous != ref and (previous in tables or ref in tables):
                            raise UserFacingError(reason)
                    observer = _UsedCodes(lookup, tables, live, reason)
                    try:
                        m.fz_run_page_contents(page.this, observer, m.FzMatrix(), m.FzCookie())
                    finally:
                        m.fz_close_device(observer)
                    if observer.error:
                        raise observer.error
                finally:
                    for face in faces:
                        m.ll_pdf_drop_font(face)
            for ref, used in live.items():
                table = tables[ref]
                if len(used) != len(table):
                    self.write(pdf, m.pdf_load_object(pdf, ref), {gid: table[gid] for gid in used})
        except UserFacingError:
            raise
        except (RuntimeError, KeyError, ValueError) as exc:
            raise UserFacingError(reason) from exc


class OutputMappings:
    """The newly written resource and its real charcodes are the authority."""

    def __init__(self, generated: GeneratedMappings) -> None:
        self.generated = generated
        self.tables: dict[int, tuple[Any, dict[int, int], bytes]] = {}
        self.checked: set[int] = set()
        self.supplementary: dict[int, tuple[Any, dict[int, int], bytes, str]] = {}

    @staticmethod
    def _digest(sources: dict[int, Any], key: int) -> bytes:
        source = sources[key]
        if not isinstance(source, bytes):
            source = hashlib.sha256(
                m.ll_fz_buffer_storage_memoryview(source.m_internal.buffer, False)).digest()
            sources[key] = source
        return source

    def prepare(self, ref: Any) -> bool:
        """Identify the specific missing dictionary, not every absent ToUnicode."""
        resource = m.pdf_to_num(ref)
        if not resource or resource in self.checked:
            return resource in self.tables
        self.checked.add(resource)
        descendant = m.pdf_array_get(m.pdf_dict_gets(ref, "DescendantFonts"), 0)
        cidmap = m.pdf_dict_gets(descendant, "CIDToGIDMap")
        if (m.pdf_to_name(m.pdf_dict_gets(ref, "Encoding")) != "Identity-H"
                or m.pdf_to_name(m.pdf_dict_gets(descendant, "Subtype")) != "CIDFontType2"
                or (not m.pdf_is_null(cidmap) and m.pdf_to_name(cidmap) != "Identity")):
            return False
        file = m.pdf_dict_gets(m.pdf_dict_gets(descendant, "FontDescriptor"), "FontFile2")
        if m.pdf_is_null(file):
            return False
        data = bytes(m.fz_buffer_extract_copy(m.pdf_load_stream(file)))
        try:
            with TTFont(io.BytesIO(data)) as font:
                # CJK predefined encodings and fonts with a valid internal
                # dictionary can work normally without ToUnicode. Leave them
                # alone and retain the regular end-to-end verification.
                if "cmap" in font and font.getBestCmap():
                    return False
        except TTLibError:
            return False
        self.tables[resource] = ref, {}, hashlib.sha256(data).digest()
        return True

    def record(self, ref: Any, codes: bytes, glyphs: Sequence[int],
               evidence: Sequence[tuple[Optional[int], int]], sources: dict[int, Any],
               reason: str) -> None:
        if len(codes) != 2 * len(glyphs) or len(glyphs) != len(evidence):
            raise UserFacingError(reason)
        resource = m.pdf_to_num(ref)
        if resource not in self.tables:
            raise UserFacingError(reason)
        _, table, digest = self.tables[resource]
        for i, (gid, (key, char)) in enumerate(zip(glyphs, evidence)):
            if (key is None or gid != int.from_bytes(codes[2 * i:2 * i + 2], "big")
                    or not 0 < gid <= 65535 or not 0 < char <= 0x10FFFF
                    or char in (0xFFFD, 0xFFFE, 0xFFFF) or 0xD800 <= char <= 0xDFFF):
                raise UserFacingError(reason)
            if self._digest(sources, key) != digest or table.setdefault(gid, char) != char:
                raise UserFacingError(reason)

    def record_supplementary(self, ref: Any, codes: bytes, glyphs: Sequence[int],
                             evidence: Sequence[tuple[Optional[int], int]], sources: dict[int, Any],
                             reason: str) -> None:
        if len(codes) != 2 * len(glyphs) or len(glyphs) != len(evidence):
            raise UserFacingError(reason)
        for i, (gid, (key, char)) in enumerate(zip(glyphs, evidence)):
            if (key is None or not 0xFFFF < char <= 0x10FFFF or not 0 < gid <= 0xFFFF
                    or gid != int.from_bytes(codes[2 * i:2 * i + 2], "big")):
                continue
            resource = m.pdf_to_num(ref)
            if not resource:
                raise UserFacingError(reason)
            source = self._digest(sources, key)
            _, table, digest, _ = self.supplementary.setdefault(resource, (ref, {}, source, reason))
            if source != digest or table.setdefault(gid, char) != char:
                raise UserFacingError(reason)

    def finish(self, pdf: Any) -> None:
        for ref, table, _ in self.tables.values():
            if table:
                self.generated.write(pdf, ref, table)
        for ref, table, digest, reason in self.supplementary.values():
            repair_generated_supplementary(pdf, ref, table, digest, reason)
