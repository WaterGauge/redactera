"""A good first page must never hide an unsafe later page."""
import io
from unittest.mock import patch

import pymupdf as fitz
import pytest
from fontTools.ttLib import TTFont

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_pdf_carrier_sanitization import private_font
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


@pytest.mark.parametrize("mode", ["paddle", "baidu"])
@pytest.mark.parametrize("conflict", ["文字", "渐变"])
def test_later_native_selection_conflict_stops_first_upload(tmp_path, mode, conflict):
    source = tmp_path / "overlap.pdf"
    with fitz.open() as doc:
        doc.new_page()  # Requires OCR before the first native hit.
        doc.new_page().insert_text((50, 60), "SECRET")
        page = doc.new_page()
        if conflict == "渐变":
            resources = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
            doc.xref_set_key(resources, "Shading",
                             "<< /S << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 320 0] "
                             "/Extend [true true] /Function << /FunctionType 2 /Domain [0 1] "
                             "/C0 [1 1 1] /C1 [.6 .9 1] /N 1 >> >> >>")
            stream = doc.get_new_xref()
            doc.update_object(stream, "<<>>")
            doc.update_stream(stream, b"q /S sh Q")
            page.set_contents(stream)
        else:
            page.insert_text((63, 60), "X")  # Public glyph inside the requested mask.
        page.insert_text((50, 60), "SECRET")
        doc.save(source)
    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages") as paddle, \
                patch.object(processor, "_get_page_ocr_data_baidu") as baidu:
            with pytest.raises(UserFacingError, match=f"第3页{conflict}"):
                processor.desensitize(str(source), ["SECRET"], settings(mode))
            paddle.assert_not_called()
            baidu.assert_not_called()
    finally:
        processor.cleanup()


def _draw_class(page, offset, shear=0):
    page.insert_font(fontname="F0", fontbuffer=fitz.Font("hebo").buffer)
    page.insert_text((60, 110), "CLASS ", fontsize=12)
    x = 60 + fitz.get_text_length("CLASS ", fontsize=12)
    if offset is None:
        page.insert_text((x, 110), "II", fontname="F0", fontsize=12)
    else:
        morph = (fitz.Point(x, 110), fitz.Matrix(1, 0, shear, 1, 0, 0))
        for xx in (x + offset, x):
            page.insert_text((xx, 110), "I", fontname="F0", fontsize=12, morph=morph)
    page.insert_text((x + 3.336 + max(offset or 3.336, 2), 110), " DEVICE", fontsize=12)
    page.insert_text((70, 260), "PUBLIC")


@pytest.mark.parametrize("mode", ["local", "baidu", "paddle"])
@pytest.mark.parametrize("keyword,shear", [
    ("PREABCPOST", 0), ("ABCABC", 0), ("CLASS I DEVICE", 0), ("CLASS II DEVICE", 0),
    ("CLASS I DEVICE", -0.2), ("CLASS II DEVICE", -0.2),
])
def test_overprint_cannot_hide_or_invent_a_match(tmp_path, mode, keyword, shear):
    source = tmp_path / "overprint.pdf"
    with fitz.open() as doc:
        doc.new_page()  # Requires OCR before the first native hit.
        doc.new_page().insert_text((40, 70), keyword)
        page = doc.new_page()
        if keyword.startswith("CLASS"):
            _draw_class(page, 1.7, shear)
        else:
            page.insert_text((38, 110), "PRE", fontsize=16)
            page.insert_text((70, 110), "ABC", fontsize=16)
            page.insert_text((70.5, 110), "ABC", fontsize=16)
            page.insert_text((104, 110), "POST", fontsize=16)
        doc.save(source)
    processor = PDFProcessor()
    try:
        empty = {"tokens": [], "scale_to_pdf": 1, "img_w": 595, "img_h": 842}
        with patch.object(processor, "_fetch_paddle_all_pages", return_value=[empty, {}, {}]) as paddle, \
                patch.object(processor, "_get_page_ocr_data_baidu", return_value=empty) as baidu, \
                patch.object(processor, "_get_page_ocr_data", return_value=empty):
            with pytest.raises(UserFacingError, match="第3页文字重叠"):
                processor.desensitize(str(source), [keyword], settings(mode))
            paddle.assert_not_called()
            baidu.assert_not_called()
    finally:
        processor.cleanup()


