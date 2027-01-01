"""The pinned PDF writer must not expose hidden paint or change public group compositing."""
from unittest.mock import patch

import pymupdf as fitz
import pytest
from PIL import Image
import io

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings
from .test_soft_mask_security import _object


@pytest.fixture
def processor(monkeypatch):
    monkeypatch.setattr("pdf_processor.read_ocr_data", lambda *_a, **_k: {"tokens": []})
    value = PDFProcessor()
    yield value
    value.cleanup()


def _group_document(path, kind, alpha, blend="Normal"):
    with fitz.open() as doc:
        doc.new_page(width=300, height=200).insert_text((20, 40), "TARGET")
        page = doc.new_page(width=300, height=200)
        page.draw_rect((40, 50, 260, 140), color=None, fill=(0, 1, 0))
        page.insert_text((20, 30), "PUBLIC")
        resources = ""
        if kind == "text":
            font = page.insert_font(fontname="helv")
            resources = f"/Font << /F0 {font} 0 R >>"
            stream = b"1 0 0 rg BT /F0 22 Tf 100 100 Td (HIDDEN) Tj ET"
        elif kind == "image":
            data = io.BytesIO()
            Image.new("RGB", (10, 10), (255, 0, 0)).save(data, format="PNG")
            ref = page.insert_image((10, 150, 20, 160), stream=data.getvalue())
            doc.update_stream(page.get_contents()[-1], b"")
            resources = f"/XObject << /Im0 {ref} 0 R >>"
            stream = b"q 50 0 0 30 100 80 cm /Im0 Do Q"
        else:
            stream = b"1 0 0 rg 100 80 50 30 re f"
        form = _object(doc, "<< /Type /XObject /Subtype /Form /BBox [0 0 300 200] "
                       "/Group << /S /Transparency /I true /K false >> "
                       f"/Resources << {resources} >> >>", stream)
        gs = _object(doc, f"<< /Type /ExtGState /CA {alpha} /ca {alpha} /BM /{blend} >>")
        res_ref = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
        doc.xref_set_key(res_ref, "ExtGState", f"<< /GroupState {gs} 0 R >>")
        doc.xref_set_key(res_ref, "XObject", f"<< /GroupForm {form} 0 R >>")
        invocation = _object(doc, "<<>>", b"q /GroupState gs /GroupForm Do Q")
        doc.xref_set_key(page.xref, "Contents",
                         "[" + " ".join(f"{xref} 0 R" for xref in [*page.get_contents(), invocation]) + "]")
        # A later, normal paint must not inherit the group's blend mode.
        page.draw_rect((190, 75, 240, 125), color=None, fill=(0, 0, 1))
        doc.new_page(width=300, height=200)  # Force an OCR request if safety checks permit.
        doc.save(path)


@pytest.mark.parametrize("kind,alpha,blend", [
    ("text", 0, "Normal"), ("image", 0, "Normal"), ("vector", 0, "Normal"),
    ("vector", .25, "Normal"), ("text", .5, "Normal"),
    ("vector", 1, "Multiply"), ("vector", 1, "Screen"),
])
@pytest.mark.parametrize("mode", ["local", "paddle", "baidu"])
def test_unsupported_group_stops_before_export_or_cloud(processor, tmp_path, kind, alpha, blend, mode):
    source = tmp_path / "group.pdf"
    _group_document(source, kind, alpha, blend)
    with patch.object(processor, "_fetch_paddle_all_pages") as paddle, \
         patch.object(processor, "_get_page_ocr_data_baidu") as baidu:
        with pytest.raises(UserFacingError, match="第2页透明图层无法可靠保留"):
            processor.desensitize(str(source), ["TARGET"], settings(mode, "strict"))
        paddle.assert_not_called()
        baidu.assert_not_called()


@pytest.mark.parametrize("kind", ["text", "image", "vector"])
def test_opaque_normal_group_is_preserved(processor, tmp_path, kind):
    source = tmp_path / "group.pdf"
    _group_document(source, kind, 1)
    with fitz.open(source) as doc:
        expected = doc[1].get_pixmap(dpi=144).samples

    def inspect(path):
        with fitz.open(path) as doc:
            assert doc[1].get_pixmap(dpi=144).samples == expected
            assert "PUBLIC" in doc[1].get_text()

    def fetch(path, *_a, **_k):
        inspect(path)
        return [{"tokens": [], "img_w": 300, "img_h": 200}] * 3

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch) as paddle:
        result = processor.desensitize(str(source), ["TARGET"], settings("paddle", "strict"))
        paddle.assert_called_once()
    inspect(result["output_path"])


@pytest.mark.parametrize("mode", ["local", "paddle", "baidu"])
def test_zero_opacity_paths_are_physically_removed(processor, tmp_path, mode):
    source = tmp_path / "zero-opacity-paths.pdf"
    with fitz.open() as doc:
        doc.new_page(width=300, height=200).insert_text((20, 40), "TARGET")
        page = doc.new_page(width=300, height=200)
        page.insert_text((20, 30), "PUBLIC")
        page.draw_rect((100, 80, 150, 110), color=None, fill=(1, 0, 0), fill_opacity=0)
        page.draw_line((100, 120), (150, 120), color=(1, 0, 0), width=4, stroke_opacity=0)
        page.draw_line((100, 140), (150, 140), color=(0, 0, 1), width=2)
        assert len(page.get_drawings()) == 3
        expected = page.get_pixmap(dpi=144).samples
        doc.new_page(width=300, height=200)
        doc.save(source)
    def inspect(path):
        with fitz.open(path) as doc:
            assert len(doc[1].get_drawings()) == 1
            assert doc[1].get_drawings()[0]["color"] == (0, 0, 1)
            assert doc[1].get_pixmap(dpi=144).samples == expected
            # Removing a remaining zero-opacity ExtGState must not reveal the red paths.
            for xref in range(1, doc.xref_length()):
                for key in ("ca", "CA"):
                    typ, val = doc.xref_get_key(xref, key)
                    if typ in ("int", "float") and float(val) == 0:
                        doc.xref_set_key(xref, key, "1")
            assert doc[1].get_pixmap(dpi=144).samples == expected

    def fetch(path, *_a, **_k):
        inspect(path)
        return [{"tokens": [], "img_w": 300, "img_h": 200}] * 3

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch), \
         patch.object(processor, "_get_page_ocr_data_baidu", return_value={"tokens": [], "scale_to_pdf": 1}):
        result = processor.desensitize(str(source), ["TARGET"], settings(mode, "strict"))
    inspect(result["output_path"])
