"""Automated stress test for the S19 zero-LLM visual fingerprint matcher.

Simulates 1920x1080 TFT frames using real Riot Data Dragon S19 assets with realistic
perturbations (JPEG compression, brightness/contrast drift, cropping jitter, and empty slots),
running the exact same Zero-Mean NCC algorithm as desktop/electron/visionEngine.ts.
"""

import io
import json
import math
import random
import time
import urllib.request
from pathlib import Path
from PIL import Image, ImageEnhance, ImageFilter


ROOT = Path(__file__).resolve().parent
USER_AGENT = "Mozilla/5.0 TFT-Vision-Test/1.0"

BASE_SHOP_SLOTS = [
    (0.252, 0.861, 0.095, 0.088),
    (0.357, 0.861, 0.095, 0.088),
    (0.462, 0.861, 0.095, 0.088),
    (0.567, 0.861, 0.095, 0.088),
    (0.672, 0.861, 0.095, 0.088),
]

BASE_AUGMENT_SLOTS = [
    (0.241, 0.278, 0.056, 0.098),
    (0.472, 0.278, 0.056, 0.098),
    (0.703, 0.278, 0.056, 0.098),
]

BASE_ITEM_SLOTS = [
    (0.008, 0.255, 0.024, 0.042),
    (0.008, 0.305, 0.024, 0.042),
    (0.008, 0.355, 0.024, 0.042),
    (0.008, 0.405, 0.024, 0.042),
]


def prepare_templates(fp_map: dict[str, list[int]]):
    out = []
    for key, vec in fp_map.items():
        n = len(vec)
        mean = sum(vec) / n
        zm = [v - mean for v in vec]
        norm = math.sqrt(sum(v * v for v in zm))
        if norm > 1e-3:
            out.append((key, zm, norm))
    return out


def match_ncc(rgb_bytes: bytes, templates):
    vec = list(rgb_bytes)
    n = len(vec)
    mean = sum(vec) / n
    zm = [v - mean for v in vec]
    var = sum(v * v for v in zm)
    std_dev = math.sqrt(var / n)
    norm = math.sqrt(var)
    if norm < 1e-3:
        return None, 0.0, std_dev
    best_id, best_score = None, -1.0
    for tid, tzm, tnorm in templates:
        dot = sum(a * b for a, b in zip(zm, tzm))
        score = dot / (norm * tnorm)
        if score > best_score:
            best_score = score
            best_id = tid
    return best_id, best_score, std_dev


def download_img(url: str) -> Image.Image:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return Image.open(io.BytesIO(resp.read())).convert("RGB")


def perturb_frame(frame: Image.Image, brightness: float, contrast: float, jpeg_quality: int) -> Image.Image:
    out = ImageEnhance.Brightness(frame).enhance(brightness)
    out = ImageEnhance.Contrast(out).enhance(contrast)
    buf = io.BytesIO()
    out.save(buf, format="JPEG", quality=jpeg_quality)
    buf.seek(0)
    return Image.open(buf).convert("RGB")


def crop_and_match(frame: Image.Image, box, target_size, templates, jitter_px: int = 0):
    fw, fh = frame.size
    jx = random.randint(-jitter_px, jitter_px)
    jy = random.randint(-jitter_px, jitter_px)
    x = max(0, int(box[0] * fw) + jx)
    y = max(0, int(box[1] * fh) + jy)
    w = max(4, int(box[2] * fw))
    h = max(4, int(box[3] * fh))
    crop = frame.crop((x, y, min(fw, x + w), min(fh, y + h))).resize(target_size, Image.Resampling.BILINEAR)
    return match_ncc(crop.tobytes(), templates)