@pytest.mark.parametrize("offset,shear", [(None, 0), (3.336, 0), (2, 0), (3.336, -0.2), (2, -0.2)])
@pytest.mark.parametrize("keyword", ["CLASS I DEVICE", "CLASS II DEVICE"])
def test_distinct_repeated_letters_keep_their_count(tmp_path, offset, shear, keyword):
    source = tmp_path / "normal.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 70), keyword)
        _draw_class(doc.new_page(), offset, shear)
        doc.save(source)
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), [keyword], settings("local"))
        with fitz.open(result["output_path"]) as saved:
            expected = "PUBLIC" if keyword == "CLASS II DEVICE" else "CLASSIIDEVICEPUBLIC"
            assert "".join(saved[1].get_text().split()) == expected
    finally:
        processor.cleanup()


@pytest.mark.parametrize("word,font,transform", [
    *(("APPROVED", "helv", fitz.Matrix(angle)) for angle in (30, 45, -45, 60)),
    ("APPROVED", "helv", fitz.Matrix(1, 0, .2, 1, 0, 0)),
    ("Office", "heit", fitz.Matrix(-45)),
])
@pytest.mark.parametrize("duplicate", [False, True])
def test_diagonal_repeat_uses_line_direction(tmp_path, word, font, transform, duplicate):
    source = tmp_path / "diagonal.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 70), "TARGET")
        page = doc.new_page(width=420, height=440)
        start = fitz.Point(50, 230)
        for dx in ([0, .5] if duplicate else [0]):
            page.insert_text(start + (dx, 0), word, fontname=font, fontsize=20, morph=(start, transform))
        page.insert_text((40, 410), "PUBLIC")
        doc.save(source)
    processor = PDFProcessor()
    try:
        if duplicate:
            with pytest.raises(UserFacingError, match="第2页文字重叠"):
                processor.desensitize(str(source), ["TARGET"])
        else:
            result = processor.desensitize(str(source), ["TARGET"])
            with fitz.open(result["output_path"]) as saved:
                assert saved[1].get_text().splitlines() == [word, "PUBLIC"]
    finally:
        processor.cleanup()


@pytest.mark.parametrize("spacing,angle,prior", [
    (0, 0, False), (-0.25, 0, False), (-0.1, 45, False), (0, 0, True),
])
def test_repeated_italic_letters_use_pdf_advance(tmp_path, spacing, angle, prior):
    # Disjoint slanted strokes with overlapping bounds. The font advances
    # 569/2048 em. The PDF device writes width 277 and rounds TJ separately.
    with TTFont(io.BytesIO(private_font())) as font:
        font["head"].unitsPerEm = 2048
        font["hmtx"]["I"] = (569, 50)
        glyph = font["glyf"]["I"]
        glyph.coordinates[:] = [(50, 0), (300, 0), (660, 700), (410, 700)]
        buf = io.BytesIO()
        font.save(buf)
    source = tmp_path / "rounded-advance.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 70), "TARGET")
        page = doc.new_page()
        if prior:
            # Removing an earlier word shifts the glyph indices and causes
            # a second rewrite, each with its own rounded TJ adjustment.
            page.insert_text((45, 36), "OLD", fontsize=12)
            page.add_redact_annot(fitz.Rect(41, 19, 79, 44))
        font_ref = page.insert_font(fontname="F0", fontbuffer=buf.getvalue())
        start = fitz.Point(50, 230)
        word = "PII" if angle else "PIIP"
        page.insert_text(start, word, fontname="F0", fontsize=12, morph=(start, fitz.Matrix(angle)))
        if spacing:
            # Source widths round I up, while P keeps its truncated width.
            cid = int(doc.xref_get_key(font_ref, "DescendantFonts")[1][1:].split()[0])
            doc.xref_set_key(cid, "W", "[1 [292] 5 [278]]")
            ref = page.get_contents()[-1]
            doc.update_stream(ref, doc.xref_stream(ref).replace(b"BT", f"BT {spacing} Tc".encode()))
        doc.save(source)
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), ["TARGET"])
        with fitz.open(result["output_path"]) as saved:
            assert not saved[0].get_text().strip()
            assert saved[1].get_text().strip() == word
    finally:
        processor.cleanup()


