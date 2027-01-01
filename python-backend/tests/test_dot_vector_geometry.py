"""Vector clipping and physical crossing removal, using generated fixtures only."""
import re
from unittest.mock import patch

import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings


@pytest.fixture
def processor(monkeypatch):
    monkeypatch.setattr("pdf_processor.read_ocr_data", lambda *_a, **_k: {"tokens": []})
    value = PDFProcessor()
    yield value
    value.cleanup()


def _stream(doc, page, data):
    xref = doc.get_new_xref()
    doc.update_object(xref, "<<>>")
    doc.update_stream(xref, data)
    page.set_contents(xref)


@pytest.mark.parametrize("mode", ["local", "paddle", "baidu"])
@pytest.mark.parametrize("clip,paint", [
    (b"0 0 60 300 re", b"130 140 35 8 re 130 148 8 35 re 157 148 8 35 re f"),
    (b"0 0 m 100 0 l 100 40 l 30 40 l 30 300 l 0 300 l h", b"130 140 35 8 re 130 148 8 35 re 157 148 8 35 re f"),
    (b"0 0 60 300 re", b"130 140 35 8 re f 130 148 8 35 re f 157 148 8 35 re f"),
    (b"0 0 300 300 re 120 120 60 80 re", b"130 140 35 8 re f 130 148 8 35 re f 157 148 8 35 re f"),
])
def test_hidden_vector_does_not_reach_delivery_or_request(processor, tmp_path, mode, clip, paint):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        doc.new_page(width=300, height=300).insert_text((20, 40), "TARGET")
        doc.new_page(width=300, height=300)  # Ensure online modes have an OCR page.
        page = doc.new_page(width=300, height=300)
        # A compound painted outline outside the clip remains recoverable from
        # a raw rewrite (regardless of whether its original color was visible).
        _stream(doc, page, b"q " + clip + b" W* n 1 0 0 rg " + paint + b" Q")
        page.insert_text((20, 40), "PUBLIC")
        doc.save(source)
        assert any(d.get("fill") == (1, 0, 0) for d in page.get_drawings())

    def inspect(path):
        with fitz.open(path) as doc:
            assert not any(d.get("fill") == (1, 0, 0) for d in doc[2].get_drawings())
            assert "PUBLIC" in doc[2].get_text()

    def simulated(path, *_a, **_k):
        inspect(path)
        return [{"img_w": 300, "img_h": 300, "tokens": []} for _ in range(3)]

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=simulated) as fetch, \
         patch.object(processor, "_get_page_ocr_data_baidu", return_value={"tokens": [], "scale_to_pdf": 1}) as baidu:
        try:
            result = processor.desensitize(str(source), ["TARGET"], dict(settings(mode), redaction_scope="strict"))
        except UserFacingError as exc:
            assert re.search("第3页.*图形", str(exc)), str(exc)
            fetch.assert_not_called()
            baidu.assert_not_called()
        else:
            inspect(result["output_path"])


@pytest.mark.parametrize("kind", ["background", "rule"])
def test_simple_crossing_splits_only_authorized_region(processor, tmp_path, kind):
    path = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=200)
        if kind == "background":
            page.draw_rect((10, 35, 280, 95), color=None, fill=(1, 1, 1))
        else:
            page.draw_line((10, 70), (280, 70), color=(0, 0, 0), width=.6)
        page.insert_text((100, 80), "TARGET", fontsize=16)
        page.insert_text((20, 120), "PUBLIC")
        doc.save(path)
    with fitz.open(path) as doc:
        before = [doc[0].get_pixmap(dpi=288, clip=clip).samples
                  for clip in (fitz.Rect(15,40,80,90), fitz.Rect(190,40,250,90))]
    result = processor.desensitize(str(path), ["TARGET"], {"redaction_scope":"strict", "fuzzy_match_enabled": False})
    with fitz.open(result["output_path"]) as doc:
        p = doc[0]
        assert p.get_text().strip() == "PUBLIC"
        assert [p.get_pixmap(dpi=288, clip=clip).samples
                for clip in (fitz.Rect(15,40,80,90), fitz.Rect(190,40,250,90))] == before
        assert result["review"]["regions"]
        drawings = p.get_drawings()
        mask = drawings[-1]["rect"]
        pieces = [item[1] for drawing in drawings[:-1] for item in drawing["items"] if item[0] == "re"]
        assert len(pieces) == (4 if kind == "background" else 2)
        assert all(not piece.intersects(mask) for piece in pieces)


@pytest.mark.parametrize("geometry", [
    b"30 70 90 100 re",
    b"30 70 m 120 70 l 75 170 l h",
])
def test_normal_clipped_rectangle_has_no_hidden_paint_and_same_pixels(processor, tmp_path, geometry):
    path = tmp_path / "normal.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=200)
        _stream(doc, page, b"q " + geometry + b" W n 1 0 0 rg 20 45 130 140 re f Q")
        page.insert_text((20, 15), "PUBLIC")
        doc.save(path)
        reference = page.get_pixmap(dpi=144).samples
    result = processor.desensitize(str(path), ["ABSENT"])
    with fitz.open(result["output_path"]) as doc:
        p = doc[0]
        assert p.get_pixmap(dpi=144).samples == reference
        paths = [d for d in p.get_drawings() if d.get("fill") == (1, 0, 0)]
        assert len(paths) == 1
        assert paths[0]["rect"] == fitz.Rect(30, 30, 120, 130)
        assert "PUBLIC" in p.get_text()


@pytest.mark.parametrize("mode", ["local", "paddle", "baidu"])
def test_partial_compound_clip_blocks_before_request(processor, tmp_path, mode):
    path = tmp_path / "partial.pdf"
    with fitz.open() as doc:
        doc.new_page(width=200, height=200)
        page = doc.new_page(width=200, height=200)
        # The first filled subpath is visible, the second hidden. Cannot
        # approve the whole compound just because the overall bounds overlap.
        _stream(doc, page, b"q 0 0 100 200 re W n 1 0 0 rg 25 60 20 20 re 130 60 20 20 re f Q")
        page.insert_text((10, 15), "PUBLIC")
        doc.save(path)
    with patch.object(processor, "_fetch_paddle_all_pages") as paddle, \
         patch.object(processor, "_get_page_ocr_data_baidu") as baidu:
        with pytest.raises(UserFacingError, match="第2页裁剪图形"):
            processor.desensitize(str(path), ["ABSENT"], settings(mode))
        paddle.assert_not_called()
        baidu.assert_not_called()
