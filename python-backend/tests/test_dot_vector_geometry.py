"""Vector clipping and physical crossing removal, using generated fixtures only."""
from pathlib import Path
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


@pytest.mark.parametrize("kind,width", [("background", None), ("rule", .6), ("rule", .7)])
def test_simple_crossing_splits_only_authorized_region(processor, tmp_path, kind, width):
    path = tmp_path / "source.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=200)
        if kind == "background":
            page.draw_rect((10, 35, 280, 95), color=None, fill=(1, 1, 1))
        else:
            page.draw_line((10, 70), (280, 70), color=(0, 0, 0), width=width)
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
        if kind == "background":
            assert len(pieces) == 4
            assert all(not piece.intersects(mask) for piece in pieces)
        else:
            assert len(drawings) == 3
            left, right = drawings[:2]
            for stroke in (left, right):
                assert stroke["type"] == "s" and stroke["width"] == pytest.approx(width)
                assert stroke["lineCap"] == (0, 0, 0)
            assert left["items"] == [("l", fitz.Point(10, 70), fitz.Point(mask.x0, 70))]
            assert right["items"] == [("l", fitz.Point(mask.x1, 70), fitz.Point(280, 70))]


def test_partial_rule_cut_keeps_only_the_uncovered_strip(processor, tmp_path):
    path = tmp_path / "strip.pdf"
    mark = fitz.Rect(40, 40, 80, 90)
    with fitz.open() as doc:
        page = doc.new_page(width=150, height=150)
        page.draw_line((80, 10), (80, 140), width=1)
        page.insert_text((10, 130), "PUBLIC")
        # The centerline lies on the edge, but half the pen is inside.
        with pytest.raises(UserFacingError, match="第1页图形"):
            processor._check_redacted_vectors(page, [mark], after=True)
        page.add_redact_annot(mark, fill=None)
        doc.save(path)
    result = processor.desensitize(str(path), ["ABSENT"])
    with fitz.open(result["output_path"]) as doc:
        drawings = doc[0].get_drawings()
        assert drawings[-1]["rect"] == mark
        lines = [d["items"] for d in drawings[:-1] if d["type"] == "s"]
        assert lines == [[("l", fitz.Point(80, 10), fitz.Point(80, 40))],
                         [("l", fitz.Point(80, 90), fitz.Point(80, 140))],
                         [("l", fitz.Point(80.25, 40), fitz.Point(80.25, 90))]]
        assert [d["width"] for d in drawings[:-1]] == [1, 1, .5]
        from vector_geometry import rule_box
        strips = [rule_box(*d["items"][0][1:], d["width"]) for d in drawings[:-1]]
        assert strips[-1] == fitz.Rect(80, 40, 80.5, 90)
        assert all(not part.intersects(mark) for part in strips)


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

@pytest.mark.parametrize("scale,axis,partial", [
    (1.2, "h", False), (1.2, "v", False),
    (.75, "h", True), (1.2, "v", True),
])
def test_scaled_table_rule_fragments_preserve_native_pen(processor, tmp_path, scale, axis, partial):
    """The same Form matrix must survive sequential stroke/partial-strip writes."""
    import numpy as np
    from vector_geometry import rule_box

    path = tmp_path / "scaled.pdf"
    with fitz.open() as doc, fitz.open() as form:
        page = doc.new_page(width=300, height=480)
        grid = form.new_page(width=300 / scale, height=480 / scale)
        for i, width in enumerate([.1, .2, .3, .4, .5, .6, .7, .8, .9, 1, 1.25, 1.3, 1.5]):
            y = 28 + 34 * i
            page.insert_text((102, y), "TARGET", fontsize=14)
            page.insert_text((205, y), "PUBLIC", fontsize=14)
            if axis == "h":
                t = y - (15.05 if partial else 5)
                a, b = (10, t), (282, t)
            else:
                t = 102 if partial else 120
                a, b = (t, y - 21), (t, y + 8)
            grid.draw_line(fitz.Point(a) / scale, fitz.Point(b) / scale,
                           color=(.3, .4, .5), width=width / scale)
        page.show_pdf_page(page.rect, form, 0, overlay=False)
        doc.save(path)
    config = {"redaction_scope": "strict", "fuzzy_match_enabled": False}
    clean = processor.desensitize(str(path), ["ABSENT"], config)
    baseline = Path(clean["output_path"]).read_bytes()
    result = processor.desensitize(str(path), ["TARGET"], config)
    with fitz.open(stream=baseline, filetype="pdf") as src, fitz.open(result["output_path"]) as saved:
        assert saved[0].get_text().split() == ["PUBLIC"] * 13
        masks = [g["rect"] for g in saved[0].get_drawings() if g["type"] == "f" and g["rect"].width > 40]
        assert len(masks) == 13
        original = [rule_box(*g["items"][0][1:], g["width"]) for g in src[0].get_drawings() if g["type"] == "s"]
        kept = [rule_box(*g["items"][0][1:], g["width"]) for g in saved[0].get_drawings() if g["type"] == "s"]
        assert len(kept) == (39 if partial else 26)
        assert all(not part.intersects(mask) for part in kept for mask in masks)
        for dpi in (144, 288):
            def pixels(doc):
                p = doc[0].get_pixmap(dpi=dpi, colorspace=fitz.csGRAY)
                return np.frombuffer(p.samples, np.uint8).reshape(p.height, p.width)

            delta = pixels(src) != pixels(saved)
            matrix = fitz.Matrix(dpi / 72, dpi / 72)

            def exclude(r):
                delta[max(0, r.y0 - 2):r.y1 + 2, max(0, r.x0 - 2):r.x1 + 2] = False

            for mask in masks:
                exclude((mask * matrix).irect)
                if partial:
                    # A narrower pen joins the original one at the cut ends;
                    # allow only the antialias neighbourhood of those joins,
                    # not a changed long edge or a displaced line.
                    for line in original:
                        if line.intersects(mask):
                            if axis == "h":
                                for x in (mask.x0, mask.x1):
                                    exclude((fitz.Rect(x, line.y0, x, line.y1) * matrix).irect)
                            else:
                                for y in (mask.y0, mask.y1):
                                    exclude((fitz.Rect(line.x0, y, line.x1, y) * matrix).irect)
            assert not delta.any()
