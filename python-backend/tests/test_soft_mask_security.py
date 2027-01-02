"""A PDF soft mask is not physical deletion of the paint it conceals."""
import io
from unittest.mock import patch

import numpy as np
import pymupdf as fitz
import pytest
from PIL import Image

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings


def _object(doc, value, stream=None):
    ref = doc.get_new_xref()
    doc.update_object(ref, value)
    if stream is not None:
        doc.update_stream(ref, stream)
    return ref


def _make_source(path, kind, *, apply=True):
    with fitz.open() as doc:
        doc.new_page(width=300, height=200).insert_text((20, 40), "TARGET")
        doc.new_page(width=300, height=200)
        page = doc.new_page(width=300, height=200)
        page.insert_text((20, 40), "PUBLIC")
        if kind == "text":
            page.insert_text((130, 90), "HIDDEN", fontsize=20, color=(1, 0, 0))
        elif kind == "image":
            data = io.BytesIO()
            Image.new("RGB", (40, 40), (255, 0, 0)).save(data, format="PNG")
            page.insert_image(fitz.Rect(130, 65, 165, 100), stream=data.getvalue())
        elif kind == "vector":
            page.draw_rect((130, 65, 165, 100), fill=(1, 0, 0), color=None)
        paint = page.get_contents()[-1]
        # Standard luminosity mask: the left-side strip is opaque, the
        # remainder is transparent. The red payload lies entirely outside.
        form = _object(doc, "<< /Type /XObject /Subtype /Form /BBox [0 0 300 200] "
                       "/Resources <<>> /Group << /S /Transparency /CS /DeviceGray /I true >> >>",
                       b"0 g 0 0 300 200 re f 1 g 0 0 80 200 re f")
        gs = _object(doc, f"<< /Type /ExtGState /SMask << /S /Luminosity /G {form} 0 R >> >>")
        resources = doc.xref_get_key(page.xref, "Resources")
        ref = int(resources[1].split()[0]) if resources[0] == "xref" else page.xref
        prefix = "" if resources[0] == "xref" else "Resources/"
        doc.xref_set_key(ref, prefix + "ExtGState", f"<< /SM {gs} 0 R >>")
        if kind == "shade":
            shading = _object(doc, "<< /ShadingType 2 /ColorSpace /DeviceRGB "
                              "/Coords [130 65 165 100] /Function << /FunctionType 2 /Domain [0 1] "
                              "/C0 [1 0 0] /C1 [1 .1 0] /N 1 >> /BBox [130 65 165 100] "
                              "/Extend [true true] >>")
            doc.xref_set_key(ref, prefix + "Shading", f"<< /Sh0 {shading} 0 R >>")
            doc.update_stream(paint, doc.xref_stream(paint) + b" q /SM gs /Sh0 sh Q")
        elif apply:
            doc.update_stream(paint, b"q /SM gs " + doc.xref_stream(paint) + b" Q")
        doc.save(path)
        doc.xref_set_key(gs, "SMask", "/None")
        recovered = doc.tobytes(garbage=4)
    # Verify the concealed source is actually recoverable, not merely an
    # inferred risk from the presence of an arbitrary mask dictionary.
    def red_count(page):
        pix = page.get_pixmap(dpi=144)
        rgb = np.frombuffer(pix.samples, np.uint8).reshape(-1, 3)
        return int(((rgb[:, 0] > 160) & (rgb[:, 1] < 100) & (rgb[:, 2] < 100)).sum())

    with fitz.open(path) as original, fitz.open(stream=recovered, filetype="pdf") as unmasked:
        assert (red_count(original[2]) == 0) is apply
        assert red_count(unmasked[2]) > 0


@pytest.mark.parametrize("kind,reason", [("text", "文字"), ("image", "图像"), ("vector", "图形"), ("shade", "图形")])
@pytest.mark.parametrize("mode", ["local", "paddle", "baidu"])
def test_live_soft_mask_cannot_carry_recoverable_paint(tmp_path, kind, reason, mode):
    source = tmp_path / "soft-mask.pdf"
    _make_source(source, kind)
    app = PDFProcessor()
    try:
        with patch.object(app, "_fetch_paddle_all_pages",
                          return_value=[{"tokens": [], "img_w": 300, "img_h": 200}] * 3) as paddle, \
             patch.object(app, "_get_page_ocr_data_baidu",
                          return_value={"tokens": [], "scale_to_pdf": 1}) as baidu, \
             patch("pdf_processor.read_ocr_data", return_value={"tokens": []}):
            with pytest.raises(UserFacingError, match=f"第3页.*{reason}"):
                app.desensitize(str(source), ["TARGET"], settings(mode))
            paddle.assert_not_called()
            baidu.assert_not_called()
    finally:
        app.cleanup()


def test_unused_soft_mask_resource_does_not_block_public_paint(tmp_path):
    source = tmp_path / "unused-soft-mask.pdf"
    _make_source(source, "vector", apply=False)
    app = PDFProcessor()
    try:
        with patch("pdf_processor.read_ocr_data", return_value={"tokens": []}):
            result = app.desensitize(str(source), ["TARGET"], settings("local"))
        with fitz.open(result["output_path"]) as doc:
            assert "TARGET" not in doc[0].get_text()
            assert "PUBLIC" in doc[2].get_text()
            assert any(g.get("fill") == (1, 0, 0) for g in doc[2].get_drawings())
    finally:
        app.cleanup()
