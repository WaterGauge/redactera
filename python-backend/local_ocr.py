"""Offline inference using the models shipped with the pinned RapidOCR wheel."""
from __future__ import annotations

from functools import cache
from pathlib import Path
import os
from typing import TYPE_CHECKING, Any, Sequence

if TYPE_CHECKING:
    import numpy as np
    import pymupdf as fitz
    from pdf_processor import OCRToken

from request_context import check_deadline
from diagnostics import UserFacingError


@cache
def _engine() -> Any:
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    import rapidocr
    from rapidocr import RapidOCR

    models = Path(rapidocr.__file__).parent / "models"
    return RapidOCR(params={
        "Det.model_path": str(models / "PP-OCRv6_det_small.onnx"),
        "Rec.model_path": str(models / "PP-OCRv6_rec_small.onnx"),
        "Cls.model_path": str(models / "ch_ppocr_mobile_v2.0_cls_mobile.onnx"),
        "Global.log_level": "error",
        "Global.return_word_box": True,
        "Global.return_single_char_box": True,
        "EngineConfig.onnxruntime.intra_op_num_threads": 4,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
    })


def read_ocr_data(png: bytes) -> dict[str, Any]:
    from io import BytesIO
    from PIL import Image
    import numpy as np

    check_deadline()
    with Image.open(BytesIO(png), formats=["PNG"]) as image:
        gray = np.asarray(image.convert("L"))
    engine = _engine()
    check_deadline()
    try:
        result = engine(gray)
    except (FileNotFoundError, FileExistsError) as error:
        raise UserFacingError("Local OCR model unavailable") from error
    check_deadline()
    tokens = []
    uncertain = []
    for row, text in enumerate(result.txts or ()):
        line = result.word_results[row]
        if any(score < engine.text_score for _, score, _ in line):
            uncertain.append(text)
        for char, _, box in line:
            x, y = zip(*box)
            tokens.append(dict(text=char, x=min(x), y=min(y), w=max(x)-min(x), h=max(y)-min(y),
                               line_id=str(row)))
    return {"gray": gray, "tokens": tokens, "low_confidence_lines": uncertain}


def fit_local_span(gray: np.ndarray, tokens: Sequence[OCRToken], indexes: tuple[int, ...],
                   box: fitz.Rect, padded: fitz.Rect, scale: float, loose: bool) -> None:
    """Share whitespace between adjacent characters. Free ends can only expand."""
    import numpy as np

    first, last = indexes[0], indexes[-1]
    for index, step in ((first, -1), (last, 1)):
        char = tokens[index]
        neighbor = index + step
        free = not 0 <= neighbor < len(tokens) or tokens[neighbor].line_id != char.line_id
        if free:
            neighbor = index - step
        # An inward neighbor gives the reverse direction at a free end.
        # For an isolated glyph there is no reading order; default to horizontal.
        vertical, end = False, step > 0
        if 0 <= neighbor < len(tokens) and tokens[neighbor].line_id == char.line_id:
            other = tokens[neighbor]
            dx = other.x + other.w / 2 - char.x - char.w / 2
            dy = other.y + other.h / 2 - char.y - char.h / 2
            vertical = abs(dy) > abs(dx)
            end = ((dy if vertical else dx) > 0) != free
        axis = int(vertical)
        side = axis + 2 * int(end)
        image = gray.T if vertical else gray
        if free:
            step = 1 if end else -1
            top, bottom = round(box[1 - axis]), round(box[3 - axis])
            pos = round(box[side])
            radius = (bottom - top) // 3
            strip = (image[top:bottom, pos:pos + radius] if step > 0
                     else image[top:bottom, max(0, pos - radius):pos][:, ::-1])
            clear = np.flatnonzero((strip >= 250).all(axis=0))
            if clear.size:
                # Preserve the scope's margin beyond the ink, including
                # fractional pixels introduced when the PDF is rendered.
                padded[side] += step * int(clear[0]) * scale
            continue
        other = tokens[neighbor]
        start, width = (char.y, char.h) if vertical else (char.x, char.w)
        adjacent, size = (other.y, other.h) if vertical else (other.x, other.w)
        position = (box[side] + (adjacent if end else adjacent + size)) / 2
        lower, upper = sorted((start + width / 2, adjacent + size / 2))
        top, bottom = round(box[1 - axis]), round(box[3 - axis])
        radius = (bottom - top) / 2
        lo, hi = max(0, round(position - radius)), round(position + radius)
        patch = image[top:bottom, lo:hi]
        if not patch.size:
            continue
        # Nearby glyphs can have very different contrast. Use the lighter side.
        third = max(1, patch.shape[1] // 3)
        foreground = max(patch[:, :third].min(), patch[:, -third:].min())
        ink = patch < 0.75 * patch.max() + 0.25 * foreground
        # Ignore continuous rules such as an underline. Limit the search to
        # the two character centers, never the whole matched span.
        blank = np.flatnonzero(~ink[ink.mean(axis=1) < 0.8].any(axis=0)) + lo
        blank = blank[(blank > lower) & (blank < upper)]
        if blank.size:
            runs = np.split(blank, np.where(np.diff(blank) > 1)[0] + 1)
            gap = min(runs, key=lambda g: np.min(abs(g - position)))
            boundary = float(gap.mean() + 0.5) * scale
            if not loose:
                padded[side] = boundary
                continue
        else:
            boundary = position * scale
        extend = max if end else min
        padded[side] = extend(padded[side], boundary)
