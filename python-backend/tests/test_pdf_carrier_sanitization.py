"""CR-005: a static visible-page result must not carry private PDF objects."""

import shutil
import io
from pathlib import Path
from unittest.mock import patch

import pymupdf as fitz
import pytest
from PIL import Image, ImageChops, ImageDraw, ImageStat
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.cffLib import CFFFontSet
from fontTools.ttLib import TTFont

from diagnostics import UserFacingError
from pdf_processor import PDFProcessor
from .test_redaction_mixed_pages import settings
from .test_redaction_rotation import display_rect, new_page, visible_pixels

PRIVATE = "CR005_PRIVATE_CARRIER"


@pytest.fixture(autouse=True)
def ignore_outline_recognition_accuracy(monkeypatch):
    # These cases exercise PDF carriers, not OCR accuracy. The real outline
    # workflow runs separately with the bundled engine in Electron E2E.
    monkeypatch.setattr("pdf_processor.read_ocr_data", lambda *_args, **_kwargs: {"tokens": []})


@pytest.fixture
def processor():
    processor = PDFProcessor()
    yield processor
    processor.cleanup()


def object_bytes(document):
    parts = []
    for xref in range(1, document.xref_length()):
        parts.append(document.xref_object(xref).encode())
        if document.xref_is_stream(xref):
            parts.append(document.xref_stream(xref))
            parts.append(document.xref_stream_raw(xref))
    return b"\n".join(parts)


def appearance_reference(page, rotation=0, user_unit=1):
    pix = page.get_pixmap(dpi=72, alpha=False)
    # Independent fixture locations, expanded for the stock icons' NoRotate /
    # NoZoom flags. The old engine's Annot.rect varies with page rotation.
    icons = [display_rect(fitz.Rect(390, y - 30, 470, y + 50)
                          * fitz.Matrix(user_unit, user_unit), rotation, user_unit)
             for y in (60, 180)]
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples), icons


def assert_same_appearance(page, reference):
    expected, icons = reference
    pix = page.get_pixmap(dpi=72, alpha=False)
    actual = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    difference = ImageChops.difference(expected, actual)
    # Rewriting the stock note/file icons changes their antialiasing slightly
    # on this pinned engine. Every non-icon pixel must remain byte-identical.
    stats = ImageStat.Stat(difference)
    assert max(stats.mean) < 0.01
    assert max(high for _low, high in stats.extrema) <= 32
    outside_icons = difference.copy()
    draw = ImageDraw.Draw(outside_icons)
    for rect in icons:
        draw.rectangle((rect.x0 - 2, rect.y0 - 2, rect.x1 + 2, rect.y1 + 2), fill=(0, 0, 0))
    assert outside_icons.getbbox() is None


def carrier_source(path, rotation=0, cropped=False, user_unit=1,
                   appearance="PUBLIC_FORM", canonical=PRIVATE, hidden_flags=2, redact=False):
    with fitz.open() as document:
        page = new_page(document, cropped)
        page.insert_text((30, 35), "PUBLIC NATIVE", fontsize=14)
        public_rect = page.search_for("PUBLIC NATIVE")[0] * fitz.Matrix(user_unit, user_unit)
        document.set_metadata({"title": PRIVATE, "author": PRIVATE})
        info = int(document.xref_get_key(-1, "Info")[1].split()[0])
        document.xref_set_key(info, "Private", fitz.get_pdf_str(PRIVATE))
        xml = f'<x:xmpmeta xmlns:x="adobe:ns:meta/">{PRIVATE}</x:xmpmeta>'
        document.set_xml_metadata(xml)
        document.set_toc([[1, PRIVATE, 1]])
        file_xref = document.embfile_add(PRIVATE + ".txt", PRIVATE.encode(), filename=PRIVATE)
        # Alternate associated-file references survive merely deleting Names.
        spec = document.get_new_xref()
        document.update_object(spec, f"<< /Type /Filespec /F ({PRIVATE}) /UF ({PRIVATE}) /EF << /F {file_xref} 0 R >> >>")
        for xref in [document.pdf_catalog(), page.xref]:
            document.xref_set_key(xref, "AF", f"[{spec} 0 R]")
            document.xref_set_key(xref, "AA", f"<< /O << /S /JavaScript /JS ({PRIVATE}) >> >>")
            document.xref_set_key(xref, "Private", fitz.get_pdf_str(PRIVATE))
        document.xref_set_key(document.pdf_catalog(), "OpenAction", f"<< /S /JavaScript /JS ({PRIVATE}) >>")
        font = page.get_fonts()[0][0]
        metadata = document.get_new_xref()
        document.update_object(metadata, "<< /Type /Metadata /Subtype /XML >>")
        document.update_stream(metadata, xml.encode())
        document.xref_set_key(font, "Metadata", f"{metadata} 0 R")
        document.xref_set_key(font, "Private", fitz.get_pdf_str(PRIVATE))
        widget = fitz.Widget()
        widget.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        widget.field_name = PRIVATE
        widget.field_value = appearance
        widget.rect = fitz.Rect(60, 100, 300, 145)
        widget.text_fontsize = 16
        page.add_widget(widget)
        widget_xref = next(page.widgets()).xref
        document.xref_set_key(widget_xref, "V", fitz.get_pdf_str(canonical))
        document.xref_set_key(widget_xref, "DV", fitz.get_pdf_str(PRIVATE))
        document.xref_set_key(widget_xref, "TU", fitz.get_pdf_str(PRIVATE))
        note = page.add_text_annot((420, 60), PRIVATE)
        note.set_info(title=PRIVATE, subject=PRIVATE)
        hidden = page.add_freetext_annot(fitz.Rect(60, 230, 300, 265), PRIVATE)
        hidden.set_flags(hidden_flags)
        page.add_freetext_annot(fitz.Rect(60, 180, 300, 215), "PUBLIC NOTE")
        page.add_file_annot((420, 180), PRIVATE.encode(), PRIVATE + ".txt")
        page.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(400, 280, 530, 310),
                          "uri": "https://example.invalid/" + PRIVATE})
        if redact:
            page.add_redact_annot(fitz.Rect(55, 95, 305, 150))
        document.xref_set_key(page.xref, "UserUnit", str(user_unit))
        page = document.reload_page(page)
        page.set_rotation(rotation)
        document.save(path, garbage=4, deflate=True)
    return public_rect


