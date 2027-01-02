"""The PDF writer must retain live Unicode without retaining removed mappings."""

import io
import re
from unittest.mock import patch

import pymupdf as fitz
import pytest
from fontTools.ttLib import TTFont

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor, PageText
from pdf_unicode_replay import GeneratedMappings
from .test_pdf_carrier_sanitization import private_font
from .test_redaction_mixed_pages import settings


def _source(path, texts, *, prior=False, cmap=True, font_data=None):
    # Share the actual binary, not separately built timestamped fonts.
    program = private_font() if font_data is None else font_data
    with fitz.open() as doc:
        for text in texts:
            page = doc.new_page(width=300, height=150)
            if text:
                page.insert_font(fontname="Fixture", fontbuffer=program)
                page.insert_text((40, 60), text, fontname="Fixture")
        if prior:
            page = doc[0]
            page.add_redact_annot(page.search_for("PUB")[0], fill=None)
        if not cmap:
            refs = {int(value.split()[0])
                    for x in range(1, doc.xref_length())
                    for kind, value in [doc.xref_get_key(x, "FontFile2")]
                    if kind == "xref"}
            assert refs
            for ref in refs:
                buffer = io.BytesIO()
                with TTFont(io.BytesIO(doc.xref_stream(ref)), recalcTimestamp=False) as font:
                    del font["cmap"]
                    # Don't let the writer infer Unicode from glyph names.
                    font["post"].formatType = 3
                    font.save(buffer)
                doc.update_stream(ref, buffer.getvalue())
        doc.save(path)


def _finite_maps(doc):
    # Inspect every saved stream, not only whatever the text extractor uses.
    maps = []
    for x in range(1, doc.xref_length()):
        if doc.xref_is_stream(x):
            data = doc.xref_stream(x)
            if b"/Redactera-Replay-UCS" in data:
                pairs = re.findall(rb"<([0-9A-F]{4})> <([0-9A-F]{4,8})>", data)
                maps.append({int(gid, 16): bytes.fromhex(char.decode()).decode("utf-16-be")
                             for gid, char in pairs if gid != b"0000"})
    return maps


@pytest.mark.parametrize("mode", ["local", "paddle"])
@pytest.mark.parametrize("prior", [False, True])
def test_missing_map_is_recovered_and_pruned_before_delivery(tmp_path, mode, prior):
    path = tmp_path / "source.pdf"
    _source(path, ["PUBLIC", "IC", ""], prior=prior, cmap=False)
    with fitz.open(path) as source:
        assert source[0].get_text().strip() == "PUBLIC"

    def fetch(path, *args, **kwargs):
        with fitz.open(path) as upload:
            assert upload[0].get_text().strip() == ("LIC" if prior else "PUBLIC")
            assert upload[1].get_text().strip() == "IC"
            tables = _finite_maps(upload)
            assert tables
            assert set.union(*(set(t.values()) for t in tables)) == set("LIC" if prior else "PUBLIC")
        return [{"tokens": [], "img_w": 300, "img_h": 150}] * 3

    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch) as online, \
                patch.object(processor, "_get_page_ocr_data", return_value={"tokens": [], "scale_to_pdf": 1}):
            result = processor.desensitize(str(path), ["L" if prior else "PUBL"], settings(mode))
        assert online.call_count == int(mode == "paddle")
        with fitz.open(result["output_path"]) as output:
            assert [page.get_text().strip() for page in output] == ["IC", "IC", ""]
            tables = _finite_maps(output)
            assert tables and all(set(t.values()) <= set("IC") for t in tables)
            # Physical removal remains after the generated black paint goes.
            page = output[0]
            output.update_stream(page.get_contents()[-1], b"")
            assert page.get_text().strip() == "IC"
    finally:
        processor.cleanup()


