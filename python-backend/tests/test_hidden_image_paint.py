"""Visible controls and recoverable paint omitted by the image inventory."""
from unittest.mock import patch

import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings
from .test_soft_mask_security import _object


def _make(path, kind, state):
    with fitz.open() as doc:
        doc.new_page(width=300, height=200).insert_text((20, 40), "TARGET PUBLIC")
        page = doc.new_page(width=300, height=200)
        page.insert_text((20, 40), "HEADER")
        resources = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
        prefix = b"q "
        if state == "clip":
            prefix += b"80 80 20 40 re W n "
        if state == "zero":
            doc.xref_set_key(resources, "ExtGState", "<< /Hidden << /ca 0 >> >>")
            prefix += b"/Hidden gs "
        if kind == "shade":
            ref = _object(doc, "<< /ShadingType 2 /ColorSpace /DeviceRGB /BBox [0 0 100 40] "
                          "/Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] "
                          "/C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>")
            doc.xref_set_key(resources, "Shading", f"<< /Gradient {ref} 0 R >>")
            paint = b"1 0 0 1 80 80 cm /Gradient sh"
        else:
            mask = kind == "mask"
            fmt = "/ImageMask true /BitsPerComponent 1" if mask else "/ColorSpace /DeviceGray /BitsPerComponent 8"
            row = (b"\xff" * 5 + b"\x00" * 8) if mask else (b"\xff" * 40 + b"\x00" * 60)
            ref = _object(doc, f"<< /Type /XObject /Subtype /Image /Width 100 /Height 40 {fmt} >>", row * 40)
            doc.xref_set_key(resources, "XObject", f"<< /Im {ref} 0 R >>")
            paint = b"100 0 0 40 80 80 cm /Im Do"
        xref = page.get_contents()[-1]
        doc.update_stream(xref, doc.xref_stream(xref) + prefix + paint + b" Q")
        doc.new_page(width=300, height=200)
        doc.save(path)


@pytest.mark.parametrize("mode", ["local", "paddle"])
@pytest.mark.parametrize("kind,state", [
    ("mask", "clip"), ("mask", "zero"), ("image", "zero"), ("shade", "zero"),
    ("mask", "visible"), ("image", "visible"), ("shade", "visible"),
])
def test_paint_visibility_before_request_and_delivery(tmp_path, mode, kind, state):
    path = tmp_path / "paint.pdf"
    _make(path, kind, state)
    with fitz.open(path) as doc:
        expected = doc[1].get_pixmap(clip=fitz.Rect(80, 80, 180, 120), dpi=144)
        assert expected.is_unicolor == (state != "visible")

    def inspect(file, *args, **kwargs):
        with fitz.open(file) as doc:
            actual = doc[1].get_pixmap(clip=fitz.Rect(80, 80, 180, 120), dpi=144)
            if kind == "shade":
                assert actual.pixel(0, 40)[0] > 250
                assert actual.pixel(199, 40)[2] > 250
            else:
                assert actual.samples == expected.samples
        return [{"tokens": [], "img_w": 300, "img_h": 200}] * 3

    app = PDFProcessor()
    try:
        with patch.object(app, "_fetch_paddle_all_pages", side_effect=inspect) as send, \
                patch("pdf_processor.read_ocr_data", return_value={"tokens": []}):
            if state != "visible":
                with pytest.raises(UserFacingError, match="第2页"):
                    app.desensitize(str(path), ["TARGET"], settings(mode))
                send.assert_not_called()
            else:
                result = app.desensitize(str(path), ["TARGET"], settings(mode))
                inspect(result["output_path"])
                assert send.call_count == int(mode == "paddle")
    finally:
        app.cleanup()