def outputs(processor, source, tmp_path, keywords=("ABSENT",), settings=None):
    result = processor.desensitize(str(source), keywords, settings)
    exported = tmp_path / "exported.pdf"
    shutil.copyfile(result["output_path"], exported)
    return result, [Path(result["output_path"]), exported]


def assert_no_carriers(path):
    with fitz.open(path) as document:
        assert not any(document.metadata.get(key) for key in
                       ["title", "author", "subject", "keywords", "creator", "producer"])
        assert not document.get_xml_metadata()
        assert not document.get_toc()
        assert document.embfile_count() == 0
        assert not document.is_form_pdf
        assert document.xref_get_key(document.pdf_catalog(), "Names")[0] == "null"
        assert document.xref_get_key(document.pdf_catalog(), "OpenAction")[0] == "null"
        for page in document:
            assert not list(page.widgets() or [])
            assert not list(page.annots() or [])
            assert not page.get_links()
            assert PRIVATE not in page.get_text()
        content = object_bytes(document)
        assert PRIVATE.encode() not in content
        assert PRIVATE.encode("utf-16-be") not in content
        assert PRIVATE.encode().hex().encode() not in content.lower()


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("cropped", [False, True])
@pytest.mark.parametrize("user_unit", [0.5, 1, 2])
def test_cleans_all_carriers_without_a_keyword_hit_and_keeps_public_geometry(
    processor, tmp_path, rotation, cropped, user_unit
):
    source = tmp_path / "carriers.pdf"
    public = carrier_source(source, rotation, cropped, user_unit)
    original = source.read_bytes()
    with fitz.open(source) as document:
        expected = appearance_reference(document[0], rotation, user_unit)
        crop, media, bounds = document[0].cropbox, document[0].mediabox, document[0].rect
        public_pixels = visible_pixels(document[0], display_rect(public, rotation, user_unit))
    result, paths = outputs(processor, source, tmp_path)
    assert result["sanitization"]["policy"] == "visible-page-content"
    assert result["sanitization"]["form_fields"] == 1
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            page = document[0]
            assert page.rotation == rotation and page.cropbox == crop and page.mediabox == media and page.rect == bounds
            assert "PUBLIC_FORM" in page.get_text() and "PUBLIC NOTE" in page.get_text()
            assert_same_appearance(page, expected)
            assert visible_pixels(page, display_rect(public, rotation, user_unit)) == public_pixels
    assert source.read_bytes() == original


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("user_unit", [0.5, 1, 2])
def test_redacts_visible_form_appearance_even_when_its_canonical_value_is_public(
    processor, tmp_path, rotation, user_unit
):
    source = tmp_path / "appearance.pdf"
    carrier_source(source, rotation, True, user_unit, appearance="TARGET", canonical="PUBLIC_VALUE")
    _, paths = outputs(processor, source, tmp_path, ["TARGET"], {"redaction_scope": "strict"})
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert "TARGET" not in document[0].get_text()
            assert "PUBLIC NATIVE" in document[0].get_text()
            assert b"(TARGET)" not in object_bytes(document)


@pytest.mark.parametrize("flags", [1, 2, 32, 3, 34])
def test_invisible_annotations_are_not_promoted_into_visible_content(processor, tmp_path, flags):
    source = tmp_path / "hidden.pdf"
    carrier_source(source, hidden_flags=flags)
    with fitz.open(source) as document:
        expected = appearance_reference(document[0])
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert_same_appearance(document[0], expected)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("user_unit", [0.5, 1, 2])
def test_existing_redaction_is_applied_after_visible_content_normalization(processor, tmp_path, rotation, user_unit):
    source = tmp_path / "annotated.pdf"
    carrier_source(source, rotation, True, user_unit, appearance="TARGET", canonical="PUBLIC_VALUE", redact=True)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert "TARGET" not in document[0].get_text()
            area = fitz.Rect(60, 100, 300, 145) * fitz.Matrix(user_unit, user_unit)
            assert set(visible_pixels(document[0], display_rect(area, rotation, user_unit))) == {0}


def test_keeps_hidden_layers_hidden_and_drops_their_payload(processor, tmp_path):
    source = tmp_path / "layers.pdf"
    with fitz.open() as document:
        page = document.new_page()
        page.insert_text((40, 40), "PUBLIC")
        off = document.add_ocg(PRIVATE, on=False)
        page.insert_text((40, 90), PRIVATE, oc=off)
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert not document.get_ocgs()
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


