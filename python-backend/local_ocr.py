"""Offline inference using the models shipped with the pinned RapidOCR wheel."""
from functools import cache
from pathlib import Path
import os
from typing import Any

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
        line, quad = result.word_results[row], result.boxes[row]
        if any(score < engine.text_score for _, score, _ in line):
            uncertain.append(text)
        width, height = np.ptp(quad, axis=0)
        words = (str(i) for i, word in enumerate(text.split()) for _ in word)
        for char, _, box in line:
            x, y = zip(*box)
            tokens.append(dict(text=char, x=min(x), y=min(y), w=max(x)-min(x), h=max(y)-min(y),
                               line_id=str(row), word_id=next(words), vertical=bool(height > width)))
    return {"tokens": tokens, "raster": gray, "low_confidence_lines": uncertain}


def refine_edges(rect: Any, padded: Any, gray: Any, vertical: bool, scale: float) -> None:
    """Fit the two ends of the matched span to gaps, ignoring continuous underlines."""
    import numpy as np

    image = gray.T if vertical else gray
    left, top, right, bottom = (round(value) for value in rect)
    if vertical:
        left, top, right, bottom = top, left, bottom, right
    radius = (bottom - top) // 2
    for end, pos in enumerate((left, right)):
        start = max(0, pos - radius)
        ink = image[top:bottom, start:pos+radius] < 170
        ink = ink[ink.mean(axis=1) < 0.8]
        clear = ~ink.any(axis=0)
        gaps = np.flatnonzero(clear)
        if gaps.size:
            nearest = gaps[np.argmin(abs(gaps + start - pos))]
            # Place the edge inside the gap to preserve nearby ink after resampling.
            before = np.flatnonzero(~clear[:nearest])
            after = np.flatnonzero(~clear[nearest:])
            first = before[-1] + 1 if before.size else 0
            last = nearest + after[0] if after.size else len(clear)
            padded[int(vertical) + 2 * end] = float(start + (first + last) / 2) * scale
