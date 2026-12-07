"""
Motor ONNX (PaddleOCR PP-OCRv6 Espanol / RapidOCR ONNX) para el microservicio perfect-flow-ocr.
Recibe la imagen rectificada del INE junto con las zonas ROI
(NOMBRE, CURP, FECHA_NACIMIENTO, VIGENCIA, MRZ_BAND) y devuelve lineas con geometria normalizada.
"""
import base64
import hmac
import io
import os
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
from fastapi import FastAPI, Header, HTTPException
from PIL import Image, ImageOps
from pydantic import BaseModel

try:
    from rapidocr import EngineType, RapidOCR as RapidOcrV3
    _USE_V3 = True
except ImportError:
    from rapidocr_onnxruntime import RapidOCR as RapidOcrLegacy
    _USE_V3 = False


def _load_env_value(key: str) -> str:
    value = os.getenv(key, "").strip()
    if value:
        return value
    env_file = Path(__file__).resolve().parent.parent / ".env"
    if env_file.is_file():
        for raw_line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == key:
                return v.strip().strip('"').strip("'")
    return ""


if _USE_V3:
    ocr_engine = RapidOcrV3(params={
        "Det.engine_type": EngineType.ONNXRUNTIME,
        "Cls.engine_type": EngineType.ONNXRUNTIME,
        "Rec.engine_type": EngineType.ONNXRUNTIME,
        "Rec.lang_type": "es",
    })
    ENGINE_LABEL = "paddleocr_onnx_es_v6"
else:
    ocr_engine = RapidOcrLegacy()
    ENGINE_LABEL = "paddleocr_onnx"

app = FastAPI(title="perfect-flow-ocr-onnx", version="1.1.0")
EXPECTED_SECRET = _load_env_value("OCR_ONNX_ENGINE_SECRET")


class RecognizeRequest(BaseModel):
    side: str
    mimeType: str
    base64: str
    rois: Dict[str, Dict[str, Any]] = {}


def _iter_ocr_items(raw_output: Any):
    if _USE_V3:
        boxes = getattr(raw_output, "boxes", None)
        txts = getattr(raw_output, "txts", None)
        scores = getattr(raw_output, "scores", None)
        if boxes is None or txts is None or scores is None:
            return []
        return list(zip(boxes, txts, scores))
    result = raw_output[0] if isinstance(raw_output, tuple) else raw_output
    return list(result) if result else []


def run_ocr_on_crop(
    pil_img: Image.Image,
    offset_x: int = 0,
    offset_y: int = 0,
    scale: float = 1.0,
    full_w: int = 0,
    full_h: int = 0,
) -> List[Dict[str, Any]]:
    arr = np.array(pil_img.convert("RGB"))
    items = _iter_ocr_items(ocr_engine(arr))
    lines: List[Dict[str, Any]] = []
    if not items:
        return lines
    w, h = pil_img.size
    ref_w = max(1, full_w or w)
    ref_h = max(1, full_h or h)
    inv_scale = 1.0 / max(0.01, scale)
    for box, text, score in items:
        clean_text = str(text).strip()
        if not clean_text:
            continue
        xs = [offset_x + float(p[0]) * inv_scale for p in box]
        ys = [offset_y + float(p[1]) * inv_scale for p in box]
        lines.append({
            "Text": clean_text,
            "Confidence": round(float(score) * 100.0, 2),
            "Geometry": {
                "BoundingBox": {
                    "Left": max(0.0, min(1.0, min(xs) / ref_w)),
                    "Top": max(0.0, min(1.0, min(ys) / ref_h)),
                    "Width": max(0.0, min(1.0, (max(xs) - min(xs)) / ref_w)),
                    "Height": max(0.0, min(1.0, (max(ys) - min(ys)) / ref_h)),
                }
            }
        })
    return lines


@app.get("/health")
def health():
    return {"ok": True, "engine": ENGINE_LABEL}


@app.post("/recognize")
def recognize(req: RecognizeRequest, x_internal_ocr_secret: str = Header(default="")):
    if EXPECTED_SECRET and not hmac.compare_digest(x_internal_ocr_secret, EXPECTED_SECRET):
        raise HTTPException(status_code=401, detail="UNAUTHORIZED")
    raw = base64.b64decode(req.base64)
    if len(raw) > 2 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="IMAGE_TOO_LARGE")
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    full_lines = run_ocr_on_crop(img, 0, 0, 1.0, img.width, img.height)
    roi_lines: Dict[str, List[Dict[str, Any]]] = {}
    for zone_name, rect in (req.rois or {}).items():
        left = max(0, int(rect.get("left", 0)))
        top = max(0, int(rect.get("top", 0)))
        width = int(rect.get("width", 0))
        height = int(rect.get("height", 0))
        if width < 32 or height < 24:
            continue
        crop = img.crop((left, top, min(img.width, left + width), min(img.height, top + height)))
        crop = ImageOps.autocontrast(crop, cutoff=1)
        scale = 2.0 if crop.width < 1000 else 1.0
        if scale > 1.0:
            crop = crop.resize((int(crop.width * scale), int(crop.height * scale)), Image.Resampling.BICUBIC)
        roi_lines[zone_name] = run_ocr_on_crop(crop, left, top, scale, img.width, img.height)
    return {"engine": ENGINE_LABEL, "lines": full_lines, "roiLines": roi_lines}
