"""R2-MATCH-004: short terms stay exact and match provenance survives into review."""
from pathlib import Path

import pymupdf as fitz
import pytest

from pdf_processor import PDFProcessor, PageText, normalize_settings


@pytest.fixture
def processor():
    value = PDFProcessor()
    yield value
    value.cleanup()


@pytest.mark.parametrize("keyword, second, fuzzy, kept", [
    ("ABC", "a b c", False, "a b c"),
    ("ABCE", "aBcD", True, "aBcD"),
    ("ABCD", "abcD", False, ""),
    ("abc", "a b c", False, ""),
    ("ABC", "a\nb\nc", False, "abc"),
    ("A B C", "abc", False, "abc"),
    ("A B C", "a   b c", False, ""),
    ("A BC", "a\nbc", False, ""),
    ("ABC", "XaBcY", False, "XY"),
    ("ABCE", "ABCD", True, ""),
])
def test_native_case_and_stream_whitespace_rules_stay_separate(
    processor, tmp_path, keyword, second, fuzzy, kept,
):
    source = tmp_path / "boundaries.pdf"
    with fitz.open() as doc:
        for text in (keyword, second):
            doc.new_page().insert_text((40, 70), text)
        doc.save(source)
    result = processor.desensitize(str(source), [keyword], {"fuzzy_match_enabled": fuzzy})
    regions = result["review"]["regions"]
    assert {r["page"] for r in regions} == ({1} if kept == second.replace("\n", "") else {1, 2})
    with fitz.open(result["output_path"]) as saved:
        assert PageText.read(saved[0]).text == ""
        assert PageText.read(saved[1]).text == kept


@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
@pytest.mark.parametrize("keyword, matched", [("甲乙丙丁", True), ("丙丁甲乙", False)])
def test_offset_baselines_follow_reading_order_for_selection(processor, tmp_path, scope, keyword, matched):
    source = tmp_path / "baselines.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((45, 60), keyword, fontname="china-s", fontsize=15)
        page = doc.new_page()
        page.insert_text((75, 60), "丙丁", fontname="china-s", fontsize=15)
        page.insert_text((45, 60.5), "甲乙", fontname="china-s", fontsize=15)
        doc.save(source)
    result = processor.desensitize(str(source), [keyword], {
        "fuzzy_match_enabled": False, "redaction_scope": scope,
    })
    regions = [r for r in result["review"]["regions"] if r["page"] == 2]
    assert len(regions) == (2 if matched else 0)
    with fitz.open(result["output_path"]) as saved:
        assert PageText.read(saved[0]).text == ""
        assert PageText.read(saved[1]).text == ("" if matched else "丙丁甲乙")


@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
def test_approximate_match_cannot_include_an_interleaved_line(processor, tmp_path, scope):
    source = tmp_path / "interleaved.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((50, 60), "ABCD", fontsize=14)
        page = doc.new_page()
        page.insert_text((50, 60), "AB      CD", fontsize=14)
        page.insert_text((76, 60), "X", fontsize=14)
        doc.new_page().insert_text((50, 60), "ABXCD", fontsize=14)
        doc.save(source)
    result = processor.desensitize(str(source), ["ABCD"], {
        "fuzzy_match_enabled": True, "redaction_scope": scope,
    })
    assert [r["page"] for r in result["review"]["regions"]] == [1, 3]
    assert not result.get("warnings")
    with fitz.open(result["output_path"]) as saved:
        assert [PageText.read(page).text for page in saved] == ["", "AB      CDX", ""]


def test_inferred_space_separates_native_words_without_becoming_a_glyph(processor, tmp_path):
    source = tmp_path / "gap.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 70), "aB")
        page.insert_text((40 + fitz.get_text_length("aB") + 3, 70), "c")
        assert page.get_text().strip() == "aB c"
        doc.save(source)
    for keyword, kept in (("ABC", "aBc"), ("AB C", ""), ("aBc", "")):
        result = processor.desensitize(str(source), [keyword])
        with fitz.open(result["output_path"]) as saved:
            assert PageText.read(saved[0]).text == kept


@pytest.mark.parametrize("layer", ["text", "ocr"])
@pytest.mark.parametrize("keyword,candidate", [
    ("张三", "张某三"), ("李明", "李小明"), ("ID", "IXD"),
    ("AB", "AXB"), ("张三丰", "张三"), ("ABC", "AB"), ("A12", "A2"),
])
def test_short_keyword_false_positive_goldens(processor, layer, keyword, candidate):
    settings = normalize_settings({"fuzzy_match_enabled": True, "fuzzy_match_threshold": 0.7})
    if layer == "text":
        with fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((40, 70), candidate, fontname="china-s", fontsize=14)
            rects = processor._find_text_rects(page, [keyword], settings)[0]
    else:
        rects = processor._find_ocr_rects_with_warnings([
            {"text": candidate, "x": 40, "y": 55, "w": 100, "h": 20,
             "line_id": "l", "block_id": "b"}],
            keyword, 400, 500, 1, settings)[0]
    assert not rects


