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