def test_sparse_xref_keeps_visible_pages_and_checks_objects_after_gap(processor, tmp_path):
    source = tmp_path / "sparse.pdf"
    with fitz.open() as document:
        document.new_page().insert_text((40, 40), "PUBLIC")
        data = document.tobytes()
        gap = document.xref_length()
    body, table = data.split(b"\nxref\n")
    entries, trailer = table.split(b"\ntrailer")
    for kind in ("Example", "Sig"):
        # Add one object after a missing number, with its own xref subsection.
        obj = f"{gap + 1} 0 obj\n<< /Type /{kind} >>\nendobj\n".encode()
        extra = f"{gap + 1} 1\n{len(body) + 1:010} 00000 n \n".encode()
        tail = trailer.split(b"startxref")[0].replace(f"/Size {gap}".encode(), f"/Size {gap + 2}".encode())
        source.write_bytes(body + b"\n" + obj + b"xref\n" + entries + extra + b"\ntrailer" + tail
                           + f"startxref\n{len(body) + 1 + len(obj)}\n%%EOF\n".encode())
        if kind == "Sig":
            with pytest.raises(RuntimeError, match="签名"):
                processor.desensitize(str(source), ["ABSENT"])
        else:
            result = processor.desensitize(str(source), ["ABSENT"])
            with fitz.open(result["output_path"]) as output:
                assert "PUBLIC" in output[0].get_text()


@pytest.mark.parametrize("kind", ["signature", "direct-signature", "xfa"])
def test_unsupported_signed_or_dynamic_forms_fail_without_output_or_source_change(processor, tmp_path, kind):
    source = tmp_path / "unsupported.pdf"
    with fitz.open() as document:
        page = document.new_page(); page.insert_text((40, 40), "PUBLIC")
        if kind == "xfa":
            document.xref_set_key(document.pdf_catalog(), "AcroForm", "<< /XFA (dynamic XML) >>")
        else:
            widget = fitz.Widget(); widget.field_type = fitz.PDF_WIDGET_TYPE_TEXT
            widget.field_name = "signature"; widget.rect = fitz.Rect(40, 80, 200, 120)
            page.add_widget(widget)
            document.xref_set_key(next(page.widgets()).xref, "FT", "/Sig")
            sig = "<< /Type /Sig /ByteRange [0 1 2 3] /Contents <01> >>"
            if kind == "signature":
                xref = document.get_new_xref(); document.update_object(xref, sig); sig = f"{xref} 0 R"
            document.xref_set_key(next(page.widgets()).xref, "V", sig)
        document.save(source)
    original = source.read_bytes()
    with pytest.raises(RuntimeError, match="签名|XFA"):
        processor.desensitize(str(source), ["ABSENT"])
    assert source.read_bytes() == original


def test_normalization_failure_is_not_a_successful_result(processor, tmp_path):
    source = tmp_path / "source.pdf"; carrier_source(source)
    with patch.object(processor, "_render_visible_pdf", create=True, side_effect=RuntimeError("normalization failed")):
        with pytest.raises(RuntimeError, match="normalization failed"):
            processor.desensitize(str(source), ["ABSENT"])


def test_paddle_receives_the_same_clean_page_copy_that_is_matched(processor, tmp_path):
    source = tmp_path / "source.pdf"; carrier_source(source)
    with fitz.open(source) as original:
        image = original[0].get_pixmap(dpi=72, alpha=False).tobytes("png")
    with fitz.open(source) as document:
        document[0].insert_image(fitz.Rect(350, 250, 500, 350), stream=image)
        document.save(tmp_path / "mixed.pdf")
    source = tmp_path / "mixed.pdf"

    def fetch(path, *args, **kwargs):
        assert path != str(source)
        assert_no_carriers(path)
        with fitz.open(path) as document:
            page = document[0]
            return [{"tokens": [], "img_w": page.rect.width, "img_h": page.rect.height}]

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch):
        _, paths = outputs(processor, source, tmp_path, ["ABSENT"], {
            "ocr_mode": "paddle", "paddle_api_url": "https://8.8.8.8", "paddle_token": "synthetic",
        })
    for path in paths:
        assert_no_carriers(path)


def test_drops_jpeg_exif_without_changing_decoded_public_pixels(processor, tmp_path):
    image = Image.new("RGB", (64, 48))
    image.putdata([(x * 3, y * 4, (x + y) * 2) for y in range(48) for x in range(64)])
    exif = Image.Exif(); exif[270] = PRIVATE; exif[315] = PRIVATE
    encoded = io.BytesIO(); image.save(encoded, format="JPEG", exif=exif)
    source = tmp_path / "jpeg.pdf"
    with fitz.open() as document:
        page = document.new_page(width=400, height=300)
        page.insert_text((30, 35), "PUBLIC")
        page.insert_image(fitz.Rect(30, 70, 286, 262), stream=encoded.getvalue())
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        assert PRIVATE.encode() in object_bytes(document)
        document.save(source)
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [], "scale_to_pdf": 1}):
        _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


@pytest.mark.parametrize("carrier", ["actualtext", "visible-layer-name"])
def test_drops_marked_content_metadata_and_visible_layer_labels(processor, tmp_path, carrier):
    source = tmp_path / "marked.pdf"
    with fitz.open() as document:
        page = document.new_page()
        layer = document.add_ocg(PRIVATE, on=True) if carrier == "visible-layer-name" else 0
        page.insert_text((50, 50), "PUBLIC", oc=layer)
        if carrier == "actualtext":
            xref = page.get_contents()[0]
            document.update_stream(xref, f"/Span << /ActualText ({PRIVATE}) /Alt ({PRIVATE}) >> BDC\n".encode()
                                   + document.xref_stream(xref) + b"\nEMC")
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        assert PRIVATE.encode() in object_bytes(document)
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert "PUBLIC" in document[0].get_text()
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


