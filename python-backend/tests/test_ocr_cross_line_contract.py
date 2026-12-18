"""CR-010: conservative OCR continuation in page reading order."""
from pathlib import Path
from unittest.mock import patch
from unittest.mock import Mock

import pymupdf as fitz
import pytest

from pdf_processor import PDFProcessor, normalize_settings


@pytest.fixture
def processor():
    value = PDFProcessor()
    yield value
    value.cleanup()


def tokens(source="local", inferred=False, parts=("SEC", "RET")):
    return [{"text": text, "x": 40, "y": 50 + i * 30, "w": 60, "h": 20,
             "line_id": f"line-{i}", "block_id": "" if inferred else "paragraph",
             "source": source, "coarse": source == "paddle"} for i, text in enumerate(parts)]


def find(processor, values, scope="normal", enabled=False, sx=1, sy=1):
    return processor._find_ocr_rects_with_warnings(
        values, "SECRET", 500, 500, sx,
        normalize_settings({"redaction_scope": scope, "fuzzy_match_enabled": enabled,
                            "fuzzy_match_threshold": 1}), scale_y_to_pdf=sy)


@pytest.mark.parametrize("source", ["local", "baidu", "paddle"])
@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
@pytest.mark.parametrize("inferred", [False, True])
@pytest.mark.parametrize("parts", [("SEC", "RET"), ("SE", "CR", "ET")])
@pytest.mark.parametrize("enabled", [False, True])
def test_exact_cross_line_matrix(processor, source, scope, inferred, parts, enabled):
    values = tokens(source, inferred, parts)
    rects, warnings = find(processor, values, scope, enabled)
    assert rects
    assert any("跨" in entry["message"] and entry["lines"] == list(parts) for entry in warnings)
    if scope != "paragraph":
        assert len(rects) == len(parts)
        assert all(rect.height < 30 for rect in rects)


@pytest.mark.parametrize("variant", ["block", "column", "gap", "backward", "overlap",
                                     "intervening", "repeated_line", "token_order", "invalid"])
def test_does_not_join_unsafe_or_nonadjacent_lines(processor, variant):
    values = tokens()
    if variant == "block":
        values[1]["block_id"] = "other-paragraph"
    elif variant == "column":
        values[1]["x"] = 250
    elif variant == "gap":
        values[1]["y"] = 150
    elif variant == "backward":
        values.reverse()
    elif variant == "overlap":
        values[1]["y"] = 52
    elif variant == "intervening":
        middle = {**values[0], "text": "PUBLIC", "y": 80, "line_id": "middle"}
        values[1]["y"] = 110
        values.insert(1, middle)
    elif variant == "repeated_line":
        values.append({**values[0], "text": "EXTRA", "y": 110})
    elif variant == "token_order":
        values.insert(0, {**values[0], "text": "PUBLIC", "x": 120})
    else:
        values[1]["h"] = 0
    rects, warnings = find(processor, values)
    assert not rects and not warnings


@pytest.mark.parametrize("sx,sy", [(1, 1), (0.5, 2), (2, 0.5)])
def test_returns_separate_scaled_line_rectangles(processor, sx, sy):
    rects, _ = find(processor, tokens(), sx=sx, sy=sy)
    assert len(rects) == 2
    assert tuple(rects[0]) == pytest.approx((40*sx-2, 50*sy-2, 100*sx+2, 70*sy+2))
    assert tuple(rects[1]) == pytest.approx((40*sx-2, 80*sy-2, 100*sx+2, 100*sy+2))


def test_baidu_line_only_response_can_use_geometric_continuation(processor):
    response = Mock(status_code=200)
    response.json.return_value = {"words_result": [
        {"words": "SEC", "location": {"left": 40, "top": 50, "width": 60, "height": 20}},
        {"words": "RET", "location": {"left": 40, "top": 80, "width": 60, "height": 20}},
    ]}
    with fitz.open() as doc, patch.object(processor, "_get_baidu_token", return_value="synthetic"), \
            patch("pdf_processor.requests.post", return_value=response), patch("pdf_processor.time.sleep"):
        page = doc.new_page()
        data = processor._get_page_ocr_data_baidu(page, "synthetic", "synthetic", dpi=72)
    rects, warnings = find(processor, data["tokens"])
    assert len(rects) == 2 and any("跨" in w["message"] for w in warnings)


