#!/usr/bin/env python3
"""
Pack & JPEG-optimize Before/After photos, conceptual renders, floor plans, and maps
into a single JSON base64 bundle for offline HTML interactive explainers.

Usage:
  uv run --with pillow python ~/.agents/skills/interactive-explainer/scripts/pack_images.py manifest.json output.json
  # manifest.json format:
  # {
  #   "base_json": "/optional/existing_images.json",
  #   "images": {
  #     "key": {"path": "/abs/img.jpg", "max_w": 1150, "quality": 84, "crop_bottom_pct": 0.0}
  #   }
  # }
"""
import base64, io, json, sys
from PIL import Image


def pack_jpg(path, max_w=1150, quality=84, crop_bottom_pct=0.0):
    im = Image.open(path).convert("RGB")
    if crop_bottom_pct > 0:
        w, h = im.size
        im = im.crop((0, 0, w, int(h * (1.0 - crop_bottom_pct))))
    if im.width > max_w:
        im = im.resize((max_w, int(im.height * max_w / im.width)), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=quality, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def main():
    if len(sys.argv) != 3:
        sys.exit("Usage: pack_images.py <manifest.json> <output.json>")
    spec = json.load(open(sys.argv[1]))
    out = json.load(open(spec["base_json"])) if spec.get("base_json") else {}
    for k, cfg in spec["images"].items():
        if isinstance(cfg, str):
            cfg = {"path": cfg}
        out[k] = pack_jpg(
            cfg["path"],
            max_w=cfg.get("max_w", 1150),
            quality=cfg.get("quality", 84),
            crop_bottom_pct=cfg.get("crop_bottom_pct", 0.0),
        )
        print(f"  + {k:28s}: {len(out[k]) / 1024:6.1f} KB")
    json.dump(out, open(sys.argv[2], "w"))
    total_mb = sum(len(v) for v in out.values()) / (1024 * 1024)
    print(f"Saved {len(out)} images to {sys.argv[2]} ({total_mb:.2f} MB base64)")


if __name__ == "__main__":
    main()
