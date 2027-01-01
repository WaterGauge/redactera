"""Correct the pinned writer's malformed supplementary Unicode scalars.

The input is a *newly emitted* Identity-H TrueType font. MuPDF writes
supplementary Unicode scalar values as hexadecimal integers, whereas
ToUnicode destinations must be UTF-16BE strings. Only live code/GID
relations observed in the actual replay and independently confirmed by
the exact embedded output program are eligible.
"""
from __future__ import annotations

import hashlib
import io
import re
from typing import Any, Mapping

from fontTools.ttLib import TTFont
from pymupdf import mupdf as m


_BLOCK = re.compile(rb"(\d+) begin(bfchar|bfrange)\n(.*?)\nend\2", re.S)
_ENTRY = re.compile(rb"<([0-9a-fA-F]{4})> <([0-9a-fA-F]+)>")
_RANGE = re.compile(rb"<([0-9a-fA-F]{4})> <([0-9a-fA-F]{4})> <([0-9a-fA-F]+)>")

def _scalar(value: int) -> bytes:
    return f"{value:04x}".encode("ascii")


def _destination(value: int) -> bytes:
    return chr(value).encode("utf-16-be").hex().encode("ascii")


def repair_generated_supplementary(doc: Any, font: Any, observed: Mapping[int, int],
                                   source_digest: bytes, reason: str) -> None:
    """Leave unproved values to the normal exact verification boundary."""
    if not observed or any(not (0 < gid <= 0xffff and 0xffff < u <= 0x10ffff)
                           for gid, u in observed.items()):
        return
    if m.pdf_to_name(m.pdf_dict_gets(font, "Encoding")) != "Identity-H":
        return
    children = m.pdf_dict_gets(font, "DescendantFonts")
    if m.pdf_array_len(children) != 1:
        return
    child = m.pdf_array_get(children, 0)
    if m.pdf_to_name(m.pdf_dict_gets(child, "Subtype")) != "CIDFontType2":
        return
    identity = m.pdf_dict_gets(child, "CIDToGIDMap")
    if not m.pdf_is_null(identity) and m.pdf_to_name(identity) != "Identity":
        return
    file = m.pdf_dict_gets(m.pdf_dict_gets(child, "FontDescriptor"), "FontFile2")
    cmap = m.pdf_dict_gets(font, "ToUnicode")
    if m.pdf_is_null(file) or m.pdf_is_null(cmap):
        return
    program = bytes(m.fz_buffer_extract_copy(m.pdf_load_stream(file)))
    if hashlib.sha256(program).digest() != source_digest:
        return
    # The source program must independently support exactly the live
    # code/GID relationship; never infer semantics from the invalid map.
    reverse: dict[int, set[int]] = {gid: set() for gid in observed}
    with TTFont(io.BytesIO(program), lazy=True) as font_program:
        if "cmap" not in font_program:
            return
        for table in font_program["cmap"].tables:
            if table.isUnicode() and table.format != 14:
                for u, glyph in table.cmap.items():
                    gid = font_program.getGlyphID(glyph)
                    if gid in reverse:
                        reverse[gid].add(u)
    proved = {gid: u for gid, u in observed.items() if reverse[gid] == {u}}
    if not proved:
        return
    data = bytes(m.fz_buffer_extract_copy(m.pdf_load_stream(cmap)))
    if b"/CMapName /Adobe-Identity-UCS def\n" not in data:
        return

    # Keep every ordinary entry intact. If a generated contiguous scalar
    # range needs repair, split only around the live supplementary codes.
    # The PDF range's destination counter cannot express these scalars
    # correctly across UTF-16 surrogate boundaries.
    def repair_block(match: re.Match[bytes]) -> bytes:
        kind = match[2]
        original = match[3].splitlines()
        if len(original) != int(match[1]):
            return match[0]
        rows: list[bytes] = []
        for row in original:
            if kind == b"bfchar":
                parsed = _ENTRY.fullmatch(row)
                if parsed:
                    code = int(parsed[1], 16)
                    value = proved.get(code)
                    if value is not None and parsed[2].lower() == _scalar(value):
                        row = b"<" + parsed[1] + b"> <" + _destination(value) + b">"
                rows.append(row)
                continue
            span = _RANGE.fullmatch(row)
            if not span:
                rows.append(row)
                continue
            start, end, first = (int(x, 16) for x in span.groups())
            if first > 0x10ffff or first + end - start > 0x10ffff:
                rows.append(row)
                continue
            cuts = sorted((code, value) for code, value in proved.items()
                          if start <= code <= end and first + code - start == value)
            if not cuts:
                rows.append(row)
                continue

            def ranged(a: int, b: int, destination: bytes) -> bytes:
                return b"<" + _scalar(a) + b"> <" + _scalar(b) + b"> <" + destination + b">"

            current = start
            for code, value in cuts:
                if current < code:
                    rows.append(ranged(current, code - 1, _scalar(first + current - start)))
                rows.append(ranged(code, code, _destination(value)))
                current = code + 1
            if current <= end:
                rows.append(ranged(current, end, _scalar(first + current - start)))
        if rows == original:
            return match[0]
        # A generated block contains at most 100 entries. Splitting might
        # add rows, so retain the writer's bounded CMap block sizes.
        blocks = []
        for start in range(0, len(rows), 100):
            chunk = rows[start:start + 100]
            blocks.append(str(len(chunk)).encode("ascii") + b" begin" + kind + b"\n"
                          + b"\n".join(chunk) + b"\nend" + kind)
        return b"\n".join(blocks)

    updated = _BLOCK.sub(repair_block, data)
    if updated != data:
        m.pdf_update_stream(doc, cmap, m.fz_new_buffer_from_copied_data(updated), 0)
