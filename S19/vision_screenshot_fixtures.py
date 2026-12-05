"""Prepare real screenshot frames for Android tests or extract a glyph template."""

import argparse
import json
import math
from pathlib import Path

from PIL import Image


def extract(image: Image.Image, crop: tuple[int, int, int, int]) -> list[int]:
    patch = image.convert("L").crop(crop)
    width, height = patch.size
    values = patch.load()
    low, high = patch.getextrema()
    if high - low < 40:
        raise ValueError("The selected glyph has insufficient luminance contrast")
    threshold = low + (high - low) * 0.54
    bounds = patch.point(lambda value: 255 if value >= threshold else 0).getbbox()
    if bounds is None:
        raise ValueError("No foreground detected")
    left, top, right, bottom = bounds
    gw, gh = right - left, bottom - top
    if gh < 5:
        raise ValueError("The selected glyph has fewer than five foreground rows")

    target_w, target_h = 8, 12
    scaled = max(1, min(target_w, int(gw * target_h / gh + 0.5))) if gw / gh < 0.52 else target_w
    offset = (target_w - scaled + 1) // 2
    result = [0] * (target_w * target_h)
    for y in range(target_h):
        fy = top + y * (gh - 1) / (target_h - 1)
        y0 = math.floor(fy)
        y1 = min(bottom - 1, y0 + 1)
        wy = fy - y0
        for x in range(scaled):
            fx = left + (0.5 if scaled == 1 else x / (scaled - 1)) * (gw - 1)
            x0 = math.floor(fx)
            x1 = min(right - 1, x0 + 1)
            wx = fx - x0
            a = values[x0, y0] * (1 - wx) + values[x1, y0] * wx
            b = values[x0, y1] * (1 - wx) + values[x1, y1] * wx
            result[y * target_w + offset + x] = round((a * (1 - wy) + b * wy - low) * 255 / (high - low))
    return result


def prepare(manifest: Path, output: Path) -> Path:
    labels = json.loads(manifest.read_text(encoding="utf-8"))
    frames = labels["frames"]
    if len(frames) != 6 or len({frame["file"] for frame in frames}) != 6:
        raise ValueError("Expected six distinct screenshot files")
    output.mkdir(parents=True, exist_ok=True)
    for index, frame in enumerate(frames):
        source = manifest.parent / frame["file"]
        with Image.open(source) as image:
            native = image.convert("RGB")
        width, height = native.size
        scale = min(1, 960 / max(width, height))
        size = (max(320, int(width * scale) & ~1), max(180, int(height * scale) & ~1))
        capture = native.resize(size, Image.Resampling.BILINEAR)
        sizes = {}
        for label, pixels in (("native", native), ("capture", capture)):
            name = f"frame-{index}-{label}.rgb"
            (output / name).write_bytes(pixels.tobytes())
            sizes[label] = {"width": pixels.width, "height": pixels.height, "rgb": name}
        frame["sizes"] = sizes
    path = output / "frames.json"
    path.write_text(json.dumps(labels, ensure_ascii=False), encoding="utf-8")
    return path.resolve()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    extract_args = commands.add_parser("extract", help="extract a tightly cropped single glyph")
    extract_args.add_argument("screenshot")
    extract_args.add_argument("glyph", choices=("1_round", "1_gold", "3_gold"))
    extract_args.add_argument("bounds", metavar="PIXEL", nargs=4, type=int, help="left top right bottom of one glyph")
    prepare_args = commands.add_parser("prepare", help="generate native and 960px RGB frames")
    prepare_args.add_argument("manifest", type=Path)
    prepare_args.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "prepare":
        print(prepare(args.manifest, args.output))
        return
    with Image.open(args.screenshot) as image:
        left, top, right, bottom = args.bounds
        if not (0 <= left < right <= image.width and 0 <= top < bottom <= image.height):
            parser.error("bounds must fall inside the screenshot")
        print(json.dumps({args.glyph: extract(image, tuple(args.bounds))}))


if __name__ == "__main__":
    main()