@pytest.mark.parametrize("font,word,spacing", [
    ("tiro", "Office", -0.1), ("heit", "staff", -0.5),
    ("hebo", "AIIB", -1.636), ("hebi", "AIIB", -1.636),
])
def test_repeated_letters_with_character_spacing(tmp_path, font, word, spacing):
    source = tmp_path / "spacing.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 70), "TARGET")
        page = doc.new_page()
        page.insert_text((50, 230), word, fontname=font, fontsize=12)
        ref = page.get_contents()[-1]
        doc.update_stream(ref, doc.xref_stream(ref).replace(b"BT", f"BT {spacing} Tc".encode()))
        doc.save(source)
    processor = PDFProcessor()
    try:
        if word == "AIIB":  # Even with uniform spacing the two stems merge at 1.7 pt.
            with pytest.raises(UserFacingError, match="第2页文字重叠"):
                processor.desensitize(str(source), ["TARGET"])
        else:
            result = processor.desensitize(str(source), ["TARGET"])
            with fitz.open(result["output_path"]) as saved:
                assert not saved[0].get_text().strip()
                assert saved[1].get_text().strip() == word
    finally:
        processor.cleanup()


def test_repeated_text_on_close_lines_remains_searchable(tmp_path):
    source = tmp_path / "close-lines.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        for y in (110, 128):  # The font boxes overlap, but these are distinct lines.
            page.insert_text((70, y), "ABC", fontsize=16)
        page.insert_text((70, 180), "PUBLIC")
        doc.save(source)
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), ["ABCABC"])
        with fitz.open(result["output_path"]) as saved:
            assert saved[0].get_text().strip() == "PUBLIC"
        assert len(result["review"]["regions"]) == 2
    finally:
        processor.cleanup()


def test_paddle_uses_native_hits_after_existing_removal(tmp_path):
    source = tmp_path / "prior.pdf"
    with fitz.open() as doc:
        doc.new_page()
        page = doc.new_page()
        for y, word in enumerate(("OLD", "SECRET", "PUBLIC"), start=1):
            page.insert_text((50, 50 * y), word)
        page.add_redact_annot(page.search_for("OLD")[0])
        doc.save(source)

    def fetch(path, *args, **kwargs):
        with fitz.open(path) as upload:
            assert upload[1].get_text().split() == ["SECRET", "PUBLIC"]
        return [{"img_w": 595, "img_h": 842, "tokens": []}, {}]

    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch) as upload:
            result = processor.desensitize(str(source), ["SECRET"], settings("paddle"))
            upload.assert_called_once()
        with fitz.open(result["output_path"]) as saved:
            assert saved[1].get_text().split() == ["PUBLIC"]
        assert [r["origin"] for r in result["review"]["regions"]] == ["existing", "keyword"]
    finally:
        processor.cleanup()