def test_chinese_text_remains_searchable_and_public_pixels_are_preserved(processor, tmp_path):
    source = tmp_path / "chinese.pdf"
    with fitz.open() as document:
        page = new_page(document, True)
        page.insert_text((60, 80), "机密", fontname="china-s", fontsize=20)
        page.insert_text((60, 180), "公开内容", fontname="china-s", fontsize=20)
        public = page.search_for("公开内容")[0] * fitz.Matrix(2, 2)
        document.set_metadata({"author": PRIVATE})
        document.xref_set_key(page.xref, "UserUnit", "2")
        page = document.reload_page(page); page.set_rotation(90)
        expected = visible_pixels(page, display_rect(public, 90, 2))
        document.save(source)
    _, paths = outputs(processor, source, tmp_path, ["机密"])
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert "机密" not in document[0].get_text()
            assert "公开内容" in document[0].get_text()
            assert visible_pixels(document[0], display_rect(public, 90, 2)) == expected


def private_font():
    builder = FontBuilder(1000, isTTF=True)
    order = [".notdef", *dict.fromkeys("PUBLIC")]
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap({ord(char): char for char in "PUBLIC"})
    glyphs = {}
    for glyph in order:
        pen = TTGlyphPen(None)
        pen.moveTo((50, 0)); pen.lineTo((500, 0)); pen.lineTo((500, 700)); pen.lineTo((50, 700)); pen.closePath()
        glyphs[glyph] = pen.glyph()
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name: (600, 50) for name in order})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    builder.setupNameTable({"familyName": "Fixture", "styleName": "Regular", "fullName": "Fixture",
                            "psName": "Fixture", "uniqueFontIdentifier": PRIVATE,
                            "copyright": PRIVATE, "description": PRIVATE})
    builder.setupPost(); builder.setupMaxp()
    buffer = io.BytesIO(); builder.save(buffer)
    return buffer.getvalue()


def unmasked_text(path):
    with fitz.open(path) as doc:
        mask = doc[0].get_contents()[-1]
        assert b"Do" not in doc.xref_stream(mask)
        doc.update_stream(mask, b"")
        with fitz.open(stream=doc.tobytes(garbage=4)) as bare:
            return "".join(bare[0].get_text().split())


@pytest.mark.parametrize("text, font, keywords, kept", [
    ("甲乙丙丁戊己庚", "china-s", ["丙丁"], "甲乙戊己庚"),
    ("XAABBCCY", "helv", ["AABB", "BBCC"], "XY"),
    ("XABABAY", "helv", ["ABA"], "XY"),
])
def test_physical_removal_preserves_neighbours(processor, tmp_path, text, font, keywords, kept):
    source = tmp_path / "letters.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((45, 55), text, fontname=font)
        doc.save(source)
    result = processor.desensitize(str(source), keywords)
    assert unmasked_text(result["output_path"]) == kept


def test_adjacent_keyword_order_does_not_change_actual_masks(processor, tmp_path):
    source = tmp_path / "adjacent.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 50), "XABCY", fontsize=18)
        doc.save(source)
    masks = []
    for words in (["AB", "C"], ["C", "AB"]):
        result = processor.desensitize(str(source), words)
        assert unmasked_text(result["output_path"]) == "XY"
        masks.append({r["keywords"][0]: r["polygon"] for r in result["review"]["regions"]})
    assert set(masks[0]) == {"AB", "C"}
    assert masks[0] == masks[1]


def test_next_line_corner_does_not_narrow_the_mask(processor, tmp_path):
    source = tmp_path / "corner.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=320, height=300)
        page.insert_text((110, 150), "TO", fontsize=20)
        page.insert_text((103, 174), "ABCDEF", fontsize=20)
        # Draw a side neighbor last, outside the prematurely narrowed mask.
        page.insert_text((96.16, 150), "X", fontsize=20)
        side = page.search_for("X")[0]
        target = page.search_for("TO")[0]
        public = page.search_for("ABCDEF")[0]
        doc.save(source)

    result = processor.desensitize(str(source), ["TO"], {"redaction_scope": "strict"})
    assert unmasked_text(result["output_path"]) == "ABCDEFX"
    with fitz.open(result["output_path"]) as doc:
        page = doc[0]
        mask, = page.get_drawings()
        rect = mask["rect"]
        assert rect.x0 == pytest.approx(side.x1, abs=0.01)
        assert rect.x0 <= target.x0 and rect.x1 >= target.x1
        assert rect.y1 == pytest.approx(public.y0, abs=0.01)
        region, = result["review"]["regions"]
        for point, (x, y) in zip(region["polygon"], (rect.tl, rect.tr, rect.br, rect.bl), strict=True):
            assert point == pytest.approx([x / page.rect.width, y / page.rect.height])


def test_mixed_page_ocr_padding_preserves_public_graphic_and_neighbors(processor, tmp_path):
    source = tmp_path / "mixed.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 50), "XABCY", fontsize=18)
        hit = page.search_for("ABC")[0]
        page.draw_rect((93.3, 104, 94.8, 118), color=None, fill=(1, 0, 0))
        image = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 32, 20), False)
        image.clear_with(81)
        page.insert_image((95, 100, 127, 120), pixmap=image)
        doc.save(source)
    tokens = [dict(text="ABC", x=box.x0, y=box.y0, w=box.width, h=box.height, line_id=str(i))
              for i, box in enumerate([hit, fitz.Rect(95, 100, 127, 120)])]
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": tokens, "scale_to_pdf": 1}):
        result = processor.desensitize(str(source), ["ABC"])
    assert unmasked_text(result["output_path"]) == "XY"
    with fitz.open(result["output_path"]) as doc:
        assert doc[0].get_pixmap(matrix=fitz.Matrix(4, 4)).pixel(376, 440) == (255, 0, 0)
        assert not doc[0].get_image_info()


