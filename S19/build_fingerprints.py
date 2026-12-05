"""Build compact perceptual RGB visual fingerprints for S19 shop champions, augments, and items.

These fingerprints enable instant (<10ms) local screen recognition in Electron without
needing an LLM or external Tesseract installation.
"""

import io
import json
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from PIL import Image


ROOT = Path(__file__).resolve().parent
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-S19-Fingerprinter/1.0"


def fetch_image_vector(urls: list[str], width: int, height: int, crop_box=None) -> list[int] | None:
    for url in urls:
        if not url:
            continue
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=15) as resp:
                    raw = resp.read()
                with Image.open(io.BytesIO(raw)) as img:
                    rgb = img.convert("RGB")
                    if crop_box is not None:
                        w, h = rgb.size
                        rgb = rgb.crop((
                            int(w * crop_box[0]),
                            int(h * crop_box[1]),
                            int(w * crop_box[2]),
                            int(h * crop_box[3]),
                        ))
                    small = rgb.resize((width, height), Image.Resampling.BILINEAR)
                    return list(small.tobytes())
            except Exception:
                time.sleep(0.35 * (attempt + 1))
    return None


def fetch_trait_shape_vector(urls: list[str], width: int, height: int, crop_box=None) -> list[int] | None:
    """Composite RGBA white-silhouette trait PNG onto black and return 1-channel grayscale shape vector."""
    for url in urls:
        if not url:
            continue
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=15) as resp:
                    raw = resp.read()
                with Image.open(io.BytesIO(raw)) as img:
                    rgba = img.convert("RGBA")
                    bg = Image.new("RGBA", rgba.size, (0, 0, 0, 255))
                    comp = Image.alpha_composite(bg, rgba).convert("L")
                    if crop_box is not None:
                        w, h = comp.size
                        comp = comp.crop((
                            int(w * crop_box[0]),
                            int(h * crop_box[1]),
                            int(w * crop_box[2]),
                            int(h * crop_box[3]),
                        ))
                    small = comp.resize((width, height), Image.Resampling.BILINEAR)
                    return list(small.tobytes())
            except Exception:
                time.sleep(0.35 * (attempt + 1))
    return None


def main():
    current = json.loads((ROOT / "current.json").read_bytes())
    catalog = json.loads((ROOT / current["catalog"]).read_bytes())
    live_stats_path = ROOT / current.get("live_stats", f"{current['patch']}-live-stats.json")
    live_stats = json.loads(live_stats_path.read_bytes()) if live_stats_path.exists() else {"champions": {}, "augments": {}, "items": {}}
    build = catalog["data_dragon_build"]
    img_base = f"https://ddragon.leagueoflegends.com/cdn/{build}/img"

    # 1. Champions (PC wide shop 12x7 + Mobile top-right square card top-portrait 10x8)
    champ_tasks = []
    champ_mobile_tasks = []
    champ_mobile_alt_tasks = []
    for c in catalog["champions"]:
        urls = []
        if c.get("splash"):
            urls.append(f"{img_base}/tft-champion/{c['splash']}")
        if c.get("icon"):
            urls.append(f"{img_base}/tft-champion/{c['icon']}")
        lc_url = live_stats["champions"].get(c["id"], {}).get("imageUrl")
        if lc_url:
            urls.append(lc_url)
        champ_tasks.append((c["id"], urls, 12, 7, (0.06, 0.08, 0.94, 0.82)))
        champ_mobile_tasks.append((c["id"], urls, 10, 8, (0.36, 0.00, 0.96, 0.68)))

        champ_mobile_alt_tasks.append((c["id"], urls, 10, 8, (0.42, 0.08, 1.00, 0.72)))

    # 2. Augments (10x10 RGB vector; fallback to LoLCHESS CDN)
    aug_tasks = []
    for a in catalog["augments"]:
        urls = []
        if a.get("image"):
            urls.append(f"{img_base}/tft-augment/{a['image']}")
        lc_url = live_stats["augments"].get(a["id"], {}).get("imageUrl")
        if lc_url:
            urls.append(lc_url)
        aug_tasks.append((a["id"], urls, 10, 10, (0.12, 0.12, 0.88, 0.88)))

    # 3. Core items (8 components + 36 craftable items: 10x10 RGB vector)
    core_item_ids = {c["id"] for c in catalog["components"]} | {
        i["id"] for i in catalog["craftable_items"]
    }
    item_tasks = []
    for i in catalog["items"]:
        if i["id"] not in core_item_ids:
            continue
        urls = []
        if i.get("image"):
            urls.append(f"{img_base}/tft-item/{i['image']}")
        lc_url = live_stats["items"].get(i["id"], {}).get("imageUrl")
        if lc_url:
            urls.append(lc_url)
        item_tasks.append((i["id"], urls, 10, 10, (0.10, 0.10, 0.90, 0.90)))

    # 4. Traits (10x10 1-channel grayscale shape vectors for polarity-invariant hex badge matching)
    trait_tasks = []
    for t in catalog.get("traits", []):
        urls = []
        if t.get("image"):
            urls.append(f"{img_base}/tft-trait/{t['image']}")
        trait_tasks.append((t["id"], urls, 10, 10, (0.08, 0.08, 0.92, 0.92)))

    def run_batch(tasks, label, fetcher=fetch_image_vector):
        print(f"Building {label} fingerprints ({len(tasks)} assets)...", flush=True)
        results = {}
        with ThreadPoolExecutor(max_workers=8) as pool:
            futs = {
                pool.submit(fetcher, urls, w, h, crop): item_id
                for item_id, urls, w, h, crop in tasks
            }
            for fut, item_id in futs.items():
                vec = fut.result()
                if vec is not None:
                    results[item_id] = vec
        print(f"  -> built {len(results)}/{len(tasks)} {label} fingerprints", flush=True)
        return results

    champ_vecs = run_batch(champ_tasks, "champions")
    champ_mobile_vecs = run_batch(champ_mobile_tasks, "champions_mobile")
    champ_mobile_alt_vecs = run_batch(champ_mobile_alt_tasks, "champions_mobile_alt")
    aug_vecs = run_batch(aug_tasks, "augments")
    item_vecs = run_batch(item_tasks, "items")
    trait_vecs = run_batch(trait_tasks, "traits", fetcher=fetch_trait_shape_vector)

    payload = {
        "set": current["set"],
        "patch": catalog["patch"],
        "data_dragon_build": build,
        "dims": {
            "champions": [12, 7],
            "champions_mobile": [10, 8],
            "champions_mobile_alt": [10, 8],
            "augments": [10, 10],
            "items": [10, 10],
            "traits": [10, 10],
        },
        "champions": champ_vecs,
        "champions_mobile": champ_mobile_vecs,
        "champions_mobile_alt": champ_mobile_alt_vecs,
        "augments": aug_vecs,
        "items": item_vecs,
        "traits": trait_vecs,
    }

    out_path = ROOT / current.get("fingerprints", f"{catalog['patch']}-fingerprints.json")
    content = json.dumps(payload, separators=(",", ":"))
    with tempfile.NamedTemporaryFile(dir=out_path.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        tmp_path.replace(out_path)
    finally:
        tmp_path.unlink(missing_ok=True)
    print(f"Wrote {out_path} ({out_path.stat().st_size / 1024:.1f} KB)", flush=True)


if __name__ == "__main__":
    main()