@pytest.mark.parametrize("mode", ["baidu", "paddle"])
@pytest.mark.parametrize("graphic", ["line", "oversize", "inline"])
@pytest.mark.parametrize("overlap", [True, False])
def test_later_native_graphic_conflict_before_first_request(tmp_path, mode, graphic, overlap):
    source = tmp_path / "graphic.pdf"
    with fitz.open() as doc:
        doc.new_page()
        doc.new_page().insert_text((50, 60), "TARGET")
        page = doc.new_page(width=1191, height=1684) if graphic == "oversize" else doc.new_page(width=320, height=300)
        if graphic == "oversize":
            page.draw_circle((40, 225), 10)  # Outline candidate beyond the 300 dpi limit.
        if graphic != "inline":
            y = 96 if overlap else 125
            # An anisotropic rule remains unsupported; ordinary uniformly
            # scaled butt-ended rules now have exact physical splitting.
            page.draw_line((22.5, y), (120, y), width=0.6,
                           morph=(fitz.Point(0, 0), fitz.Matrix(2, 1)))
        else:
            x = 90 if overlap else 190
            stream = doc.get_new_xref()
            doc.update_object(stream, "<<>>")
            doc.update_stream(stream, f"q 25 0 0 25 {x} 191 cm ".encode()
                              + b"BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID\n0000FF>\nEI\nQ")
            page.set_contents(stream)
        page.insert_text((95, 100), "TARGET", fontsize=16)
        page.insert_text((80, 180), "PUBLIC", fontsize=16)
        doc.save(source)

    processor = PDFProcessor()
    try:
        empty = {"tokens": [], "scale_to_pdf": 1}
        pages = [{"img_w": 595, "img_h": 842, "tokens": []}, {},
                 {"img_w": 320, "img_h": 300, "tokens": []}]
        with patch.object(processor, "_fetch_paddle_all_pages", return_value=pages) as paddle, \
                patch.object(processor, "_get_page_ocr_data_baidu", return_value=empty) as baidu:
            if overlap:
                message = "第3页图形跨越" if graphic != "inline" else "第3页图像无法安全"
                with pytest.raises((RuntimeError, UserFacingError), match=message):
                    processor.desensitize(str(source), ["TARGET"], dict(settings(mode), export_dpi=300))
                baidu.assert_not_called()
                paddle.assert_not_called()
            else:
                result = processor.desensitize(str(source), ["TARGET"], dict(settings(mode), export_dpi=300))
                assert (paddle if mode == "paddle" else baidu).called
                if graphic == "oversize":
                    assert any(w["page"] == 3 and "尺寸过大" in str(w) for w in result["warnings"])
                with fitz.open(result["output_path"]) as saved:
                    assert saved[2].get_text().strip() == "PUBLIC"
    finally:
        processor.cleanup()


@pytest.mark.parametrize("width,point_size,spacing", [(569, 12, 0), (640, 10, -0.1)])
def test_rewrites_preserve_positions_across_reimports(tmp_path, width, point_size, spacing):
    # A fractional font width and a half-unit tie exercise the two
    # rounding paths. All positions are compared to the initial PDF.
    with TTFont(io.BytesIO(private_font())) as font:
        font["head"].unitsPerEm = 2048
        font["hmtx"]["U"] = (width, 50)
        buf = io.BytesIO()
        font.save(buf)
    source = tmp_path / "initial.pdf"
    terms = ["FIRST", "SECOND", "THIRD", "NEXT"]
    word = "PUUP" * 8

    def positions(page):
        return [(code, gid, origin) for span in page.get_texttrace()
                for code, gid, origin, _ in span["chars"] if abs(origin[1] - 230) < 1]

    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 35), "OLD")
        page.add_redact_annot(fitz.Rect(35, 18, 80, 45))
        for i, term in enumerate(terms):
            page.insert_text((50, 90 + i * 25), term)
        page.insert_font(fontname="F0", fontbuffer=buf.getvalue())
        page.insert_text((50, 230), word, fontname="F0", fontsize=point_size)
        ref = page.get_contents()[-1]
        doc.update_stream(ref, doc.xref_stream(ref).replace(b"BT", f"BT {spacing} Tc".encode()))
        original = positions(page)
        assert len(original) == len(word)
        doc.save(source)

    processor = PDFProcessor()
    try:
        # The first export rewrites this page three times. Each subsequent
        # export uses the previous saved file, including its existing masks.
        for i, term in enumerate(terms):
            source = processor.desensitize(str(source), [term])["output_path"]
            with fitz.open(source) as saved:
                page = saved[0]
                assert page.get_text().split() == terms[i + 1:] + [word]
                for old, new in zip(original, positions(page), strict=True):
                    assert old[:2] == new[:2]
                    assert new[2] == pytest.approx(old[2], abs=0.001)
                saved.update_stream(page.get_contents()[-1], b"")
                top = 10 if i == 0 else 75 + i * 25
                assert page.get_pixmap(clip=fitz.Rect(25, top, 150, 98 + i * 25), dpi=288).is_unicolor
    finally:
        processor.cleanup()