def test_overlapping_native_and_ocr_rectangles_do_not_authorize_their_envelope(processor, tmp_path):
    source = tmp_path / "offset.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 50), "ABC", fontsize=18)
        page.draw_rect((41, 61, 44, 64), color=None, fill=(1, 0, 0))
        image = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 38, 24), False)
        image.clear_with(81)
        page.insert_image((50, 42, 88, 66), pixmap=image, overlay=False)
        doc.save(source)
    token = dict(text="ABC", x=50, y=42, w=38, h=24, line_id="1")
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [token], "scale_to_pdf": 1}):
        result = processor.desensitize(str(source), ["ABC"])
    assert len(result["review"]["regions"]) == 2
    with fitz.open(result["output_path"]) as doc:
        assert doc[0].get_pixmap().pixel(42, 62) == (255, 0, 0)
        assert not doc[0].get_text().strip()
        assert not doc[0].get_image_info()


@pytest.mark.parametrize("error", [TimeoutError, ValueError])
def test_native_filter_propagates_callback_error_without_logging(processor, tmp_path, capfd, error):
    source = tmp_path / "callback.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 50), "XABCY")
        doc.save(source)
    with patch.object(fitz.mupdf, "pint_value", side_effect=error(PRIVATE)):
        with pytest.raises(error, match=PRIVATE):
            processor.desensitize(str(source), ["ABC"])
    assert PRIVATE not in capfd.readouterr().err


def test_cross_line_match_keeps_graphics_in_the_gap_and_padding(processor, tmp_path):
    source = tmp_path / "gap.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((50, 55), "AB", fontsize=18)
        page.insert_text((50, 115), "CD", fontsize=18)
        for box in [(48.2, 44, 49.6, 51), (56, 72, 66, 81)]:
            page.draw_rect(box, color=None, fill=(1, 0, 0))
        doc.save(source)
    result = processor.desensitize(str(source), ["ABCD"])
    assert len(result["review"]["regions"]) == 2
    with fitz.open(result["output_path"]) as doc:
        assert not doc[0].get_text().strip()
        image = doc[0].get_pixmap(matrix=fitz.Matrix(4, 4))
        for point in [(196, 188), (240, 300)]:
            assert image.pixel(*point) == (255, 0, 0)


@pytest.mark.parametrize("kind", ["existing", "ocr"])
def test_unselected_public_text_cannot_be_lost_or_masked(processor, tmp_path, kind):
    source = tmp_path / "public.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((30, 60), "PUBLIC")
        page.insert_text((165, 60), "TARGET")
        public = page.search_for("PUBLIC")[0]
        if kind == "existing":
            page.add_redact_annot(page.search_for("TARGET")[0], fill=None)
        else:
            image = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 12, 12), False)
            image.clear_with(81)
            page.insert_image((215, 130, 230, 145), pixmap=image)
        doc.save(source)

    apply = fitz.Page.apply_redactions

    def apply_extra(page, *args, **kwargs):
        result = apply(page, *args, **kwargs)
        if kind == "existing":
            page.add_redact_annot(public, fill=None)
            apply(page)
        return result

    token = dict(text="TARGET", x=public.x0, y=public.y0, w=public.width, h=public.height, line_id="1")
    with patch.object(fitz.Page, "apply_redactions", apply_extra), patch.object(
        processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [token], "scale_to_pdf": 1}
    ):
        with pytest.raises(UserFacingError, match="第1页文字"):
            processor.desensitize(str(source), ["TARGET"])


@pytest.mark.parametrize("mode", ["local", "paddle"])
def test_embedded_font_name_metadata_is_absent_from_result_and_cloud_copy(processor, tmp_path, mode):
    source = tmp_path / "font.pdf"
    with fitz.open() as document:
        page = new_page(document, False)
        page.insert_font(fontname="fixture", fontbuffer=private_font())
        page.insert_text((40, 60), "PUBLIC", fontname="fixture", fontsize=24)
        if mode == "paddle":
            image = Image.new("RGB", (10, 10), "blue"); stream = io.BytesIO(); image.save(stream, "PNG")
            page.insert_image(fitz.Rect(50, 100, 100, 150), stream=stream.getvalue())
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        assert PRIVATE.encode("utf-16-be") in object_bytes(document)
        document.save(source)

    def fetch(path, *args, **kwargs):
        assert_no_carriers(path)
        return [{"tokens": [], "img_w": 600, "img_h": 400}]

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch):
        _, paths = outputs(processor, source, tmp_path, ["ABSENT"], {
            "ocr_mode": mode, "paddle_api_url": "https://8.8.8.8", "paddle_token": "synthetic",
        })
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert "PUBLIC" in document[0].get_text()
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


def nested_image(doc, box, tile):
    with fitz.open() as leaf, fitz.open() as inner:
        leaf.new_page(width=200, height=160).insert_image(box, pixmap=tile)
        for parent, child in ((inner, leaf), (doc, inner)):
            page = parent.new_page(width=200, height=160)
            ref = page.show_pdf_page(page.rect, child, 0)
            parent.xref_set_key(ref, "Group", "<< /S /Transparency /I true /CS /DeviceRGB >>")
        return page


