"""Build the offline Set 18 portrait, trait and item sheets from Data Dragon."""

import argparse
import hashlib
import io
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps


ROOT = Path(__file__).resolve().parent
GROUPS = {
    "champions": ("tft-champion.json", "角色卡面"),
    "traits": ("tft-trait.json", "特性圖示"),
    "items": ("tft-item.json", "道具圖示"),
}


def download(url):
    return subprocess.check_output(
        [
            "curl.exe", "--fail", "--silent", "--show-error", "--location",
            "--retry", "2", "--retry-all-errors", "--max-time", "20", url,
        ]
    )


def sprite_records(catalog, group, source_dir):
    filename, _ = GROUPS[group]
    source = catalog["sources"][filename]
    raw = (source_dir / filename).read_bytes() if source_dir else download(source["url"])
    if hashlib.sha256(raw).hexdigest() != source["sha256"]:
        raise ValueError(f"{filename} differs from the catalog source")
    records = json.loads(raw)["data"]
    if group == "champions":
        records = {key: value for key, value in records.items() if "/TFTSet18/Shop/" in key}
    if group == "items":
        records = {key: value for key, value in records.items() if key.startswith("TFTSet18/")}
    return {record["id"]: record["image"] for record in records.values()}


def load_image(url):
    with Image.open(io.BytesIO(download(url))) as asset:
        return asset.convert("RGBA")


def load_icons(rows, records, image_base):
    records_in_order = [records[row["id"]] for row in rows]
    # Individual portraits avoid stale offsets and blank cells in the champion sprites.
    if records_in_order[0]["group"] in {"tft-champion", "tft-trait"}:
        urls = [f"{image_base}/{icon['group']}/{icon['full']}" for icon in records_in_order]
        unique_urls = list(dict.fromkeys(urls))
        with ThreadPoolExecutor(max_workers=6) as executor:
            by_url = dict(zip(unique_urls, executor.map(load_image, unique_urls), strict=True))
        return [by_url[url] for url in urls]

    sprites = {}
    for icon in records_in_order:
        filename = icon["sprite"]
        if filename not in sprites:
            sprites[filename] = load_image(f"{image_base}/sprite/{filename}")

    icons = []
    for icon in records_in_order:
        sprite = sprites[icon["sprite"]]
        left, top = icon["x"], icon["y"]
        right, bottom = left + icon["w"], top + icon["h"]
        if 0 <= left < right <= sprite.width and 0 <= top < bottom <= sprite.height:
            icons.append(sprite.crop((left, top, right, bottom)))
        else:
            icons.append(load_image(f"{image_base}/{icon['group']}/{icon['full']}"))
    return icons


def render_sheet(rows, title, records, image_base, font_path):
    columns, tile_width, tile_height = 9, 125, 100
    header_height = 51
    row_count = (len(rows) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * tile_width, header_height + row_count * tile_height), "#101720")
    draw = ImageDraw.Draw(sheet)
    heading = ImageFont.truetype(str(font_path), 24)
    large = ImageFont.truetype(str(font_path), 16)
    compact = ImageFont.truetype(str(font_path), 13)
    draw.text((15, 12), title, fill="#f7e5bc", font=heading)
    icons = load_icons(rows, records, image_base)
    for index, (row, cropped) in enumerate(zip(rows, icons, strict=True)):
        x = index % columns * tile_width
        y = header_height + index // columns * tile_height
        if cropped.getbbox() is None or cropped.convert("RGB").getbbox() is None:
            raise ValueError(f"Empty sprite for {row['id']}")
        cropped = ImageOps.fit(cropped, (60, 60), Image.Resampling.LANCZOS)
        draw.rounded_rectangle((x + 4, y + 1, x + tile_width - 4, y + tile_height - 4), 6, fill="#202a35")
        sheet.paste(cropped, (x + (tile_width - 60) // 2, y + 6), cropped)

        label = row["name"].replace("(", "（").replace(")", "）")
        if "cost" in row and "base_champion_id" not in row:
            label = f"{row['cost']}費 {label}"
        font = compact if draw.textlength(label, font=large) > tile_width - 12 else large
        if draw.textlength(label, font=font) > tile_width - 12:
            split_at = label.find("（")
            if split_at < 1:
                split_at = len(label) // 2
            draw.text((x + tile_width // 2, y + 70), label[:split_at],
                      font=compact, fill="#ffffff", anchor="mt")
            draw.text((x + tile_width // 2, y + 85), label[split_at:],
                      font=compact, fill="#ffffff", anchor="mt")
        else:
            draw.text((x + tile_width // 2, y + 75), label, font=font, fill="#ffffff", anchor="mt")
    return sheet


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=ROOT / "18.7-catalog.json")
    parser.add_argument("--source-dir", type=Path, help="Read the original Data Dragon JSON files locally.")
    parser.add_argument("--output", type=Path)
    windows_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    parser.add_argument("--font", type=Path, default=windows_fonts / "msjh.ttc")
    args = parser.parse_args()

    catalog = json.loads(args.catalog.read_bytes())
    if args.output is None:
        args.output = ROOT / "vision" / catalog["patch"]
    build = catalog["data_dragon_build"]
    image_base = f"https://ddragon.leagueoflegends.com/cdn/{build}/img"
    sheets = {}
    for group, (_, label) in GROUPS.items():
        rows = catalog[group]
        if group == "champions":
            rows = rows + catalog["lux_forms"]
        title = f"S{catalog['set']} · {catalog['patch']} ｜ {label} · {len(rows)} 筆"
        records = sprite_records(catalog, group, args.source_dir)
        sheets[group] = render_sheet(rows, title, records, image_base, args.font)

    args.output.mkdir(parents=True, exist_ok=True)
    for group, sheet in sheets.items():
        path = args.output / f"{group}.png"
        sheet.save(path, optimize=True)
        print(path)


if __name__ == "__main__":
    main()
