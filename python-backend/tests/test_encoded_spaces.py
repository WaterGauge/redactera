"""Replaying a blank encoded glyph must not change visible word boundaries."""
from unittest.mock import patch

import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor, PageText, TextSelection, TEXT_FLAGS
from .test_redaction_mixed_pages import settings


def _clip_last(document, page, clip):
    ref = page.get_contents()[-1]
    document.update_stream(ref, b"q " + clip + b" re W n " + document.xref_stream(ref) + b" Q")


@pytest.mark.parametrize("clip,visible", [
    (b"0 0 200 200", True),
    (b"49 115 2 20", True),
    (b"50 120 .1 20", False),
    (b"51 120 .1 20", False),
])
def test_separate_blank_run_survives_successive_rewrites(tmp_path, clip, visible):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=200)
        page.insert_text((50, 80), " ", fontsize=20)
        _clip_last(doc, page, clip)
        page.insert_text((20, 140), "TARGET", fontsize=20)
        page.insert_text((20, 170), "PUBLIC", fontsize=15)
        page.insert_text((20, 190), "KEEP", fontsize=10)
        original = PageText.read(page, source=True)
        assert original.text == " TARGETPUBLICKEEP"
        assert page.get_text(flags=TEXT_FLAGS).startswith(" ") == visible
        doc.save(source)
    app = PDFProcessor()
    try:
        with patch("pdf_processor.read_ocr_data", return_value={"tokens": []}):
            first = app.desensitize(str(source), ["TARGET"], settings("local"))
            second = app.desensitize(first["output_path"], ["PUBLIC"], settings("local"))
        for result, text in ((first, " PUBLICKEEP"), (second, " KEEP")):
            with fitz.open(result["output_path"]) as saved:
                page = saved[0]
                read = PageText.read(page, source=True)
                assert read.text == text
                assert len(read.glyphs) == len(text)
                assert read.origins[:2] == original.origins[:2]
                assert page.get_text(flags=TEXT_FLAGS).replace("\n", "") == (text if visible else text[1:])
    finally:
        app.cleanup()


@pytest.mark.parametrize("gap,space_in_visible_native_stream", [(0, False), (5, True)])
def test_omitted_blank_index_does_not_invent_word_boundary(tmp_path, gap, space_in_visible_native_stream):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=200)
        page.insert_text((50, 80), "A", fontsize=20)
        advance = fitz.Font("helv").text_length("A", fontsize=20)
        page.insert_text((50 + advance / 2, 80), " ", fontsize=20)
        # The space's whole paint is clipped, but it is an actual blank glyph.
        _clip_last(doc, page, b"5 5 5 5")
        page.insert_text((50 + advance + gap, 80), "B", fontsize=20)
        page.insert_text((50, 140), "PUBLIC", fontsize=20)
        expected = PageText.read(page, source=True)
        assert expected.text == "A BPUBLIC"
        visible = TextSelection.read(page)
        indexed = TextSelection.read(page, expected)
        assert indexed.native == visible.native == ("a b public " if space_in_visible_native_stream else "ab public ")
        assert indexed.normalized == visible.normalized == "ABPUBLIC"
        assert [letter.index for letter in indexed.stream[:2]] == [0, 2]
        doc.save(source)

    app = PDFProcessor()
    try:
        with patch("pdf_processor.read_ocr_data", return_value={"tokens": []}):
            result = app.desensitize(str(source), ["AB"], settings("local"))
        with fitz.open(result["output_path"]) as saved:
            assert PageText.read(saved[0], source=True).text == "PUBLIC"
            assert saved[0].get_text().strip() == "PUBLIC"
    finally:
        app.cleanup()


def test_replay_rejects_changed_visibility_of_encoded_blank():
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=200)
        page.insert_text((50, 80), " ", fontsize=20)
        expected = PageText.read(page, source=True)
        assert expected.text == " "
        _clip_last(doc, page, b"5 5 5 5")
        with pytest.raises(UserFacingError, match="第1页文字"):
            expected.verify(page)


def test_clipped_blank_survives_prior_marks_through_simulated_upload(tmp_path):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=220, height=220)
        page.insert_text((50, 80), " ", fontsize=20)
        _clip_last(doc, page, b"5 5 5 5")
        page.insert_text((50, 120), "PRIOR", fontsize=20)
        page.insert_text((50, 160), "TARGET", fontsize=20)
        page.insert_text((50, 200), "PUBLIC", fontsize=20)
        page.add_redact_annot(page.search_for("PRIOR")[0], fill=None)
        doc.new_page(width=220, height=220)  # simulated whole-file request
        doc.save(source)

    def fetch(path, *args, **kwargs):
        with fitz.open(path) as pending:
            assert PageText.read(pending[0], source=True).text == " TARGETPUBLIC"
            assert pending[0].get_text(flags=TEXT_FLAGS).replace("\n", "") == "TARGETPUBLIC"
        return [{"tokens": [], "img_w": 220, "img_h": 220} for _ in range(2)]

    app = PDFProcessor()
    try:
        with patch.object(app, "_fetch_paddle_all_pages", side_effect=fetch) as upload:
            result = app.desensitize(str(source), ["TARGET"], settings("paddle", "strict"))
        upload.assert_called_once()
        with fitz.open(result["output_path"]) as saved:
            assert PageText.read(saved[0], source=True).text == " PUBLIC"
            assert saved[0].get_text().strip() == "PUBLIC"
    finally:
        app.cleanup()