def test_nested_transparency_keeps_image_in_upload_and_after_text_removal(processor, tmp_path):
    source = tmp_path / "groups.pdf"
    box = fitz.Rect(20, 80, 100, 120)
    tile = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 8, 4), False)
    tile.clear_with(64)
    tile.set_pixel(1, 2, (30, 80, 160))
    with fitz.open() as doc:
        page = nested_image(doc, box, tile)
        page.insert_text((20, 40), "TARGET")
        expected = page.get_pixmap(clip=box).samples
        doc.save(source)

    def check_image(path):
        with fitz.open(path) as saved:
            page = saved[0]
            image, = page.get_image_info(xrefs=True)
            assert fitz.Rect(image["bbox"]) == box
            assert fitz.Pixmap(saved, image["xref"]).samples == tile.samples
            assert page.get_pixmap(clip=box).samples == expected
            return page.get_text().strip()

    def fetch(path, *args, **kwargs):
        assert check_image(path) == "TARGET"
        return [{"tokens": [], "img_w": 200, "img_h": 160}]

    with patch.object(processor, "_fetch_paddle_all_pages", side_effect=fetch) as upload:
        result = processor.desensitize(str(source), ["TARGET"], settings("paddle"))
    upload.assert_called_once()
    assert not check_image(result["output_path"])


@pytest.mark.parametrize("kind", ["quad", "polyline", "segmented", "compound", "outside-hole", "split", "tiles"])
def test_opaque_rectangles_covering_nested_image_stop_before_upload_or_delivery(processor, tmp_path, kind):
    source = tmp_path / "covered.pdf"
    box = fitz.Rect(30, 50, 150, 110)
    cover = box + (-2, -2, 2, 2)
    tile = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 120, 60), False)
    tile.clear_with(81)
    with fitz.open() as doc:
        page = nested_image(doc, box, tile)
        white = dict(color=None, fill=(1, 1, 1))
        if kind == "quad":
            page.draw_quad(cover.quad, **white)
        elif kind == "polyline":
            page.draw_polyline([cover.tl, cover.tr, cover.br, cover.bl, cover.tl], **white)
        elif kind == "segmented":
            page.draw_polyline([cover.tl, (90, 48), (90, 48), cover.tr, cover.br, cover.bl, cover.tl], **white)
        elif kind in ("compound", "outside-hole"):
            path = page.new_shape()
            path.draw_rect(cover)
            path.draw_rect(fitz.Rect(151 if kind == "outside-hole" else 170, 65, 180, 85))
            path.finish(even_odd=kind == "outside-hole", **white)
            path.commit()
        elif kind == "split":
            page.draw_rect((28, 48, 92, 112), **white)
            page.draw_rect((88, 48, 152, 112), **white)
        else:
            page.draw_rect((28, 48, 152, 82), **white)
            page.draw_rect((28, 80, 90, 112), **white)
            page.draw_rect((90, 80, 152, 112), **white)
        page.insert_text((20, 30), "TARGET")
        assert set(page.get_pixmap(clip=box).samples) == {255}
        doc.save(source)

    with patch.object(processor, "_fetch_paddle_all_pages") as upload:
        with pytest.raises(UserFacingError, match="第1页图像"):
            processor.desensitize(str(source), ["TARGET"], settings("paddle"))
        upload.assert_not_called()


@pytest.mark.parametrize("kind", ["clipped", "hole", "covered", "annotation", "image"])
def test_hidden_image_pixels_stop_before_upload_or_delivery(processor, tmp_path, kind):
    source = tmp_path / "hidden.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((20, 40), "TARGET")
        page = doc.new_page(width=200, height=180)
        box = fitz.Rect(30, 50, 150, 110)
        tile = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 120, 60), False)
        tile.clear_with(81)
        page.insert_image(box, pixmap=tile)
        if kind == "covered":
            page.draw_rect(box, color=None, fill=(1, 1, 1))
        elif kind == "annotation":
            cover = page.add_rect_annot(box + (-5, -5, 5, 5))
            cover.set_colors(fill=(1, 1, 1))
            cover.update()
        elif kind == "image":
            cover_tile = fitz.Pixmap(fitz.csRGB, tile.irect, False)
            cover_tile.clear_with(245)
            page.insert_image(box, pixmap=cover_tile)
        else:
            stream = page.get_contents()[-1]
            clip = b"0 0 80 180 re W n" if kind == "clipped" else b"0 0 200 180 re 60 100 10 20 re W* n"
            doc.update_stream(stream, b"q " + clip + b" " + doc.xref_stream(stream) + b" Q")
        doc.save(source)
    with patch.object(processor, "_fetch_paddle_all_pages") as upload:
        with pytest.raises(UserFacingError, match="第2页.*图像"):
            processor.desensitize(str(source), ["TARGET"], settings("paddle"))
        upload.assert_not_called()


@pytest.mark.parametrize("kind", ["gap", "hole", "reverse-hole", "triangle"])
def test_fill_bounds_alone_do_not_hide_the_image(processor, tmp_path, kind):
    source = tmp_path / "visible-pixels.pdf"
    box = fitz.Rect(30, 50, 150, 110)
    tile = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 120, 60), False)
    tile.clear_with(81)
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=160)
        page.insert_image(box, pixmap=tile)
        white = dict(color=None, fill=(1, 1, 1))
        if kind == "gap":
            page.draw_rect((28, 48, 88, 112), **white)
            page.draw_rect((92, 48, 152, 112), **white)
        elif kind in ("hole", "reverse-hole"):
            path = page.new_shape()
            path.draw_rect(box)
            hole = fitz.Rect(65, 70, 110, 90)
            if kind == "reverse-hole":
                path.draw_polyline([hole.tl, hole.tr, hole.br, hole.bl, hole.tl])
            else:
                path.draw_rect(hole)
            path.finish(even_odd=kind == "hole", **white)
            path.commit()
        else:
            page.draw_polyline([box.tl, box.tr, box.br], **white)
        expected = page.get_pixmap(clip=box).samples
        assert set(expected) >= {81, 255}
        doc.save(source)
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [], "scale_to_pdf": 1}):
        result = processor.desensitize(str(source), ["ABSENT"])
    with fitz.open(result["output_path"]) as saved:
        assert saved[0].get_pixmap(clip=box).samples == expected


