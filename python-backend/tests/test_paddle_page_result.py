"""Distinguish a valid empty recognition from a lost OCR page/block result."""
import json
from unittest.mock import Mock, patch

import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings


@pytest.mark.parametrize("variant", ["missing_list", "null_list", "missing_text", "null_text",
                                      "valid_target", "valid_empty"])
def test_paddle_page_result_contract(tmp_path, variant):
    source = tmp_path / "mixed.pdf"
    with fitz.open() as doc:
        doc.new_page(width=300, height=200).insert_text((20, 40), "TARGET PUBLIC")
        with fitz.open() as raster:
            page = raster.new_page(width=300, height=200)
            page.insert_text((40, 100), "PUBLIC" if variant == "valid_empty" else "TARGET", fontsize=28)
            image = page.get_pixmap(dpi=150).tobytes("png")
        page = doc.new_page(width=300, height=200)
        page.insert_image(page.rect, stream=image)
        before = page.get_pixmap(dpi=144).samples
        doc.save(source)

    last = {"width": 625, "height": 417}
    if variant != "missing_list":
        last["parsing_res_list"] = None if variant == "null_list" else (
            [] if variant == "valid_empty" else [{"block_content": "TARGET", "block_bbox": [70, 150, 335, 220]}])
        if variant == "missing_text":
            del last["parsing_res_list"][0]["block_content"]
        elif variant == "null_text":
            last["parsing_res_list"][0]["block_content"] = None
    payload = {"result": {"layoutParsingResults": [
        {"prunedResult": {"width": 625, "height": 417, "parsing_res_list": []}},
        {"prunedResult": last},
    ]}}
    submitted = Mock(status_code=200, headers={"content-type": "application/json"})
    submitted.json.return_value = {"data": {"jobId": "synthetic"}}
    polled = Mock(status_code=200)
    polled.json.return_value = {"data": {"state": "done", "resultUrl": {"jsonUrl": "https://8.8.8.8/result"}}}
    downloaded = Mock(status_code=200, text=json.dumps(payload))
    app = PDFProcessor()
    try:
        with patch("pdf_processor.paddle_request", side_effect=[submitted, polled, downloaded]), \
             patch("pdf_processor.wait_for", return_value=None):
            if variant.startswith(("missing_", "null_")):
                with pytest.raises(UserFacingError, match="PaddleOCR returned an incomplete page result"):
                    app.desensitize(str(source), ["TARGET"], settings("paddle", "paragraph"))
            else:
                result = app.desensitize(str(source), ["TARGET"], settings("paddle", "paragraph"))
                assert len(result["review"]["regions"]) == (1 if variant == "valid_empty" else 2)
                with fitz.open(result["output_path"]) as doc:
                    assert "TARGET" not in doc[0].get_text()
                    page = doc[1]
                    if variant == "valid_empty":
                        assert page.get_pixmap(dpi=144).samples == before
                    else:
                        mask = page.get_contents()[-1]
                        assert b"Do" not in doc.xref_stream(mask)
                        doc.update_stream(mask, b"")
                        assert min(page.get_pixmap(dpi=144).samples) >= 160
    finally:
        app.cleanup()