def test_true_resource_reference_not_font_program_identity(tmp_path):
    path = tmp_path / "source.pdf"
    _source(path, ["P", "U"], cmap=False)
    maps = GeneratedMappings()
    with fitz.open(path) as source, fitz.open() as combined:
        target = combined.new_page(width=600, height=150)
        for i, keep in enumerate(["P", "U"]):
            expected = PageText.read(source[i], source=True)
            data = PDFProcessor._render_visible_pdf(source, pages=[(i, expected)], mappings=maps)
            with fitz.open(stream=data, filetype="pdf") as output:
                ref = output[0].get_fonts()[0][0]
                pdf = fitz._as_pdf_document(output)
                # Same font program, but two independently generated resources
                # have different live codes. Manufacture one stale entry each.
                table = {1: ord("P"), 2: ord("U"), 3+i: ord("B" if i == 0 else "L")}
                maps.write(pdf, fitz.mupdf.pdf_load_object(pdf, ref), table)
                target.show_pdf_page(fitz.Rect(i*300, 0, (i+1)*300, 150), output, 0)
        maps.prune(combined, "unproved")
        with fitz.open(stream=combined.tobytes(garbage=4), filetype="pdf") as result:
            assert result[0].get_text().split() == ["P", "U"]
            tables = _finite_maps(result)
            assert sorted([tuple(t.values()) for t in tables]) == [("P",), ("U",)]


def test_untrusted_cmap_name_does_not_authorize_mutation(tmp_path):
    path = tmp_path / "normal.pdf"
    _source(path, ["PUBLIC", ""])
    maps = GeneratedMappings()
    with fitz.open(path) as doc:
        ref = doc[0].get_fonts()[0][0]
        cmap = int(doc.xref_get_key(ref, "ToUnicode")[1].split()[0])
        data = doc.xref_stream(cmap).replace(b"/Adobe-Identity-UCS", b"/Redactera-Replay-UCS")
        doc.update_stream(cmap, data)
        # The current operation has generated another actual table, but the
        # arbitrary source name doesn't identify that table.
        temp = fitz.open()
        try:
            temp.new_page()
            temp[0].insert_font(fontname="Fx", fontbuffer=private_font())
            font_ref = temp[0].get_fonts()[0][0]
            pdf = fitz._as_pdf_document(temp)
            maps.write(pdf, fitz.mupdf.pdf_load_object(pdf, font_ref), {2: ord("U")})
            maps.prune(doc, "unproved")
            assert doc.xref_stream(cmap) == data
        finally:
            temp.close()


def test_conflicting_source_mapping_never_reaches_online_request(tmp_path):
    first, second, path = (tmp_path / f"{name}.pdf" for name in ["a", "b", "combined"])
    program = private_font()
    _source(first, ["PUBLIC"], cmap=False, font_data=program)
    _source(second, ["PUBLIC"], cmap=False, font_data=program)
    with fitz.open(first) as a, fitz.open(second) as b:
        # Distinct PDF font references may give the same glyph different
        # meanings. The writer deduplicates by font program; don't select
        # one arbitrarily when both are needed.
        font = b[0].get_fonts()[0][0]
        cmap = int(b.xref_get_key(font, "ToUnicode")[1].split()[0])
        raw = b.xref_stream(cmap)
        replaced = raw.replace(b"<0001> <0050>", b"<0001> <0051>")
        assert replaced != raw
        b.update_stream(cmap, replaced)
        a.insert_pdf(b)
        a.new_page()
        a.save(path)
    with fitz.open(path) as source:
        assert [page.get_text().strip() for page in source] == ["PUBLIC", "QUBLIC", ""]
        refs = [source[i].get_fonts()[0][0] for i in (0, 1)]
        assert refs[0] != refs[1]
        assert source.extract_font(refs[0])[-1] == source.extract_font(refs[1])[-1]
    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages") as fetch:
            with pytest.raises(UserFacingError, match="第2页文字"):
                processor.desensitize(str(path), ["PUB"], settings("paddle"))
            fetch.assert_not_called()
    finally:
        processor.cleanup()


def test_normal_mapping_remains_normal(tmp_path):
    path = tmp_path / "normal.pdf"
    _source(path, ["PUBLIC"])
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(path), ["PUBL"], settings("local"))
        with fitz.open(result["output_path"]) as output:
            assert output[0].get_text().strip() == "IC"
            assert not _finite_maps(output)
    finally:
        processor.cleanup()