@pytest.mark.parametrize("mode", ["local", "baidu", "paddle"])
def test_separate_pages_cannot_form_one_keyword(processor, tmp_path, mode):
    source = tmp_path / "two-pages.pdf"
    with fitz.open() as text:
        p = text.new_page(); p.insert_text((40, 70), "PUBLIC")
        png = p.get_pixmap(dpi=72).tobytes("png")
        with fitz.open() as doc:
            for _ in range(2):
                page = doc.new_page(); page.insert_image(page.rect, stream=png)
            doc.save(source)
    pages = [{"tokens": tokens(mode, parts=(part,)), "img_w": 595, "img_h": 842, "scale_to_pdf": 1}
             for part in ["SEC", "RET"]]
    with patch.object(processor, "_get_page_ocr_data_by_mode", side_effect=lambda page, *_args: pages[page.number]), \
            patch.object(processor, "_fetch_paddle_all_pages", return_value=pages):
        result = processor.desensitize(str(source), ["SECRET"], {"ocr_mode": mode,
            "paddle_api_url": "https://8.8.8.8", "paddle_token": "synthetic",
            "baidu_api_key": "synthetic", "baidu_secret_key": "synthetic"})
    assert len(result["warnings"]) == 1
    assert result["warnings"][0]["type"] == "no_match"
    assert result["warnings"][0]["keyword"] == "SECRET"
    assert result["warnings"][0]["page"] is None
    with fitz.open(source) as before, fitz.open(result["output_path"]) as after:
        for i in range(2):
            assert before[i].get_pixmap().samples == after[i].get_pixmap().samples


def make_scan(file, words=("SEC", "RET")):
    with fitz.open() as text:
        p = text.new_page(width=500, height=300)
        p.insert_text((40, 80), words[0], fontsize=14)
        p.insert_text((40, 112), words[1], fontsize=14)
        p.insert_text((220, 96), "PUBLIC", fontsize=14)
        pieces = [p.search_for(word)[0] for word in words]
        public = p.search_for("PUBLIC")[0]
        png = p.get_pixmap(dpi=72, alpha=False).tobytes("png")
        with fitz.open() as doc:
            p = doc.new_page(width=500, height=300)
            p.insert_image(p.rect, stream=png)
            doc.save(file)
    return pieces, public


@pytest.mark.parametrize("mode", ["local", "baidu", "paddle"])
@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
def test_actual_scan_redaction_preserves_public_pixels_and_original(processor, tmp_path, mode, scope):
    original = tmp_path / "original.pdf"
    pieces, public = make_scan(original)
    source_bytes = original.read_bytes()
    values = [{"text": word, "x": rect.x0, "y": rect.y0, "w": rect.width, "h": rect.height,
               "line_id": f"line-{i}", "block_id": "same", "source": mode,
               "coarse": mode == "paddle"} for i, (word, rect) in enumerate(zip(["SEC", "RET"], pieces))]
    data = {"tokens": values, "scale_to_pdf": 1, "scale_y_to_pdf": 1, "img_w": 500, "img_h": 300}
    with patch.object(processor, "_get_page_ocr_data_by_mode", return_value=data), \
            patch.object(processor, "_fetch_paddle_all_pages", return_value=[data]):
        result = processor.desensitize(str(original), ["SECRET"], {
            "ocr_mode": mode, "redaction_scope": scope, "paddle_api_url": "https://8.8.8.8",
            "paddle_token": "synthetic", "baidu_api_key": "synthetic", "baidu_secret_key": "synthetic"})
    with fitz.open(result["output_path"]) as after, fitz.open(original) as before:
        assert after[0].get_pixmap(dpi=72, alpha=False, clip=public).samples == before[0].get_pixmap(dpi=72, alpha=False, clip=public).samples
        for rect in pieces:
            pixels = after[0].get_pixmap(dpi=72, alpha=False, clip=rect).samples
            assert set(pixels) == {0}
        if scope != "paragraph":
            gap = fitz.Rect(40, pieces[0].y1 + 4, 70, pieces[1].y0 - 4)
            assert after[0].get_pixmap(dpi=72, alpha=False, clip=gap).samples == before[0].get_pixmap(dpi=72, alpha=False, clip=gap).samples
        assert any(w["page"] == 1 and "跨" in w["message"] for w in result["warnings"])
    assert original.read_bytes() == source_bytes
    assert Path(result["output_path"]).exists()