def test_public_image_allows_background_and_partial_overlap(processor, tmp_path):
    source = tmp_path / "visible.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=180)
        page.draw_rect(page.rect, color=None, fill=(1, 1, 1))
        tile = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 60, 60), False)
        tile.clear_with(81)
        ref = page.insert_image((30, 30, 90, 90), pixmap=tile)
        page.insert_image((80, 80, 140, 140), xref=ref)
        page.draw_rect(page.rect, color=None, fill=(0, 0, 1), fill_opacity=0.5)
        doc.save(source)
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [], "scale_to_pdf": 1}):
        result = processor.desensitize(str(source), ["ABSENT"])
    with fitz.open(source) as original, fitz.open(result["output_path"]) as saved:
        assert len(saved[0].get_image_info()) == 2
        assert saved[0].get_pixmap().samples == original[0].get_pixmap().samples


def test_cropbox_hidden_image_pixels_are_removed_while_public_pixels_are_unchanged(processor, tmp_path):
    source = tmp_path / "cropped-image.pdf"
    image = Image.new("RGB", (400, 100), "white")
    image.paste((13, 91, 173), (200, 0, 400, 100))
    encoded = io.BytesIO(); image.save(encoded, "PNG")
    original_pixels = image.tobytes()
    with fitz.open() as document:
        page = document.new_page(width=400, height=200)
        page.insert_image(fitz.Rect(0, 0, 400, 100), stream=encoded.getvalue())
        page.insert_text((40, 150), "PUBLIC")
        page.set_cropbox(fitz.Rect(0, 0, 200, 200))
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        document.save(source)
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value={"tokens": [], "scale_to_pdf": 1}):
        _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        with fitz.open(path) as document:
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected
            for xref in range(1, document.xref_length()):
                if document.xref_get_key(xref, "Subtype") != ("name", "/Image"):
                    continue
                pix = fitz.Pixmap(document, xref)
                assert pix.samples != original_pixels
                if pix.width == 400:
                    hidden = b"".join(pix.samples[y * pix.stride + 200 * pix.n:(y + 1) * pix.stride]
                                      for y in range(pix.height))
                    assert len(set(hidden)) == 1


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("unit", [0.5, 2])
def test_disjoint_source_redaction_quads_do_not_delete_public_text_between_them(processor, tmp_path, rotation, unit):
    source = tmp_path / "quads.pdf"
    with fitz.open() as document:
        page = new_page(document, False)
        page.insert_text((50, 60), "SECRET_A", fontsize=18)
        page.insert_text((50, 130), "PUBLIC_MIDDLE", fontsize=18)
        page.insert_text((50, 200), "SECRET_B", fontsize=18)
        first, last = page.search_for("SECRET_A")[0], page.search_for("SECRET_B")[0]
        public = page.search_for("PUBLIC_MIDDLE")[0] * fitz.Matrix(unit, unit)
        annotation = page.add_redact_annot(first | last)
        transform = ~page.transformation_matrix
        points = [point * transform for rect in (first, last) for point in (rect.tl, rect.tr, rect.bl, rect.br)]
        document.xref_set_key(annotation.xref, "QuadPoints", "[" + " ".join(str(value) for point in points for value in point) + "]")
        document.xref_set_key(page.xref, "UserUnit", str(unit))
        page = document.reload_page(page); page.set_rotation(rotation)
        expected = page.get_pixmap(dpi=72, alpha=False, annots=False,
                                  clip=display_rect(public, rotation, unit)).samples
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        with fitz.open(path) as document:
            assert "SECRET" not in document[0].get_text()
            assert "PUBLIC_MIDDLE" in document[0].get_text()
            assert visible_pixels(document[0], display_rect(public, rotation, unit)) == expected


def test_indirect_userunit_keeps_a_valid_page_usable(processor, tmp_path):
    source = tmp_path / "indirect.pdf"
    with fitz.open() as document:
        page = document.new_page(width=400, height=300); page.insert_text((40, 50), "PUBLIC")
        unit = document.get_new_xref(); document.update_object(unit, "2")
        document.xref_set_key(page.xref, "UserUnit", f"{unit} 0 R")
        page = document.reload_page(page)
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        with fitz.open(path) as document:
            assert document[0].rect == fitz.Rect(0, 0, 800, 600)
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


def test_invisible_text_layer_is_not_retained(processor, tmp_path):
    source = tmp_path / "invisible.pdf"
    with fitz.open() as document:
        page = document.new_page(); page.insert_text((40, 40), "PUBLIC")
        page.insert_text((40, 100), PRIVATE, render_mode=3)
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert document[0].get_text().strip() == "PUBLIC"
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


@pytest.mark.parametrize("fontname", ["helv", "hebo", "heit", "hebi", "cour", "cobo", "coit", "cobi", "tiro", "tibo", "tiit", "tibi"])
def test_font_styles_keep_their_public_appearance_after_metadata_cleanup(processor, tmp_path, fontname):
    source = tmp_path / "style.pdf"
    with fitz.open() as document:
        page = document.new_page(); page.insert_text((40, 50), "PUBLIC", fontname=fontname, fontsize=24)
        document.set_metadata({"author": PRIVATE})
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


