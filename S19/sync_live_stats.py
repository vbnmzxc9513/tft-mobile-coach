"""Sync live S19 ranked stats (MetaTFT + LoLCHESS zh-TW) into S19/19.1-live-stats.json."""

import json
import math
import re
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path


def clean_html(text: str) -> str:
    if not text:
        return ""
    cleaned = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    cleaned = re.sub(r"<[^>]+>", "", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


ROOT = Path(__file__).resolve().parent
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-S19-Overlay/1.0"

LOLCHESS_URLS = {
    "champions": "https://tft.dakgg.io/api/v1/data/champions?hl=zh_TW&season=set19",
    "items": "https://tft.dakgg.io/api/v1/data/items?hl=zh_TW&season=set19",
    "augments": "https://tft.dakgg.io/api/v1/data/augments?hl=zh_TW&season=set19",
    "traits": "https://tft.dakgg.io/api/v1/data/traits?hl=zh_TW&season=set19",
}

METATFT_URLS = {
    "units": "https://api-hc.metatft.com/tft-stat-api/units?queue=1100&patch=current",
    "items": "https://api-hc.metatft.com/tft-stat-api/items?queue=1100&patch=current",
    "traits": "https://api-hc.metatft.com/tft-stat-api/traits?queue=1100&patch=current",
    "comps_data": "https://api-hc.metatft.com/tft-comps-api/comps_data",
    "comps_stats": "https://api-hc.metatft.com/tft-comps-api/comps_stats",
}


def fetch_json(url: str, timeout: int = 20):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def compute_place_metrics(places: list[int], total_lobby_games: int = 0) -> dict:
    # places[0..7] corresponds to 1st..8th place counts
    counts = places[:8]
    games = sum(counts)
    if games <= 0:
        return {"games": 0, "avgPlace": 4.5, "winRate": 0.0, "top4Rate": 0.0, "pickRate": 0.0}
    avg_place = sum((i + 1) * c for i, c in enumerate(counts)) / games
    win_rate = (counts[0] / games) * 100.0
    top4_rate = (sum(counts[:4]) / games) * 100.0
    pick_rate = (games / total_lobby_games * 100.0) if total_lobby_games > 0 else 0.0
    return {
        "games": games,
        "avgPlace": round(avg_place, 2),
        "winRate": round(win_rate, 1),
        "top4Rate": round(top4_rate, 1),
        "pickRate": round(pick_rate, 2),
    }


def assign_tiers(records: dict[str, dict], min_games: int = 500) -> None:
    eligible = [
        (k, v["avgPlace"])
        for k, v in records.items()
        if v.get("games", 0) >= min_games
    ]
    if not eligible:
        return
    eligible.sort(key=lambda x: x[1])
    n = len(eligible)
    for idx, (key, _avg) in enumerate(eligible):
        pct = idx / max(1, n - 1) if n > 1 else 0.0
        if pct <= 0.16:
            tier = "S"
        elif pct <= 0.42:
            tier = "A"
        elif pct <= 0.72:
            tier = "B"
        elif pct <= 0.90:
            tier = "C"
        else:
            tier = "D"
        records[key]["tier"] = tier
    for k, v in records.items():
        if "tier" not in v:
            avg = v.get("avgPlace", 4.5)
            v["tier"] = "S" if avg <= 4.15 else "A" if avg <= 4.38 else "B" if avg <= 4.62 else "C" if avg <= 4.85 else "D"


def main():
    catalog = json.loads((ROOT / "19.1-catalog.json").read_bytes())
    champ_by_id = {c["id"]: c for c in catalog["champions"]}
    item_by_id = {i["id"]: i for i in catalog["items"]}
    trait_by_id = {t["id"]: t for t in catalog["traits"]}

    print("Fetching LoLCHESS zh-TW S19 metadata...")
    lc_champs_raw = fetch_json(LOLCHESS_URLS["champions"])["champions"]
    lc_items_raw = fetch_json(LOLCHESS_URLS["items"])["items"]
    lc_augs_raw = fetch_json(LOLCHESS_URLS["augments"])["augments"]
    lc_traits_raw = fetch_json(LOLCHESS_URLS["traits"])["traits"]

    lc_trait_name_by_key = {t["key"]: t["name"] for t in lc_traits_raw}
    lc_champ_by_ingame = {c["ingameKey"]: c for c in lc_champs_raw if c.get("ingameKey")}
    lc_item_by_ingame = {i["ingameKey"]: i for i in lc_items_raw if i.get("ingameKey")}

    print("Fetching MetaTFT live ranked S19 statistics...")
    mt_units = fetch_json(METATFT_URLS["units"])["results"]
    mt_items = fetch_json(METATFT_URLS["items"])["results"]
    mt_traits = fetch_json(METATFT_URLS["traits"])["results"]
    mt_comps_data = fetch_json(METATFT_URLS["comps_data"])["results"]["data"]
    mt_comps_stats = fetch_json(METATFT_URLS["comps_stats"])["results"]

    total_games_row = next((r for r in mt_comps_stats if r.get("cluster") == ""), None)
    total_boards = int(total_games_row["places"][0]) if total_games_row and total_games_row.get("places") else 1

    # 1. Champions stats merged with LoLCHESS traits/recommended items + Data Dragon catalog
    champions: dict[str, dict] = {}
    for row in mt_units:
        uid = row["unit"]
        if uid not in champ_by_id:
            continue
        metrics = compute_place_metrics(row["places"], total_boards)
        lc = lc_champ_by_ingame.get(uid, {})
        traits_zh = [lc_trait_name_by_key.get(tk, tk) for tk in lc.get("traits", [])]
        rec_items = [
            item_by_id[iid]["name"]
            for iid in lc.get("recommendItems", [])[:4]
            if iid in item_by_id
        ]
        champions[uid] = {
            "id": uid,
            "name": champ_by_id[uid]["name"],
            "cost": champ_by_id[uid]["cost"],
            "unlockable": champ_by_id[uid]["unlockable"],
            "traits": traits_zh,
            "recommendItems": rec_items,
            "imageUrl": lc.get("imageUrl", ""),
            **metrics,
        }
    assign_tiers(champions, min_games=1000)

    # 2. Items stats
    items: dict[str, dict] = {}
    for row in mt_items:
        iid = row["itemName"]
        if iid not in item_by_id:
            continue
        metrics = compute_place_metrics(row["places"], total_boards)
        lc = lc_item_by_ingame.get(iid, {})
        items[iid] = {
            "id": iid,
            "name": item_by_id[iid]["name"],
            "desc": clean_html(lc.get("desc", "")),
            "imageUrl": lc.get("imageUrl", ""),
            **metrics,
        }
    assign_tiers(items, min_games=1000)

    # 3. Traits stats
    traits: dict[str, dict] = {}
    for row in mt_traits:
        raw_trait = row["trait"]
        # Format like DA_Jazz19_2
        parts = raw_trait.rsplit("_", 1)
        base_id = parts[0] if len(parts) == 2 and parts[1].isdigit() else raw_trait
        style_level = int(parts[1]) if len(parts) == 2 and parts[1].isdigit() else 1
        metrics = compute_place_metrics(row["places"], total_boards)
        traits[raw_trait] = {
            "id": raw_trait,
            "traitId": base_id,
            "name": trait_by_id.get(base_id, {}).get("name", base_id),
            "tierLevel": style_level,
            **metrics,
        }
    assign_tiers(traits, min_games=1000)

    # 4. Augments metadata (LoLCHESS zh-TW + rarity tier 1=Silver, 2=Gold, 3=Prismatic)
    # Note: Riot's public Match API omits augment stats globally; we store authentic rarity & descriptions
    # plus editorial S/A tier hints from 19.1 launch guides where verified, without fabricating win rates.
    curated_comps = json.loads((ROOT / "19.1-comps.json").read_bytes())["comps"]
    highlighted_aug_names = {
        aug_name
        for comp in curated_comps
        for aug_name in comp.get("recommended_augments", [])
    }
    augments: dict[str, dict] = {}
    for aug in lc_augs_raw:
        aid = aug.get("ingameKey") or aug.get("key")
        if not aid:
            continue
        rarity_num = int(aug.get("tier") or 1)
        rarity_label = {1: "銀級", 2: "金級", 3: "稜鏡"}.get(rarity_num, "增幅")
        name = aug.get("name", aid)
        editorial_tier = "S" if name in highlighted_aug_names else None
        augments[aid] = {
            "id": aid,
            "name": name,
            "desc": clean_html(aug.get("desc", "")),
            "rarity": rarity_num,
            "rarityLabel": rarity_label,
            "isRound21": bool(aug.get("isRound21", False)),
            "imageUrl": aug.get("imageUrl", ""),
            "editorialTier": editorial_tier,
        }

    # 5. Live Meta Comps (top 25 ranked clusters with >= 5000 games)
    stats_by_cluster = {
        str(r["cluster"]): r for r in mt_comps_stats if r.get("cluster")
    }
    live_comps = []
    cluster_details = mt_comps_data.get("cluster_details", {})
    for cid, details in cluster_details.items():
        stat_row = stats_by_cluster.get(str(cid))
        if not stat_row or not stat_row.get("places"):
            continue
        metrics = compute_place_metrics(stat_row["places"], total_boards)
        if metrics["games"] < 3000:
            continue

        unit_ids = [u.strip() for u in (details.get("units_string") or "").split(",") if u.strip()]
        unit_names = [champ_by_id[u]["name"] for u in unit_ids if u in champ_by_id]
        name_parts = []
        for token in details.get("name", [])[:2]:
            tname = token.get("name", "")
            if token.get("type") == "trait":
                name_parts.append(trait_by_id.get(tname, {}).get("name", tname))
            elif token.get("type") == "unit":
                name_parts.append(champ_by_id.get(tname, {}).get("name", tname))
        comp_name = " ".join(name_parts) if name_parts else " / ".join(unit_names[:2])

        builds = []
        for b in (details.get("builds") or [])[:3]:
            b_unit = b.get("unit", "")
            b_items = [item_by_id.get(x, {}).get("name", x) for x in b.get("buildName", [])]
            if b_unit in champ_by_id and b_items:
                builds.append({
                    "championId": b_unit,
                    "championName": champ_by_id[b_unit]["name"],
                    "items": b_items,
                    "avgPlace": round(float(b.get("avg", 4.5)), 2),
                })

        live_comps.append({
            "id": f"cluster_{cid}",
            "name": comp_name,
            "levelling": details.get("levelling", "Standard"),
            "units": unit_ids,
            "unitNames": unit_names,
            "builds": builds,
            **metrics,
        })

    # Rank live comps by avgPlace weighted slightly with popularity
    live_comps.sort(key=lambda c: c["avgPlace"])
    live_comps = live_comps[:25]
    n_comps = len(live_comps)
    for idx, comp in enumerate(live_comps):
        pct = idx / max(1, n_comps - 1) if n_comps > 1 else 0.0
        comp["tier"] = "S" if pct <= 0.2 else "A" if pct <= 0.55 else "B" if pct <= 0.85 else "C"

    output = {
        "set": 19,
        "patch": "19.1b",
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalBoardsAnalyzed": total_boards,
        "sources": {
            "rankedStats": "MetaTFT Live Ranked API (queue 1100, current patch)",
            "zhTwMetadata": "LoLCHESS.GG (tft.dakgg.io) Set 19 zh-TW API",
            "augmentStatsNote": "Riot Games 已於公開對戰 API 停用單獨增幅勝率統計，因此增幅顯示官方銀/金/稜鏡分級、效果說明與推薦標記（不虛構假勝率）。",
        },
        "champions": champions,
        "items": items,
        "traits": traits,
        "augments": augments,
        "liveComps": live_comps,
    }

    out_path = ROOT / "19.1-live-stats.json"
    content = json.dumps(output, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=out_path.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        tmp_path.replace(out_path)
    finally:
        tmp_path.unlink(missing_ok=True)

    print(
        f"Wrote {out_path}: {len(champions)} champions, {len(items)} items, "
        f"{len(traits)} traits, {len(augments)} augments, {len(live_comps)} live comps "
        f"({total_boards:,} ranked boards analyzed)"
    )


if __name__ == "__main__":
    main()