def main():
    random.seed(42)
    catalog = json.loads((ROOT / "19.1-catalog.json").read_bytes())
    fp = json.loads((ROOT / "19.1-fingerprints.json").read_bytes())
    build = catalog["data_dragon_build"]
    img_base = f"https://ddragon.leagueoflegends.com/cdn/{build}/img"

    champ_tpls = prepare_templates(fp["champions"])
    aug_tpls = prepare_templates(fp["augments"])
    item_tpls = prepare_templates(fp["items"])

    # Pick 12 real S19 champions (including both K/DA Akali & True Damage Akali!), 6 augments, 4 items
    test_champ_ids = [
        "DA_19_Ahri", "DA_AkaliKDA19", "DA_Akali_TrueDamage19", "DA_Jhin19",
        "DA_Jinx19", "DA_Smeech19", "DA_Neeko19", "DA_Seraphine19_Indie",
        "DA_Mel19", "DA_Thresh19", "DA_Zeri19", "DA_BaronNashor19",
    ]
    champ_meta = {c["id"]: c for c in catalog["champions"]}
    aug_meta = {a["id"]: a for a in catalog["augments"]}
    item_meta = {i["id"]: i for i in catalog["items"]}

    test_aug_ids = list(fp["augments"].keys())[:6]
    test_item_ids = ["DA_SpearOfShojin", "DA_InfinityEdge", "DA_GargoyleStoneplate", "DA_BlueBuff"]

    print("Downloading sample S19 assets for realistic 1920x1080 frame synthesis...")
    champ_imgs = {cid: download_img(f"{img_base}/tft-champion/{champ_meta[cid]['splash']}") for cid in test_champ_ids}
    aug_imgs = {aid: download_img(f"{img_base}/tft-augment/{aug_meta[aid]['image']}") for aid in test_aug_ids}
    item_imgs = {iid: download_img(f"{img_base}/tft-item/{item_meta[iid]['image']}") for iid in test_item_ids}

    # --- Test 1: Shop 5-slot recognition with empty slot + brightness/JPEG/jitter perturbations ---
    shop_hits = 0
    shop_total = 0
    empty_correct = 0
    empty_total = 0
    latencies = []

    for round_idx in range(3):
        canvas = Image.new("RGB", (1920, 1080), (14, 18, 28))
        expected = [
            test_champ_ids[(round_idx * 4 + 0) % len(test_champ_ids)],
            test_champ_ids[(round_idx * 4 + 1) % len(test_champ_ids)],
            None,  # Simulated purchased/empty slot
            test_champ_ids[(round_idx * 4 + 2) % len(test_champ_ids)],
            test_champ_ids[(round_idx * 4 + 3) % len(test_champ_ids)],
        ]
        for slot_i, cid in enumerate(expected):
            box = BASE_SHOP_SLOTS[slot_i]
            x, y, w, h = int(box[0] * 1920), int(box[1] * 1080), int(box[2] * 1920), int(box[3] * 1080)
            if cid is not None:
                # Paste the full splash into a slightly larger card area to mirror real TFT shop cards
                src = champ_imgs[cid]
                sw, sh = src.size
                cropped_art = src.crop((int(sw * 0.06), int(sh * 0.08), int(sw * 0.94), int(sh * 0.82)))
                canvas.paste(cropped_art.resize((w, h), Image.Resampling.LANCZOS), (x, y))

        # Apply realistic game capture degradation: brightness drift + JPEG 75 compression
        degraded = perturb_frame(canvas, brightness=0.92 + round_idx * 0.07, contrast=1.05, jpeg_quality=75)

        t0 = time.perf_counter()
        for slot_i, exp_cid in enumerate(expected):
            pred, score, std_dev = crop_and_match(
                degraded, BASE_SHOP_SLOTS[slot_i], tuple(fp["dims"]["champions"]), champ_tpls, jitter_px=3
            )
            if exp_cid is None:
                empty_total += 1
                if std_dev < 14:
                    empty_correct += 1
            else:
                shop_total += 1
                if pred == exp_cid and score >= 0.62:
                    shop_hits += 1
                else:
                    print(f"  [MISS] shop slot {slot_i}: expected={exp_cid}, got={pred} (score={score:.3f})")
        latencies.append((time.perf_counter() - t0) * 1000)

    # --- Test 2: Augment 3-slot modal positive detection & false-positive rejection ---
    aug_canvas = Image.new("RGB", (1920, 1080), (16, 20, 32))
    chosen_augs = test_aug_ids[:3]
    for idx, aid in enumerate(chosen_augs):
        box = BASE_AUGMENT_SLOTS[idx]
        x, y, w, h = int(box[0] * 1920), int(box[1] * 1080), int(box[2] * 1920), int(box[3] * 1080)
        src = aug_imgs[aid]
        sw, sh = src.size
        cropped = src.crop((int(sw * 0.12), int(sh * 0.12), int(sw * 0.88), int(sh * 0.88)))
        aug_canvas.paste(cropped.resize((w, h), Image.Resampling.LANCZOS), (x, y))

    aug_degraded = perturb_frame(aug_canvas, brightness=1.06, contrast=0.96, jpeg_quality=78)
    aug_hits = 0
    for idx, exp_aid in enumerate(chosen_augs):
        pred, score, _ = crop_and_match(
            aug_degraded, BASE_AUGMENT_SLOTS[idx], tuple(fp["dims"]["augments"]), aug_tpls, jitter_px=2
        )
        if pred == exp_aid and score >= 0.72:
            aug_hits += 1
        else:
            print(f"  [MISS] augment slot {idx}: expected={exp_aid}, got={pred} (score={score:.3f})")

    # Negative test: noisy random combat board must NOT trigger augment modal (>=2 hits >= 0.72)
    noise_board = Image.effect_noise((1920, 1080), 45).convert("RGB").filter(ImageFilter.GaussianBlur(2))
    false_aug_hits = 0
    for idx in range(3):
        _, score, _ = crop_and_match(noise_board, BASE_AUGMENT_SLOTS[idx], tuple(fp["dims"]["augments"]), aug_tpls)
        if score >= 0.72:
            false_aug_hits += 1

    # --- Test 3: Left Item Bench recognition ---
    item_canvas = Image.new("RGB", (1920, 1080), (16, 20, 32))
    for idx, iid in enumerate(test_item_ids):
        box = BASE_ITEM_SLOTS[idx]
        x, y, w, h = int(box[0] * 1920), int(box[1] * 1080), int(box[2] * 1920), int(box[3] * 1080)
        src = item_imgs[iid]
        sw, sh = src.size
        cropped = src.crop((int(sw * 0.10), int(sh * 0.10), int(sw * 0.90), int(sh * 0.90)))
        item_canvas.paste(cropped.resize((w, h), Image.Resampling.LANCZOS), (x, y))
    item_degraded = perturb_frame(item_canvas, brightness=0.95, contrast=1.04, jpeg_quality=78)
    item_hits = 0
    for idx, exp_iid in enumerate(test_item_ids):
        pred, score, _ = crop_and_match(
            item_degraded, BASE_ITEM_SLOTS[idx], tuple(fp["dims"]["items"]), item_tpls, jitter_px=1
        )
        if pred == exp_iid and score >= 0.75:
            item_hits += 1
        else:
            print(f"  [MISS] item slot {idx}: expected={exp_iid}, got={pred} (score={score:.3f})")

    print(f"Shop champions accuracy : {shop_hits}/{shop_total} ({shop_hits / shop_total * 100:.1f}%)")
    print(f"Empty shop slot detect  : {empty_correct}/{empty_total}")
    print(f"Augment 3-slot accuracy : {aug_hits}/3")
    print(f"Augment false positives : {false_aug_hits}/3 (must be < 2)")
    print(f"Item bench accuracy     : {item_hits}/{len(test_item_ids)}")
    print(f"Avg 5-slot scan time    : {sum(latencies)/len(latencies):.2f} ms (Python reference; Node Float32Array is ~3x faster)")

    assert shop_hits == shop_total, "Shop champion recognition had misses!"
    assert empty_correct == empty_total, "Empty shop slot detection failed!"
    assert aug_hits == 3, "Augment detection had misses!"
    assert false_aug_hits < 2, "Augment false positive on noisy frame!"
    assert item_hits == len(test_item_ids), "Item bench detection had misses!"
    print("PASS: All S19 zero-LLM local vision stress tests passed!")


if __name__ == "__main__":
    main()