@pytest.mark.parametrize("layer", ["text", "ocr"])
@pytest.mark.parametrize("keyword,candidate", [
    ("张三", "张三"), ("ABC", "ABC"), ("X", "X"),
    ("SECRET", "SECRE7"), ("王小明甲", "王小明乙"),
])
def test_exact_short_and_intended_long_matches_remain(processor, layer, keyword, candidate):
    settings = normalize_settings({"fuzzy_match_enabled": True})
    if layer == "text":
        with fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((40, 70), candidate, fontname="china-s", fontsize=14)
            rects = processor._find_text_rects(page, [keyword], settings)[0]
    else:
        rects = processor._find_ocr_rects_with_warnings([
            {"text": candidate, "x": 40, "y": 55, "w": 100, "h": 20,
             "line_id": "l", "block_id": "b"}],
            keyword, 400, 500, 1, settings)[0]
    assert rects


def test_approximate_ranges_do_not_expand_a_known_exact_occurrence(processor):
    assert list(processor._iter_approximate_ranges("PUBLIC SECRET PUBLIC", "SECRET", 0.7)) == []


@pytest.mark.parametrize("scope", ["normal", "line"])
def test_final_masks_preserve_match_kind_per_keyword(processor, tmp_path, scope):
    source = tmp_path / "original.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 70), "SECRET", fontsize=14)
        page.insert_text((40, 110), "SECRE7", fontsize=14)
        page.insert_text((40, 250), "PUBLIC", fontsize=14)
        doc.save(source)
    original = source.read_bytes()
    result = processor.desensitize(str(source), ["SECRET", "SECRE7"], {
        "fuzzy_match_enabled": True, "redaction_scope": scope,
    })
    regions = sorted(result["review"]["regions"], key=lambda item: item["polygon"][0][1])
    assert len(regions) == 2
    assert regions[0]["matchKinds"] == {"SECRET": "exact", "SECRE7": "approximate"}
    assert regions[1]["matchKinds"] == {"SECRET": "approximate", "SECRE7": "exact"}
    with fitz.open(result["output_path"]) as final:
        text = final[0].get_text()
        assert "SECRET" not in text and "SECRE7" not in text
        assert "PUBLIC" in text
    assert source.read_bytes() == original
    assert Path(result["output_path"]).is_file()

@pytest.mark.parametrize("scope", ["strict", "normal"])
def test_normalized_same_line_exact_does_not_get_lost_when_fuzzy_overlap_is_skipped(processor, tmp_path, scope):
    source = tmp_path / "spaced.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 70), "AB CD", fontsize=14)
        doc.save(source)
    result = processor.desensitize(str(source), ["ABCD"], {
        "fuzzy_match_enabled": True, "redaction_scope": scope,
    })
    assert result["review"]["regions"][0]["matchKinds"] == {"ABCD": "exact"}
    with fitz.open(result["output_path"]) as final:
        assert "AB" not in final[0].get_text() and "CD" not in final[0].get_text()


def test_expanded_line_records_both_methods_for_the_same_keyword(processor, tmp_path):
    source = tmp_path / "mixed-method.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 70), "SECRET SECRE7", fontsize=14)
        doc.save(source)
    result = processor.desensitize(str(source), ["SECRET"], {
        "fuzzy_match_enabled": True, "redaction_scope": "line",
    })
    assert len(result["review"]["regions"]) == 1
    assert result["review"]["regions"][0]["matchKinds"] == {"SECRET": "mixed"}


def test_ocr_metadata_uses_actual_method_with_scaled_final_boxes(processor):
    details = []
    rects, _ = processor._find_ocr_rects_with_warnings([
        {"text": "SECRET", "x": 40, "y": 55, "w": 100, "h": 20, "line_id": "l1", "block_id": "b"},
        {"text": "SECRE7", "x": 40, "y": 150, "w": 100, "h": 20, "line_id": "l2", "block_id": "b"},
    ], "SECRET", 400, 500, 0.5, normalize_settings({"fuzzy_match_enabled": True}),
        scale_y_to_pdf=0.75, match_details=details)
    assert rects and {method for _, _, method in details} == {False, True}
    assert all(any(rect.contains(candidate) for rect in rects) for _, candidate, _ in details)


@pytest.mark.parametrize("kinds", [None, [], {"OTHER": "exact"}, {"SECRET": "unknown"}])
def test_final_report_rejects_invalid_match_kind_extensions(processor, tmp_path, kinds):
    source = tmp_path / "validation.pdf"
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 70), "SECRET")
        doc.save(source)
    result = processor.desensitize(str(source), ["SECRET"], {})
    result["review"]["regions"][0]["matchKinds"] = kinds
    with pytest.raises(ValueError, match="输出文件检查未通过"):
        with fitz.open(result["output_path"]) as doc:
            processor._validate_final_output(result["output_path"], result["review"], [PageText.read(doc[0])])


def test_reordered_words_only_remove_selected_drawn_characters(processor, tmp_path):
    source = tmp_path / "rotated.pdf"
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((180, 200), "AB CD EF", rotate=90)
        assert [w[4] for w in page.get_text("words", sort=True)] == ["EF", "CD", "AB"]
        doc.save(source)
    result = processor.desensitize(str(source), ["FC"], {})
    assert len(result["review"]["regions"]) == 2
    with fitz.open(result["output_path"]) as saved:
        assert PageText.read(saved[0]).text == "AB D E"