def test_local_paragraph_expansion_keeps_columns_and_following_block_separate(processor):
    import numpy as np

    values = [{"text": word, "line_id": str(index), "x": x, "y": y, "w": 120, "h": 20}
              for index, (word, x, y) in enumerate([
                  ("first", 20, 10), ("other", 240, 10),
                  ("SECRET", 20, 40), ("column", 240, 40),
                  ("last", 20, 70), ("public", 20, 110)])]
    values[-1]["h"] = 36  # A larger heading after a full line of whitespace.
    for scope, expected in [("line", (18, 38, 142, 62)), ("paragraph", (18, 8, 142, 92))]:
        rects, _ = processor._find_ocr_rects_with_warnings(
            values, "SECRET", 180, 400, 1, normalize_settings({"redaction_scope": scope}),
            gray=np.full((180, 400), 255, dtype=np.uint8))
        assert rects == [fitz.Rect(expected)]


@pytest.mark.parametrize("x, ink_start", [(20, 15), (55, 53)])
def test_narrow_horizontal_end_follows_line_direction(processor, x, ink_start):
    import numpy as np

    gray = np.full((50, 80), 255, dtype=np.uint8)
    gray[10:40, ink_start:ink_start + 12] = 0
    gray[10:40, 32:48] = 0
    tokens = sorted([("1", x, 10, 5, 30), ("A", 32, 10, 16, 30)], key=lambda t: t[1])
    rects, _ = processor._find_ocr_rects_with_warnings(
        tokens, "1", 50, 80, 1, normalize_settings({}), gray=gray)
    rect, = rects
    assert rect.contains(fitz.Rect(ink_start, 10, ink_start + 12, 40))
    assert not rect.intersects(fitz.Rect(32, 10, 48, 40))


def test_real_local_scan_line_ends_and_paragraph_boundaries(processor, tmp_path):
    import zipfile
    from io import BytesIO
    import numpy as np
    from PIL import Image

    with fitz.open() as source:
        page = source.new_page(width=640, height=560)
        for x, y, text in [
            (45, 40, "项目资料整理及核对"), (15, 70, "项目负责人负责材料交接"),
            (15, 100, "按期交付"), (15, 165, "公开信息请保留"), (350, 70, "其他资料公开查阅"),
            (30, 235, "第一条公开记录"), (30, 265, "第二条保密记录"),
            (30, 295, "同一单元格内容"), (30, 325, "第三条公开记录"), (360, 265, "右侧公开记录"),
        ]:
            page.insert_text((x, y), text, fontname="china-s", fontsize=18)
        for y in (211, 241, 301, 331):
            page.draw_line((15, y), (600, y))
        for x in (15, 320, 600):
            page.draw_line((x, 211), (x, 331))
        page.insert_text((30, 410), "1 PUBLIC", fontsize=30)
        page.insert_text((30, 480), "PUBLIC 1", fontsize=30)
        page.insert_text((420, 520), "1 PUBLIC", fontsize=30, rotate=90)
        for i, char in enumerate("文件资料清单"):
            page.insert_text((550, 365 + 30 * i), char, fontname="china-s", fontsize=26)
        png = page.get_pixmap(dpi=150).tobytes()
        src = tmp_path / "columns.pdf"
        with fitz.open() as doc:
            doc.new_page(width=640, height=560).insert_image(page.rect, stream=png, keep_proportion=False)
            doc.save(src)

    def pixels(path):
        with fitz.open(path) as doc:
            stored = doc.extract_image(doc[0].get_images()[0][0])["image"]
            pix = doc[0].get_pixmap(dpi=150, colorspace=fitz.csGRAY)
            display = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        with zipfile.ZipFile(processor.export(str(path), "png_zip", dpi=150)["zip_path"]) as archive:
            exported = archive.read(archive.namelist()[0])
        return np.asarray(Image.open(BytesIO(stored)).convert("L")), display, np.asarray(Image.open(BytesIO(exported)).convert("L"))

    before = pixels(src)
    for word, scope, targets, public in [
        ("1", "strict", [(25, 380, 52, 415), (141, 450, 165, 485), (390, 498, 430, 525)],
         [(56, 380, 165, 415), (27, 450, 141, 485), (390, 385, 430, 495)]),
        ("清单", "strict", [(545, 460, 580, 525)], [(540, 340, 585, 458)]),
        ("保密", "paragraph", [(22, 244, 164, 300)],
         [(22, 214, 164, 240), (22, 305, 164, 330), (350, 245, 500, 297), (20, 300, 160, 304)]),
        ("负责人", "paragraph", [(12, 20, 225, 108)], [(12, 140, 222, 175), (345, 50, 510, 80)]),
    ]:
        result = processor.desensitize(str(src), [word], {"redaction_scope": scope, "export_dpi": 150})
        after = pixels(result["output_path"])
        for rect in targets + public:
            x, y, r, b = [round(n * 150 / 72) for n in rect]
            area = np.s_[y:b, x:r]
            ink = before[0][area] < 100
            assert ink.any()
            if rect in targets:
                assert (after[0][area][ink] == 255).all(), word
                assert all((image[area][ink] <= 30).all() for image in after[1:]), word
            else:
                assert all(np.array_equal(a[area], b[area]) for a, b in zip(before, after)), (word, rect)


