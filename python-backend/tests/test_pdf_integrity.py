"""A good first page must never hide an unsafe later page."""
from unittest.mock import patch

import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings


@pytest.mark.parametrize("mode", ["local", "baidu", "paddle"])
@pytest.mark.parametrize("hit", [False, True])
def test_footer_shading_keeps_its_own_bounds_through_rewrites(tmp_path, mode, hit):
    source = tmp_path / "footer.pdf"
    with fitz.open() as doc:
        doc.new_page()
        doc.new_page().insert_text((50, 60), "TARGET")
        page = doc.new_page(width=320, height=300)
        page.insert_text((95, 100), "TARGET" if hit else "NORMAL", fontsize=16)
        page.insert_text((80, 180), "PUBLIC", fontsize=16)
        resources = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
        doc.xref_set_key(resources, "Shading",
                         "<< /Footer << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 320 0] "
                         "/Extend [true true] /BBox [40 40 240 65] /Function << /FunctionType 2 "
                         "/Domain [0 1] /C0 [1 1 1] /C1 [.6 .9 1] /N 1 >> >> >>")
        stream = doc.get_new_xref()
        doc.update_object(stream, "<<>>")
        doc.update_stream(stream, b"q /Footer sh Q")
        streams = page.get_contents()
        streams.insert(0 if hit else len(streams), stream)
        doc.xref_set_key(page.xref, "Contents", "[" + " ".join(f"{i} 0 R" for i in streams) + "]")
        doc.save(source)

    def check(page):
        assert [box for kind, box in page.get_bboxlog() if kind == "fill-shade"] == [(40, 235, 240, 260)]
        assert min(page.get_pixmap(clip=fitz.Rect(75, 160, 125, 195)).samples) < 100
        assert page.get_pixmap().pixel(180, 250)[0] < 230

    empty = {"tokens": [], "scale_to_pdf": 1, "img_w": 320, "img_h": 300}

    def recognize(page, *args, **kwargs):
        if page.number == 2:
            check(page)
        return empty

    def fetch(path, *args, **kwargs):
        with fitz.open(path) as upload:
            check(upload[2])
        return [empty, {}, empty]

    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch), \
                patch.object(processor, "_get_page_ocr_data_baidu", side_effect=recognize), \
                patch.object(processor, "_get_page_ocr_data", side_effect=recognize):
            result = processor.desensitize(str(source), ["TARGET"], settings(mode))
        with fitz.open(result["output_path"]) as saved:
            check(saved[2])
            assert saved[2].get_text().split() == (["PUBLIC"] if hit else ["NORMAL", "PUBLIC"])
    finally:
        processor.cleanup()


@pytest.mark.parametrize("kind", ["offcrop", "clip", "partial", "transparent", "changed", "missing"])
def test_bad_second_page_stops_before_cloud_or_delivery(tmp_path, kind):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((50, 60), "HIDDEN")
        page = doc.new_page()
        page.insert_text((50, 60), "PUBLIC")
        text = {"partial": "SHOW     HIDDEN", "changed": "···· HIDDEN"}.get(kind, "HIDDEN")
        page.insert_text((50, 100), text, fill_opacity=0 if kind == "transparent" else 1)
        xref = page.get_contents()[-1]
        if kind == "offcrop":
            page.set_cropbox(fitz.Rect(0, 0, 590, 75))
        elif kind in ("clip", "partial"):
            clip = b"0 0 5 5" if kind == "clip" else b"0 0 90 842"
            doc.update_stream(xref, b"q " + clip + b" re W n " + doc.xref_stream(xref) + b" Q")
        elif kind == "missing":
            doc.update_stream(xref, doc.xref_stream(xref) + b" /ImgPRIVATE Do")
        doc.new_page()  # Scan page would trigger a whole-document upload.
        doc.save(source)
    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages") as upload:
            with pytest.raises(UserFacingError, match="第2页"):
                processor.desensitize(str(source), ["HIDDEN"], settings("paddle"))
            upload.assert_not_called()
    finally:
        processor.cleanup()