@pytest.mark.parametrize("alpha", [1, 0.6])
@pytest.mark.parametrize("target", ["TO", "KEEP"])
def test_fill_stroke_in_shared_form_is_one_character_run(tmp_path, alpha, target):
    source = tmp_path / "shared-paint.pdf"
    with fitz.open() as form, fitz.open() as doc:
        form.new_page(width=150, height=120).insert_text(
            (30, 60), "TO", fontsize=16, render_mode=2, fill_opacity=alpha, stroke_opacity=alpha,
        )
        page = doc.new_page(width=360, height=240)
        for x in (0, 180):
            page.show_pdf_page(fitz.Rect(x, 0, x + 150, 120), form, 0)
        page.insert_text((20, 100), "KEEP")
        original = page.get_pixmap(dpi=288).samples
        doc.save(source)
    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), [target])
        assert len(result["review"]["regions"]) == (2 if target == "TO" else 1)
        with fitz.open(result["output_path"]) as saved:
            page = saved[0]
            saved.update_stream(page.get_contents()[-1], b"")
            assert "".join(page.get_text().split()) == ("KEEP" if target == "TO" else "TOTO")
            for x in (0, 180):
                clip = fitz.Rect(x + 15, 30, x + 80, 75)
                assert page.get_pixmap(clip=clip, dpi=288).is_unicolor == (target == "TO")
            if target == "KEEP":
                # Above the deleted word, both paints must retain their
                # original positions and opacity, including in a nested group.
                painted = page.get_pixmap(dpi=288)
                end = painted.stride * 75 * 4
                assert painted.samples[:end] == original[:end]
            else:
                assert all(span["type"] == 0 for span in page.get_texttrace())
    finally:
        processor.cleanup()


def test_independent_fill_and_stroke_do_not_become_a_shared_paint(tmp_path):
    source = tmp_path / "two-draws.pdf"
    with fitz.open() as doc:
        doc.new_page()
        page = doc.new_page()
        page.insert_text((30, 120), "OTHER", render_mode=2)
        for mode in (0, 1):
            page.insert_text((30, 60), "TO", fontsize=16, render_mode=mode)
        doc.save(source)
    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages") as upload:
            with pytest.raises(UserFacingError, match="第2页"):
                processor.desensitize(str(source), ["TO"], settings("paddle"))
            upload.assert_not_called()
    finally:
        processor.cleanup()



@pytest.mark.parametrize("shift", [-0.12, 0.12])
def test_replay_does_not_replace_changed_positions_with_reference(shift):
    from pdf_processor import PageText

    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((50, 60), "LIFE")
        expected = PageText.read(page)
        ref = page.get_contents()[-1]
        doc.update_stream(ref, doc.xref_stream(ref).replace(b"BT", f"BT {shift} Tc".encode()))
        data = PDFProcessor._render_visible_pdf(doc, pages=[(0, expected)], prune_empty=True)
        with fitz.open(stream=data, filetype="pdf") as saved:
            with pytest.raises(UserFacingError, match="位置"):
                expected.verify(saved[0])


@pytest.mark.parametrize("target", ["OTHER", "PAINT"])
def test_visible_annotation_fill_stroke_uses_page_text_order(tmp_path, target):
    source = tmp_path / "appearance.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=300)
        page.insert_text((30, 165), "OTHER")
        clip = fitz.Rect(20, 50, 170, 100)
        note = page.add_freetext_annot(clip, "PAINT", fontsize=16)
        ref = int(doc.xref_get_key(note.xref, "AP/N")[1].split()[0])
        doc.update_stream(ref, doc.xref_stream(ref).replace(b"BT", b"0.6 w BT 2 Tr"))
        original = page.get_pixmap(clip=clip, dpi=288)
        assert not original.is_unicolor
        doc.save(source)

    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), [target])
        with fitz.open(result["output_path"]) as saved:
            page = saved[0]
            saved.update_stream(page.get_contents()[-1], b"")
            painted = page.get_pixmap(clip=clip, dpi=288)
            if target == "PAINT":
                assert painted.is_unicolor
                assert page.get_text().strip() == "OTHER"
            else:
                assert painted.samples == original.samples
                assert page.get_text().strip() == "PAINT"
    finally:
        processor.cleanup()


