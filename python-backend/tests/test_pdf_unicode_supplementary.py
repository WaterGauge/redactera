"""Retain actual unicode scalar values when the PDF writer mishandles UTF-16."""
import io
from unittest.mock import patch

import pymupdf as fitz
import pytest
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings


def _font(chars):
    codes = list(dict.fromkeys(ord(c) for c in chars))
    names = [".notdef"] + [f"glyph{i}" for i in range(len(codes))]
    b = FontBuilder(1000, isTTF=True)
    b.setupGlyphOrder(names)
    b.setupCharacterMap(dict(zip(codes, names[1:])))
    outlines = {}
    for i, name in enumerate(names):
        pen = TTGlyphPen(None)
        pen.moveTo((50, 0)); pen.lineTo((450 + i, 0)); pen.lineTo((450 + i, 700))
        pen.lineTo((50, 700)); pen.closePath()
        outlines[name] = pen.glyph()
    b.setupGlyf(outlines)
    b.setupHorizontalMetrics({name: (600, 50) for name in names})
    b.setupHorizontalHeader(ascent=800, descent=-200)
    b.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    b.setupNameTable({"familyName": "Fixture", "styleName": "Regular", "psName": "Fixture"})
    b.setupPost(); b.setupMaxp()
    buf = io.BytesIO()
    b.save(buf)
    return buf.getvalue()


def _source(path, char, *, missing=False):
    text = f"ABC{char}DEF"
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=150)
        page.insert_font(fontname="Fixture", fontbuffer=_font(text))
        page.insert_text((40, 60), text, fontname="Fixture")
        ref = page.get_fonts()[0][0]
        cmap = int(doc.xref_get_key(ref, "ToUnicode")[1].split()[0])
        raw = doc.xref_stream(cmap)
        old = f"<{ord(char):x}>".encode()
        actual = b"<" + char.encode("utf-16-be").hex().encode() + b">"
        assert old in raw
        doc.update_stream(cmap, raw.replace(old, actual))
        if missing:
            for x in range(1, doc.xref_length()):
                kind, value = doc.xref_get_key(x, "FontFile2")
                if kind == "xref":
                    stream = int(value.split()[0])
                    buf = io.BytesIO()
                    with TTFont(io.BytesIO(doc.xref_stream(stream))) as font:
                        del font["cmap"]
                        font["post"].formatType = 3
                        font.save(buf)
                    doc.update_stream(stream, buf.getvalue())
        doc.new_page(width=300, height=150)
        doc.save(path)
    with fitz.open(path) as doc:
        assert doc[0].get_text().strip() == text
    return text


@pytest.mark.parametrize("char", ["\U00020000", "\U0001F600"])
@pytest.mark.parametrize("target", [False, True])
@pytest.mark.parametrize("mode", ["local", "paddle"])
def test_valid_supplementary_mapping_survives_replay(tmp_path, char, target, mode):
    path = tmp_path / "source.pdf"
    text = _source(path, char)
    keyword = char if target else "ABC"

    def fetch(path, *args, **kwargs):
        with fitz.open(path) as upload:
            assert upload[0].get_text().strip() == text
        return [{"tokens": [], "img_w": 300, "img_h": 150}] * 2

    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch) as online, \
                patch.object(processor, "_get_page_ocr_data", return_value={"tokens": [], "scale_to_pdf": 1}):
            result = processor.desensitize(str(path), [keyword], settings(mode))
        assert online.call_count == int(mode == "paddle")
        with fitz.open(result["output_path"]) as output:
            page = output[0]
            assert page.get_text().replace("\n", "").replace(" ", "") == text.replace(keyword, "")
            output.update_stream(page.get_contents()[-1], b"")
            assert page.get_text().replace("\n", "").replace(" ", "") == text.replace(keyword, "")
    finally:
        processor.cleanup()


def test_missing_mapping_can_store_unicode_utf16_pair(tmp_path):
    path = tmp_path / "source.pdf"
    text = _source(path, "\U00020000", missing=True)
    processor = PDFProcessor()
    try:
        with patch.object(processor, "_get_page_ocr_data", return_value={"tokens": [], "scale_to_pdf": 1}):
            result = processor.desensitize(str(path), ["ABC"], settings("local"))
        with fitz.open(result["output_path"]) as output:
            assert output[0].get_text().strip() == text[3:]
    finally:
        processor.cleanup()