def test_cff_copyright_metadata_is_removed_without_changing_glyphs(processor, tmp_path):
    font_context = TTFont(recalcBBoxes=False)
    cff = CFFFontSet(); cff.decompile(io.BytesIO(fitz.Font("helv").buffer), font_context)
    cff.topDictIndex[0].Notice = PRIVATE
    cff.topDictIndex[0].Copyright = PRIVATE
    stream = io.BytesIO(); cff.compile(stream, font_context)
    source = tmp_path / "cff.pdf"
    with fitz.open() as document:
        page = document.new_page(); page.insert_font(fontname="fixture", fontbuffer=stream.getvalue())
        page.insert_text((40, 60), "PUBLIC", fontname="fixture", fontsize=24)
        expected = page.get_pixmap(dpi=72, alpha=False).samples
        assert PRIVATE.encode() in object_bytes(document)
        document.save(source)
    _, paths = outputs(processor, source, tmp_path)
    for path in paths:
        assert_no_carriers(path)
        with fitz.open(path) as document:
            assert document[0].get_pixmap(dpi=72, alpha=False).samples == expected


@pytest.mark.parametrize("scope", ["strict", "normal"])
@pytest.mark.parametrize("x", [101.5, 103])
@pytest.mark.parametrize("corner", [False, True])
def test_mask_preserves_overhanging_public_ink(processor, tmp_path, scope, x, corner):
    source = tmp_path / "overhang.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=320, height=300)
        page.insert_text((110, 150), "LO", fontsize=20)
        if corner:
            page.insert_text((103, 174), "ABCDEF", fontsize=20)
        page.insert_text((x, 150), "f", fontname="heit", fontsize=20, color=(1, 0, 0))
        doc.save(source)

    def red_pixels(page):
        pix = page.get_pixmap(dpi=288, clip=fitz.Rect(95, 125, 120, 155))
        rgb = pix.samples
        return {i for i, (r, g) in enumerate(zip(rgb[::3], rgb[1::3])) if r > 175 and g < 75}

    result = processor.desensitize(str(source), ["LO"], {"redaction_scope": scope})
    with fitz.open(result["output_path"]) as doc:
        page = doc[0]
        painted = red_pixels(page)
        mask, = page.get_drawings()
        region, = result["review"]["regions"]
        assert region["polygon"][0][0] * page.rect.width == pytest.approx(mask["rect"].x0)
        assert mask["rect"].x0 < 112
        doc.update_stream(page.get_contents()[-1], b"")
        assert "".join(page.get_text().split()) == ("ABCDEFf" if corner else "f")
        assert painted and painted == red_pixels(page)


@pytest.mark.parametrize("scope", ["strict", "normal", "loose"])
@pytest.mark.parametrize("neighbor, position", [("A", (103, 174)), ("i", (136, 150))])
def test_mask_covers_target_ink_with_overlapping_layout_cells(processor, tmp_path, scope, neighbor, position):
    source = tmp_path / "target-ink.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=220, height=220)
        page.insert_text((110, 150), "TO", fontsize=20, color=(1, 0, 0))
        # A lower-line corner or a reduced advance can overlap the target's
        # text layout box even though the colored glyphs have separate ink.
        page.insert_text(position, neighbor, fontsize=20, color=(0, 1, 0))
        pix = page.get_pixmap(dpi=288)
        original = pix.samples
        doc.save(source)

    result = processor.desensitize(str(source), ["TO"], {"redaction_scope": scope})
    with fitz.open(result["output_path"]) as doc:
        page = doc[0]
        painted = page.get_pixmap(dpi=288).samples
        target = [i for i in range(0, len(original), 3)
                  if original[i] > 175 and original[i + 1] < 75]
        assert target
        assert all(max(painted[i:i + 3]) < 50 for i in target)

        mask, = page.get_drawings()
        region, = result["review"]["regions"]
        rect = mask["rect"]
        for point, (x, y) in zip(region["polygon"], (rect.tl, rect.tr, rect.br, rect.bl), strict=True):
            assert point == pytest.approx([x / page.rect.width, y / page.rect.height])

        doc.update_stream(page.get_contents()[-1], b"")
        assert "".join(page.get_text().split()) == neighbor
        bare = page.get_pixmap(dpi=288).samples
        public = [i for i in range(0, len(bare), 3) if bare[i] < 75 and bare[i + 1] > 175]
        assert public
        assert all(painted[i:i + 3] == bare[i:i + 3] for i in public)


def test_overlapping_ink_keeps_public_strokes_and_physical_removal(processor, tmp_path):
    source = tmp_path / "overlap-ink.pdf"
    with fitz.open() as doc:
        page = doc.new_page(width=220, height=220)
        page.insert_text((110, 150), "TO", fontsize=20)
        page.insert_text((134, 150), "i", fontsize=20, color=(0, 1, 0))
        doc.save(source)

    result = processor.desensitize(str(source), ["TO"], {"redaction_scope": "strict"})
    with fitz.open(result["output_path"]) as doc:
        page = doc[0]
        mask, = page.get_drawings()
        # The ink bounding boxes actually intersect. Do not expand over the
        # public i for the sake of a wider cosmetic cover.
        assert mask["rect"].x1 == pytest.approx(134)
        painted = page.get_pixmap(dpi=288).samples
        doc.update_stream(page.get_contents()[-1], b"")
        assert "".join(page.get_text().split()) == "i"
        bare = page.get_pixmap(dpi=288).samples
        public = [i for i in range(0, len(bare), 3) if bare[i] < 75 and bare[i + 1] > 175]
        assert public
        assert all(painted[i:i + 3] == bare[i:i + 3] for i in public)