@pytest.mark.parametrize("target", ["OTHER", "PAINT"])
def test_one_fill_stroke_object_can_span_multiple_lines_and_fonts(tmp_path, target):
    source = tmp_path / "multiline.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=280)
        page.insert_text((20, 240), "OTHER")
        page.insert_font(fontname="tiro")
        page.insert_text((80, 60), "PAINT", fontsize=16, render_mode=2,
                         fill_opacity=0.6, stroke_opacity=0.6)
        ref = page.get_contents()[-1]
        doc.update_stream(ref, doc.xref_stream(ref).replace(
            b"ET", b"0 -45 Td (NEXT) Tj /tiro 16 Tf 0 -45 Td (LINE) Tj ET",
        ))
        clip = fitz.Rect(0, 85 if target == "PAINT" else 0, 300, 190)
        original = page.get_pixmap(clip=clip, dpi=288).samples
        doc.save(source)

    processor = PDFProcessor()
    try:
        result = processor.desensitize(str(source), [target])
        with fitz.open(result["output_path"]) as saved:
            page = saved[0]
            saved.update_stream(page.get_contents()[-1], b"")
            kept = ["OTHER"] if target == "PAINT" else ["PAINT"]
            assert page.get_text().split() == kept + ["NEXT", "LINE"]
            assert page.get_pixmap(clip=clip, dpi=288).samples == original
            if target == "PAINT":
                assert page.get_pixmap(clip=fitz.Rect(0, 0, 300, 85), dpi=288).is_unicolor
    finally:
        processor.cleanup()


@pytest.mark.parametrize("shape,mode", [("box", 0), ("point", 1), ("point", 2), ("point", 0), ("empty", 2)])
def test_encoded_space_must_not_carry_ink(tmp_path, shape, mode):
    # Matchers treat a space as a separator even if its embedded glyph
    # contains a drawing. A zero-length stroke can paint a round dot.
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    with TTFont(io.BytesIO(private_font())) as font:
        for table in font["cmap"].tables:
            if ord("U") in table.cmap:
                table.cmap[32] = table.cmap.pop(ord("U"))
        if shape != "box":
            pen = TTGlyphPen(None)
            if shape == "point":
                pen.moveTo((255, 440))
                pen.lineTo((255, 440))
                pen.lineTo((255, 440))
                pen.closePath()
            font["glyf"]["U"] = pen.glyph()
        buf = io.BytesIO()
        font.save(buf)

    path = tmp_path / "space.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((20, 40), "TARGET")
        page = doc.new_page(width=220, height=200)
        page.insert_text((20, 35), "PUBLIC")
        page.insert_font(fontname="F9", fontbuffer=buf.getvalue())
        page.insert_text((65, 75), " ", fontname="F9", fontsize=16, render_mode=mode)
        ref = page.get_contents()[-1]
        clip = b"71 10 70 160 re W n" if shape == "box" else b"1 J"
        doc.update_stream(ref, b"q " + clip + b" " + doc.xref_stream(ref) + b" Q")
        assert page.get_text().replace("\n", "") == "PUBLIC "
        doc.new_page()
        doc.save(path)

    processor = PDFProcessor()
    try:
        with patch.object(processor, "_fetch_paddle_all_pages") as upload:
            if shape == "box" or (shape == "point" and mode):
                with pytest.raises(UserFacingError, match="第2页文字"):
                    processor.desensitize(str(path), ["TARGET"], settings("paddle"))
                upload.assert_not_called()
            else:
                result = processor.desensitize(str(path), ["TARGET"])
                with fitz.open(result["output_path"]) as out:
                    assert out[1].get_text().replace("\n", "") == "PUBLIC "
    finally:
        processor.cleanup()