@pytest.mark.parametrize("clip", [
    b"0 0 595 842 re 30 710 250 55 re W* n",
    b"0 0 m 595 0 l 595 842 l h W n",
    b"0 0 15 842 re 560 0 30 842 re W n",
])
def test_unselected_text_inside_complex_clip_stops_delivery_and_upload(tmp_path, clip):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((50, 60), "TARGET")
        page = doc.new_page()
        page.insert_text((50, 50), "PUBLIC")
        page.insert_text((50, 100), "PRIVATE")
        xref = page.get_contents()[-1]
        doc.update_stream(xref, b"q " + clip + b" " + doc.xref_stream(xref) + b" Q")
        doc.save(source)
        doc.new_page()
        doc.save(tmp_path / "scan.pdf")
    processor = PDFProcessor()
    try:
        reason = "^第2页文字被裁剪或无法可靠识别，已停止处理。$"
        with pytest.raises(UserFacingError, match=reason):
            processor.desensitize(str(source), ["TARGET"])
        with patch.object(processor, "_fetch_paddle_all_pages") as upload:
            with pytest.raises(UserFacingError, match=reason):
                processor.desensitize(str(tmp_path / "scan.pdf"), ["TARGET"], settings("paddle"))
            upload.assert_not_called()
    finally:
        processor.cleanup()


def test_finished_complex_clip_and_ordinary_text_clip_are_safe(tmp_path):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((50, 100), "PUBLIC")
        xref = page.get_contents()[-1]
        doc.update_stream(xref, b"q 0 0 m 50 0 l 50 50 l h W n 0 0 40 10 re f Q "
                          b"q 20 700 250 100 re W n " + doc.xref_stream(xref) + b" Q")
        page.insert_text((50, 200), "TARGET")
        doc.save(source)
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), ["TARGET"])
        with fitz.open(result["output_path"]) as saved:
            assert saved[0].get_text().strip() == "PUBLIC"
    finally:
        processor.cleanup()


def test_saved_text_changed_without_changing_page_count(tmp_path, monkeypatch):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((50, 60), "SECRET PUBLIC")
        doc.save(source)
    save = fitz.Document.save

    def replace(document, filename, **kwargs):
        document[0].insert_text((50, 150), "SECRET")
        save(document, filename, **kwargs)

    processor = PDFProcessor()
    monkeypatch.setattr(fitz.Document, "save", replace)
    try:
        with pytest.raises(UserFacingError, match="第1页文字"):
            processor.desensitize(str(source), ["SECRET"])
    finally:
        processor.cleanup()


@pytest.mark.parametrize("damage", [False, True])
def test_prior_and_new_redactions_check_each_rebuild(tmp_path, monkeypatch, damage):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        for y, word in enumerate(("OLD", "NEW", "PUBLIC"), start=1):
            page.insert_text((50, 50 * y), word)
        page.add_redact_annot(page.search_for("OLD")[0])
        doc.save(source)
    processor = PDFProcessor()
    render = processor._render_visible_pdf

    def replay(document, **kwargs):
        data = render(document, **kwargs)
        if damage and kwargs.get("prune_empty"):
            with fitz.open(stream=data) as rebuilt:
                rebuilt[0].insert_text((50, 200), "EXTRA")
                return rebuilt.tobytes()
        return data

    monkeypatch.setattr(processor, "_render_visible_pdf", replay)
    try:
        if damage:
            with pytest.raises(UserFacingError, match="第1页文字"):
                processor.desensitize(str(source), ["NEW"])
        else:
            result = processor.desensitize(str(source), ["NEW"])
            with fitz.open(result["output_path"]) as saved:
                assert saved[0].get_text().strip() == "PUBLIC"
            assert [region["origin"] for region in result["review"]["regions"]] == ["existing", "keyword"]
    finally:
        processor.cleanup()
