"""Build compact perceptual RGB visual fingerprints for S19 shop champions, augments, and items.

These fingerprints enable instant (<10ms) local screen recognition in Electron and Android
without needing an LLM or external Tesseract installation.
"""

import argparse
import io
import json
import tempfile
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from PIL import Image


ROOT = Path(__file__).resolve().parent
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-S19-Fingerprinter/1.0"

ITEM_CATEGORY_COMPONENT = "component"
ITEM_CATEGORY_COMPLETED = "completed"
ITEM_CATEGORY_EMBLEM = "emblem"
ITEM_CATEGORY_ARTIFACT = "artifact"
VALID_ITEM_CATEGORIES = (
    ITEM_CATEGORY_COMPONENT,
    ITEM_CATEGORY_COMPLETED,
    ITEM_CATEGORY_EMBLEM,
    ITEM_CATEGORY_ARTIFACT,
)
_EXCLUDED_SPECIAL_TOKENS = ("radiant", "consumable", "quest")


def classify_item_category(
    item: dict,
    component_ids: set[str],
    craftable_ids: set[str],
) -> str | None:
    """Classify a catalog item into component/completed/emblem/artifact (set-agnostic)."""
    item_id = str(item.get("id") or "")
    if not item_id:
        return None
    if item_id in component_ids:
        return ITEM_CATEGORY_COMPONENT
    if item_id in craftable_ids:
        return ITEM_CATEGORY_COMPLETED

    lower_id = item_id.lower()
    if any(token in lower_id for token in _EXCLUDED_SPECIAL_TOKENS):
        return None

    name = str(item.get("name") or "")
    if "emblem" in lower_id or "徽章" in name:
        return ITEM_CATEGORY_EMBLEM
    if "artifact" in lower_id:
        return ITEM_CATEGORY_ARTIFACT
    return None


def _resolve_local_path(source: str) -> Path | None:
    if source.startswith("file://"):
        parsed = urllib.parse.urlparse(source)
        path_str = urllib.request.url2pathname(parsed.path)
        candidate = Path(path_str)
        return candidate if candidate.is_file() else None
    if "://" not in source:
        candidate = Path(source)
        return candidate if candidate.is_file() else None
    return None


