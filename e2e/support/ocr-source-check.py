"""Positive OCR controls outside the product, before asserting target absence."""
import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path
import sys

import pymupdf as fitz

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python-backend"))
sys.path.insert(0, str(ROOT / "e2e/fixtures"))
from local_ocr import read_ocr_data
from ocr_fixtures import inspect_ocr


def check(directory: Path):
    contracts = inspect_ocr(directory)
    records = []
    for name, contract in contracts.items():
        with fitz.open(directory / name) as document:
            for target in contract["rasterTargets"]:
                page = document[target["page"] - 1]
                pix = page.get_pixmap(dpi=150, alpha=False)
                result = read_ocr_data(pix.tobytes("png"))
                normalized = "".join(token["text"] for token in result["tokens"])
                if target["word"] not in normalized or "PUBLICCONTROL" not in normalized:
                    raise ValueError("Actual source OCR did not recognize the known target and public control: " + name)
                records.append({"file": name, "page": target["page"], "targetRecognized": True,
                                "publicRecognized": True, "renderedPageSha256": hashlib.sha256(pix.samples).hexdigest()})
    return {"verified": True, "version": version("rapidocr"), "sourceControls": records}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixtures", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(check(args.fixtures), ensure_ascii=True))
