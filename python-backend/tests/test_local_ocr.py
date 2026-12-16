from unittest.mock import Mock
import pytest
import local_ocr


@pytest.mark.parametrize('kind', ['JPEG', 'GIF', 'TIFF', 'BMP', 'JPEG2000'])
def test_local_ocr_accepts_only_internal_png(monkeypatch, kind):
    import io
    from PIL import Image, UnidentifiedImageError
    image = Image.new('RGB', (16, 16), 'white')
    alternate = io.BytesIO()
    image.save(alternate, format=kind)
    # A real, harmless image would be accepted by the generic decoder.
    with Image.open(io.BytesIO(alternate.getvalue())) as decoded:
        assert decoded.format == kind
    load = Mock()
    monkeypatch.setattr(local_ocr, "_engine", load)
    with pytest.raises(UnidentifiedImageError):
        local_ocr.read_ocr_data(alternate.getvalue())
    load.assert_not_called()


def test_blank_then_multilingual_page_offline(monkeypatch):
    import pymupdf as fitz
    import socket
    monkeypatch.setattr(socket, "getaddrinfo", Mock(side_effect=AssertionError("network")))
    with fitz.open() as doc:
        page = doc.new_page(width=400, height=120)
        assert not local_ocr.read_ocr_data(page.get_pixmap().tobytes("png"))["tokens"]
        page.insert_text((20, 56), "测试中文", fontname="china-s", fontsize=32)
        result = local_ocr.read_ocr_data(page.get_pixmap(dpi=150).tobytes("png"))
        assert "".join(t["text"] for t in result["tokens"]) == "测试中文"
        assert all(t["w"] > 0 and t["h"] > 0 for t in result["tokens"])


@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
def test_local_coverage_keeps_internal_gaps_and_faint_strokes(scope):
    import numpy as np
    import pymupdf as fitz
    from pdf_processor import PDFProcessor, normalize_settings

    processor = PDFProcessor()
    try:
        for box, strokes, color, target in [
            ((20, 10, 36, 40), [(15, 25), (31, 44)], 0, (20, 36)),
            ((40, 10, 60, 30), [(42, 48), (52, 58)], 180, (42, 58)),
            ((40, 10, 60, 30), [(36, 62)], 180, (36, 62)),
        ]:
            gray = np.full((60, 80), 255, dtype=np.uint8)
            if color and len(strokes) == 2:
                gray[12:28, 34:38] = gray[12:28, 62:66] = 0
            top, bottom = (12, 28) if color else (15, 39)
            for start, end in strokes:
                gray[top:bottom, start:end] = color
            x, y, right, base = box
            rects, _ = processor._find_ocr_rects_with_warnings(
                [("A", x, y, right - x, base - y)], "A", 60, 80, 1,
                normalize_settings({"redaction_scope": scope}), gray=gray)
            rect, = rects
            assert rect.contains(fitz.Rect(target[0], top, target[1], bottom))
    finally:
        processor.cleanup()
