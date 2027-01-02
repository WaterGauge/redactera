"""Repeated rectangular background cuts retain only authorized geometry."""
import numpy as np
import pymupdf as fitz
import pytest

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor

SETTINGS = {"redaction_scope": "strict", "fuzzy_match_enabled": False}


@pytest.fixture
def processor(monkeypatch):
    monkeypatch.setattr("pdf_processor.read_ocr_data", lambda *_a, **_k: {"tokens": []})
    app = PDFProcessor()
    yield app
    app.cleanup()


def _masked_regions(result, page):
    for item in result["review"]["regions"]:
        points = [fitz.Point(x * page.rect.width, y * page.rect.height) for x, y in item["polygon"]]
        yield fitz.Rect(min(p.x for p in points), min(p.y for p in points),
                        max(p.x for p in points), max(p.y for p in points))


def _check_outside(source, output, areas):
    for dpi in (144, 288):
        before, after = (page.get_pixmap(dpi=dpi) for page in (source, output))
        a, b = (np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
                for pix in (before, after))
        changed = np.any(a != b, axis=2)
        for rect in areas:
            hit = (rect * fitz.Matrix(dpi / 72, dpi / 72)).irect
            changed[max(0, hit.y0-2):hit.y1+2, max(0, hit.x0-2):hit.x1+2] = False
        assert not changed.any(), f"Changed public pixels at {dpi} dpi"
    for drawing in output.get_drawings():
        if drawing.get("fill") and drawing["fill"] != (0, 0, 0):
            assert all(item[0] == "re" and not any(item[1].intersects(area) for area in areas)
                       for item in drawing["items"])


@pytest.mark.parametrize("clipped", [False, True])
@pytest.mark.parametrize("stage", ["prior", "reopen", "overlap", "covered"])
def test_background_can_be_cut_again(processor, tmp_path, clipped, stage):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        p = doc.new_page(width=500, height=180)
        p.draw_rect((8, 40, 490, 100), color=None, fill=(.8, .7, .6))
        if clipped:
            ref = p.get_contents()[-1]
            doc.update_stream(ref, b"q 16 20 470 150 re W n " + doc.xref_stream(ref) + b" Q")
        for x, word in [(40, "FIRST"), (120, "NEXT"), (245, "THIRD"), (365, "PUBLIC")]:
            p.insert_text((x, 84 if stage == "overlap" and word == "NEXT" else 75), word, fontsize=14)
        doc.save(source)

    areas = []
    if stage == "prior":
        marked = tmp_path / "marked.pdf"
        with fitz.open(source) as doc:
            doc[0].add_redact_annot(fitz.Rect(32, 54, 95, 87), fill=None)
            doc.save(marked)
        result = processor.desensitize(str(marked), ["NEXT"], SETTINGS)
    else:
        result = processor.desensitize(str(source), ["FIRST"], SETTINGS)
        with fitz.open(result["output_path"]) as doc:
            areas.extend(_masked_regions(result, doc[0]))
        if stage in ("overlap", "covered"):
            marked = tmp_path / "marked.pdf"
            with fitz.open(result["output_path"]) as doc:
                # This partly cuts the earlier black mask as well as the
                # background, creating another genuine compound fill.
                rect = fitz.Rect(65, 68, 165, 91) if stage == "overlap" else fitz.Rect(30, 50, 165, 95)
                doc[0].add_redact_annot(rect, fill=None)
                doc.save(marked)
            result = processor.desensitize(str(marked), ["ABSENT"], SETTINGS)
        else:
            result = processor.desensitize(result["output_path"], ["NEXT"], SETTINGS)

    with fitz.open(result["output_path"]) as doc:
        areas.extend(_masked_regions(result, doc[0]))
    # A third pass proves that newly split black pieces and prior background
    # holes can still be handled after reopening the actual exported file.
    final = processor.desensitize(result["output_path"], ["THIRD"], SETTINGS)
    with fitz.open(source) as original, fitz.open(final["output_path"]) as output:
        p = output[0]
        areas.extend(_masked_regions(final, p))
        assert p.get_text().split() == ["PUBLIC"]
        _check_outside(original[0], p, areas)


@pytest.mark.parametrize("mask", ["missing", "partial", "overlap", "earlier", "transparent", "wrong_color", "clipped"])
def test_unproved_source_compound_remains_rejected(processor, tmp_path, mask):
    source = tmp_path / "source.pdf"
    with fitz.open() as doc:
        p = doc.new_page(width=300, height=180)
        black = (0, 0, 0) if mask != "wrong_color" else (0, 0, .1)
        gap = fitz.Rect(60, 40, 120, 100)
        if mask == "earlier":
            p.draw_rect(gap, color=None, fill=black)
        shape = p.new_shape()
        # Native source compound with one detached rectangle on either side
        # of a hole; no provenance marker distinguishes it from a broken fill.
        shape.draw_rect(fitz.Rect(10, 40, 60, 100))
        shape.draw_rect(fitz.Rect(120, 40, 280, 100))
        shape.finish(color=None, fill=(.8, .7, .6))
        shape.commit()
        if mask not in ("missing", "earlier"):
            if mask == "partial":
                gap.y1 -= 5
            if mask == "overlap":
                gap.x0 -= 1
            p.draw_rect(gap, color=None, fill=black, fill_opacity=.5 if mask == "transparent" else 1)
            if mask == "clipped":
                ref = p.get_contents()[-1]
                doc.update_stream(ref, b"q 65 0 235 180 re W n " + doc.xref_stream(ref) + b" Q")
        p.insert_text((150, 75), "TARGET", fontsize=14)
        p.insert_text((20, 140), "PUBLIC", fontsize=14)
        doc.save(source)
    before = source.read_bytes()
    with pytest.raises(UserFacingError, match="第1页.*图形"):
        processor.desensitize(str(source), ["TARGET"], SETTINGS)
    assert source.read_bytes() == before