def _load_image_bytes(source: str) -> bytes:
    local = _resolve_local_path(source)
    if local is not None:
        return local.read_bytes()
    req = urllib.request.Request(source, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read()


def fetch_image_vector(urls: list[str], width: int, height: int, crop_box=None) -> list[int] | None:
    for url in urls:
        if not url:
            continue
        for attempt in range(3):
            try:
                raw = _load_image_bytes(url)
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
                if _resolve_local_path(url) is not None:
                    break
                time.sleep(0.35 * (attempt + 1))
    return None


def fetch_trait_shape_vector(urls: list[str], width: int, height: int, crop_box=None) -> list[int] | None:
    """Composite RGBA white-silhouette trait PNG onto black and return 1-channel grayscale shape vector."""
    for url in urls:
        if not url:
            continue
        for attempt in range(3):
            try:
                raw = _load_image_bytes(url)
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
                if _resolve_local_path(url) is not None:
                    break
                time.sleep(0.35 * (attempt + 1))
    return None


def _local_asset_candidates(asset_dir: Path | None, group: str, filename: str) -> list[str]:
    if asset_dir is None or not filename:
        return []
    candidates = []
    for path in (asset_dir / group / filename, asset_dir / filename):
        if path.is_file():
            candidates.append(str(path))
    return candidates


def collect_item_tasks(
    catalog: dict,
    live_stats: dict,
    img_base: str,
    asset_dir: Path | None = None,
) -> tuple[list[tuple[str, list[str], int, int, tuple[float, float, float, float]]], dict[str, str]]:
    """Collect fingerprint tasks and category tags for components, completed items, emblems, and artifacts."""
    component_ids = {c["id"] for c in catalog.get("components", [])}
    craftable_ids = {i["id"] for i in catalog.get("craftable_items", [])}
    live_items = live_stats.get("items", {})
    item_tasks = []
    item_categories: dict[str, str] = {}

    for item in catalog.get("items", []):
        category = classify_item_category(item, component_ids, craftable_ids)
        if category is None:
            continue
        item_id = item["id"]
        urls = []
        image_name = item.get("image")
        if image_name:
            urls.extend(_local_asset_candidates(asset_dir, "tft-item", image_name))
            urls.append(f"{img_base}/tft-item/{image_name}")
        lc_url = live_items.get(item_id, {}).get("imageUrl")
        if lc_url:
            urls.append(lc_url)
        item_tasks.append((item_id, urls, 10, 10, (0.10, 0.10, 0.90, 0.90)))
        item_categories[item_id] = category

    return item_tasks, item_categories


def build_fingerprints_payload(
    current: dict,
    catalog: dict,
    live_stats: dict,
    fetcher=fetch_image_vector,
    trait_fetcher=fetch_trait_shape_vector,
    max_workers: int = 8,
    asset_dir: Path | None = None,
    existing_payload: dict | None = None,
    items_only: bool = False,
) -> dict:
    build = catalog["data_dragon_build"]
    img_base = f"https://ddragon.leagueoflegends.com/cdn/{build}/img"

    def run_batch(tasks, label, batch_fetcher=fetcher):
        print(f"Building {label} fingerprints ({len(tasks)} assets)...", flush=True)
        results = {}
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = {
                pool.submit(batch_fetcher, urls, w, h, crop): item_id
                for item_id, urls, w, h, crop in tasks
            }
            for fut, item_id in futs.items():
                vec = fut.result()
                if vec is not None:
                    results[item_id] = vec
        print(f"  -> built {len(results)}/{len(tasks)} {label} fingerprints", flush=True)
        return results

    # Items: 8 components + 36 standard completed items + Emblems + Artifacts (10x10 RGB vector)
    item_tasks, raw_item_categories = collect_item_tasks(catalog, live_stats, img_base, asset_dir=asset_dir)
    item_vecs = run_batch(item_tasks, "items")
    item_categories = {
        item_id: raw_item_categories[item_id]
        for item_id in item_vecs
        if item_id in raw_item_categories
    }
    cat_counts = {cat: sum(1 for v in item_categories.values() if v == cat) for cat in VALID_ITEM_CATEGORIES}
    print(
        "  -> item categories: "
        + ", ".join(f"{cat}={cat_counts[cat]}" for cat in VALID_ITEM_CATEGORIES),
        flush=True,
    )

    if items_only and existing_payload is not None:
        payload = dict(existing_payload)
        payload["set"] = current["set"]
        payload["patch"] = catalog["patch"]
        payload["data_dragon_build"] = build
        dims = dict(payload.get("dims", {}))
        dims["items"] = [10, 10]
        payload["dims"] = dims
        payload["items"] = item_vecs
        payload["item_categories"] = item_categories
        return payload

    # 1. Champions (PC wide shop 12x7 + Mobile top-right square card top-portrait 10x8)
    champ_tasks = []
    champ_mobile_tasks = []
    champ_mobile_alt_tasks = []
    for c in catalog["champions"]:
        urls = []
        if c.get("splash"):
            urls.extend(_local_asset_candidates(asset_dir, "tft-champion", c["splash"]))
            urls.append(f"{img_base}/tft-champion/{c['splash']}")
        if c.get("icon"):
            urls.extend(_local_asset_candidates(asset_dir, "tft-champion", c["icon"]))
            urls.append(f"{img_base}/tft-champion/{c['icon']}")
        lc_url = live_stats.get("champions", {}).get(c["id"], {}).get("imageUrl")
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
            urls.extend(_local_asset_candidates(asset_dir, "tft-augment", a["image"]))
            urls.append(f"{img_base}/tft-augment/{a['image']}")
        lc_url = live_stats.get("augments", {}).get(a["id"], {}).get("imageUrl")
        if lc_url:
            urls.append(lc_url)
        aug_tasks.append((a["id"], urls, 10, 10, (0.12, 0.12, 0.88, 0.88)))

    # 4. Traits (10x10 1-channel grayscale shape vectors for polarity-invariant hex badge matching)
    trait_tasks = []
    for t in catalog.get("traits", []):
        urls = []
        if t.get("image"):
            urls.extend(_local_asset_candidates(asset_dir, "tft-trait", t["image"]))
            urls.append(f"{img_base}/tft-trait/{t['image']}")
        trait_tasks.append((t["id"], urls, 10, 10, (0.08, 0.08, 0.92, 0.92)))

    champ_vecs = run_batch(champ_tasks, "champions")
    champ_mobile_vecs = run_batch(champ_mobile_tasks, "champions_mobile")
    champ_mobile_alt_vecs = run_batch(champ_mobile_alt_tasks, "champions_mobile_alt")
    aug_vecs = run_batch(aug_tasks, "augments")
    trait_vecs = run_batch(trait_tasks, "traits", batch_fetcher=trait_fetcher)

    return {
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
        "item_categories": item_categories,
        "traits": trait_vecs,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build S19 visual fingerprints.")
    parser.add_argument("--asset-dir", type=Path, default=None, help="Optional local icon cache directory.")
    parser.add_argument(
        "--items-only",
        action="store_true",
        help="Rebuild only item fingerprints and item_categories while preserving existing champion/augment/trait vectors.",
    )
    args = parser.parse_args(argv)

    current = json.loads((ROOT / "current.json").read_bytes())
    catalog = json.loads((ROOT / current["catalog"]).read_bytes())
    live_stats_path = ROOT / current.get("live_stats", f"{current['patch']}-live-stats.json")
    live_stats = (
        json.loads(live_stats_path.read_bytes())
        if live_stats_path.exists()
        else {"champions": {}, "augments": {}, "items": {}}
    )
    out_path = ROOT / current.get("fingerprints", f"{catalog['patch']}-fingerprints.json")
    existing_payload = json.loads(out_path.read_bytes()) if args.items_only and out_path.exists() else None

    payload = build_fingerprints_payload(
        current=current,
        catalog=catalog,
        live_stats=live_stats,
        asset_dir=args.asset_dir,
        existing_payload=existing_payload,
        items_only=args.items_only,
    )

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
