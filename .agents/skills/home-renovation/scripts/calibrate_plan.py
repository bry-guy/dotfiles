#!/usr/bin/env python3
"""
Calibrate pixel-to-foot scale on a real Matterport/CubiCasa floor plan image,
export pixel-gridded zoom crops for accurate 1:1 room layout design, and optionally
compute polygon areas in square feet.

Usage:
  uv run --with pillow python ~/.agents/skills/home-renovation/scripts/calibrate_plan.py \
    floorplan.jpg --known-px 525 --known-ft 57 \
    --crop laundry:180,180,620,480:20 \
    --crop basement:15,595,600,1020:25 \
    --out-dir /tmp/fp_crops
"""
import argparse, os
from PIL import Image, ImageDraw


def save_grid_crop(im, box, out_path, step=20, upscale=2):
    c = im.crop(box).copy()
    cw, ch = c.size
    c = c.resize((cw * upscale, ch * upscale), Image.Resampling.NEAREST)
    d = ImageDraw.Draw(c)
    for x in range(0, cw, step):
        d.line([(x * upscale, 0), (x * upscale, ch * upscale)], fill=(220, 40, 40), width=1)
        d.text((x * upscale + 2, 2), str(box[0] + x), fill=(190, 0, 0))
    for y in range(0, ch, step):
        d.line([(0, y * upscale), (cw * upscale, y * upscale)], fill=(220, 40, 40), width=1)
        d.text((2, y * upscale + 2), str(box[1] + y), fill=(190, 0, 0))
    c.save(out_path, quality=92)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--known-px", type=float, required=True, help="Measured pixel span of known wall")
    ap.add_argument("--known-ft", type=float, required=True, help="Official length (ft) of known wall")
    ap.add_argument("--crop", action="append", default=[], help="name:x0,y0,x1,y1[:step]")
    ap.add_argument("--out-dir", default="/tmp/fp_crops")
    args = ap.parse_args()

    im = Image.open(args.image).convert("RGB")
    px_per_ft = args.known_px / args.known_ft
    print(f"Image: {im.width}x{im.height} | Scale: {px_per_ft:.3f} px/ft ({12.0/px_per_ft:.2f} in/px)")

    os.makedirs(args.out_dir, exist_ok=True)
    for spec in args.crop:
        parts = spec.split(":")
        name = parts[0]
        box = tuple(int(v) for v in parts[1].split(","))
        step = int(parts[2]) if len(parts) > 2 else 20
        out_path = os.path.join(args.out_dir, f"{name}_grid.jpg")
        save_grid_crop(im, box, out_path, step=step)
        print(f"  Saved {out_path} ({(box[2]-box[0])/px_per_ft:.1f}' x {(box[3]-box[1])/px_per_ft:.1f}')")


if __name__ == "__main__":
    main()