@pytest.mark.parametrize("scope", ["strict", "normal", "loose", "line", "paragraph"])
def test_baidu_substring_covers_and_reports_the_line_only(processor, scope):
    response = Mock(status_code=200)
    response.json.return_value = {"words_result": [
        {"words": "PUBLIC SECRET", "location": {"left": 40, "top": 50, "width": 160, "height": 20}},
        {"words": "KEEP", "location": {"left": 40, "top": 90, "width": 60, "height": 20}},
    ]}
    with fitz.open() as doc, patch.object(processor, "_get_baidu_token", return_value="synthetic"), \
            patch("pdf_processor.requests.post", return_value=response), patch("pdf_processor.wait_for"):
        data = processor._get_page_ocr_data_baidu(doc.new_page(), "synthetic", "synthetic", dpi=72)
    rects, warnings = find(processor, data["tokens"], scope)
    rect, = rects
    assert rect.contains(fitz.Rect(40, 50, 200, 70)) and rect.y1 < 90
    warning, = warnings
    assert warning["type"] == "coarse_location"
    assert warning["affectedRegions"] == [{"kind": "line", "text": "PUBLIC SECRET", "id": "line-0"}]


@pytest.mark.parametrize("mode,scope", [("baidu", "line"), ("paddle", "paragraph")])
@pytest.mark.parametrize("keyword", ["SEC", "SECRET", "SECREX", "RETROW"])
def test_provider_geometry_in_final_pdf(processor, tmp_path, mode, scope, keyword):
    """Use the actual cloud response adapters, with synthetic replies and no network."""
    import json

    source = tmp_path / "provider.pdf"
    pieces, public = make_scan(source, ("SEC RET", "ROW"))
    settings = {"ocr_mode": mode, "redaction_scope": scope, "export_dpi": 150,
                "fuzzy_match_enabled": keyword == "SECREX", "fuzzy_match_threshold": 0.8,
                "baidu_api_key": "fixture", "baidu_secret_key": "fixture",
                "paddle_api_url": "https://8.8.8.8", "paddle_token": "fixture"}
    # The second line is intentionally outside the first line's box.
    if mode == "baidu":
        reply = Mock(status_code=200)
        reply.json.return_value = {"words_result": [
            {"words": "SEC RET", "location": {"left": 80, "top": 130, "width": 140, "height": 50}},
            {"words": "ROW", "location": {"left": 80, "top": 200, "width": 140, "height": 50}},
        ]}
        with patch.object(processor, "_get_baidu_token", return_value="fixture"), \
                patch("pdf_processor.requests.post", return_value=reply), patch("pdf_processor.wait_for"):
            result = processor.desensitize(str(source), [keyword], settings)
    else:
        submit, poll, reply = Mock(status_code=200), Mock(), Mock()
        submit.json.return_value = {"data": {"jobId": "fixture"}}
        poll.json.return_value = {"data": {"state": "done", "resultUrl": {"jsonUrl": "https://8.8.8.8/job"}}}
        reply.text = json.dumps({"result": {"layoutParsingResults": [{"prunedResult": {
            "width": 500, "height": 300, "parsing_res_list": [
                {"block_content": "SEC RET\nROW", "block_bbox": [38, 62, 110, 117]}]}}]}})
        with patch("pdf_processor.paddle_request", side_effect=[submit, poll, reply]), patch("pdf_processor.wait_for"):
            result = processor.desensitize(str(source), [keyword], settings)
    with fitz.open(source) as before, fitz.open(result["output_path"]) as after:
        for region, covered in [(pieces[0], True), (pieces[1], mode == "paddle" or keyword == "RETROW"), (public, False)]:
            pixels = after[0].get_pixmap(clip=region).samples
            if covered:
                assert set(pixels) == {0}
            else:
                assert pixels == before[0].get_pixmap(clip=region).samples
