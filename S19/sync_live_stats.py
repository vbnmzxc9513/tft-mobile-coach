"""Sync ranked stats, zh-TW metadata and Team Planner codes into the active data pack's live stats file."""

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
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-Overlay/1.0"


def build_lolchess_urls(season: str) -> dict[str, str]:
    return {
        "champions": f"https://tft.dakgg.io/api/v1/data/champions?hl=zh_TW&season={season}",
        "items": f"https://tft.dakgg.io/api/v1/data/items?hl=zh_TW&season={season}",
        "augments": f"https://tft.dakgg.io/api/v1/data/augments?hl=zh_TW&season={season}",
        "traits": f"https://tft.dakgg.io/api/v1/data/traits?hl=zh_TW&season={season}",
    }


def build_metatft_urls(lookup_filename: str) -> dict[str, str]:
    return {
        "lookup": f"https://data.metatft.com/lookups/{lookup_filename}",
        "units": "https://api-hc.metatft.com/tft-stat-api/units?queue=1100&patch=current",
        "items": "https://api-hc.metatft.com/tft-stat-api/items?queue=1100&patch=current",
        "traits": "https://api-hc.metatft.com/tft-stat-api/traits?queue=1100&patch=current",
        "comps_data": "https://api-hc.metatft.com/tft-comps-api/comps_data",
        "comps_stats": "https://api-hc.metatft.com/tft-comps-api/comps_stats",
    }


def fetch_json(url: str, timeout: int = 25):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def compute_place_metrics(places: list[int], total_lobby_games: int = 0) -> dict:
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
        tier = "S" if pct <= 0.16 else "A" if pct <= 0.42 else "B" if pct <= 0.72 else "C" if pct <= 0.90 else "D"
        records[key]["tier"] = tier
    for v in records.values():
        if "tier" not in v:
            avg = v.get("avgPlace", 4.5)
            v["tier"] = "S" if avg <= 4.15 else "A" if avg <= 4.38 else "B" if avg <= 4.62 else "C" if avg <= 4.85 else "D"


def format_level_up_xp(rules: dict, target_level: int) -> str:
    xp = rules.get("experience", {}).get("xp_to_next_level", {}).get(str(target_level - 1))
    return f"{xp:g} XP" if type(xp) in (int, float) and math.isfinite(xp) else "未提供經驗值"


def format_reroll_odds(rules: dict, level: int, cost: int) -> str:
    shop = rules.get("shop", {})
    cost_order = shop.get("cost_order")
    level_odds = shop.get("slot_odds_percent_by_level", {}).get(str(level), [])
    cost_index = cost - 1 if cost_order is None else (cost_order.index(cost) if cost in cost_order else -1)
    odds = level_odds[cost_index] if 0 <= cost_index < len(level_odds) else None
    if type(odds) not in (int, float) or not math.isfinite(odds):
        return f"{cost} 費商店機率未提供，確認可刷出後再"
    if odds == 0:
        return f"{cost} 費商店機率為 0%，可刷出時再"
    return f"{odds:g}% 機率出 {cost} 費，"


def _select_activation_key(levelling: str) -> str:
    lv_lower = (levelling or "").strip().lower()
    for key in ("5", "6", "7", "9"):
        if key in lv_lower:
            return key
    return "8"


def _render_activation_text(template: str, rules: dict, activation_level: int) -> str:
    patch = str(rules.get("patch") or "")
    reroll_odds = (
        format_reroll_odds(rules, activation_level, activation_level - 4)
        if 5 <= activation_level <= 7
        else ""
    )
    return (
        template
        .replace("{xp_to_8}", format_level_up_xp(rules, 8))
        .replace("{reroll_odds}", reroll_odds)
        .replace("{patch_prefix}", f"{patch} " if patch else "")
        .replace("{patch}", patch)
    )


def _fallback_activation_profile(key: str) -> dict:
    level = int(key)
    if level == 7:
        how_to_play = {
            "early": "前中期保血過渡，目標 3-5／4-1 拉 7 等。",
            "spike": "現在正是 7 等啟動期！{reroll_odds}卡 30–50 金慢刷追核心 3 費三星。",
            "late": "核心 3 費三星後再補 {xp_to_8} 拉 8 等。",
            "missed": "已上 8 等以上建議直接轉 4 費營運。",
        }
    elif level == 8:
        how_to_play = {
            "early": "前期保血存錢；記得 {patch_prefix}升 8 需要 {xp_to_8}，4-2 至少預留 30+ 金刷牌。",
            "spike": "現在正是 8 等啟動期！4-1／4-2 拉 8 找核心 4 費二星。",
            "late": "8 等穩血後再視經濟上 9 補高費上限。",
            "missed": "血量危急時先在 7 等小抽保命。",
        }
    else:
        how_to_play = {
            "early": f"前期保血存錢，準備在 {level} 等啟動。",
            "spike": f"現在正是 {level} 等啟動期！",
            "late": "核心成型後拉人口補齊上限。",
            "missed": "錯過啟動窗口時視經濟與血量靈活轉陣。",
        }
    return {
        "activation_level": level,
        "max_viable_level": level,
        "label": f"{level}等啟動",
        "stage": "",
        "how_to_play": how_to_play,
    }


def infer_activation_profile(levelling: str, rules: dict) -> dict:
    key = _select_activation_key(levelling)
    profiles = rules.get("activation_profiles") or {}
    profile = profiles.get(key) or _fallback_activation_profile(key)
    activation_level = int(profile["activation_level"])
    max_viable_level = int(profile.get("max_viable_level", activation_level))
    raw_guide = profile.get("how_to_play", {})
    return {
        "activationLevel": activation_level,
        "maxViableLevel": max_viable_level,
        "activationLabel": _render_activation_text(str(profile.get("label", "")), rules, activation_level),
        "activationStage": _render_activation_text(str(profile.get("stage", "")), rules, activation_level),
        "howToPlay": {
            phase: _render_activation_text(str(raw_guide.get(phase, "")), rules, activation_level)
            for phase in ("early", "spike", "late", "missed")
        },
    }


def generate_team_code(unit_ids: list[str], hex_code_by_id: dict[str, str], set_code: str) -> str:
    codes = [hex_code_by_id[u] for u in unit_ids if u in hex_code_by_id][:10]
    while len(codes) < 10:
        codes.append("000")
    return f"02{''.join(codes)}{set_code}"


def match_hero_carry_strategy(comp: dict, rules: dict) -> dict | None:
    units = set(comp.get("units", []))
    builds_by_id = {b["championId"]: b for b in comp.get("builds", [])}
    existing_carry = (comp.get("strategy") or {}).get("mainCarryId")
    for rule in rules.get("hero_carry_strategies") or []:
        champ_id = rule.get("champion_id")
        if rule.get("activation_level") != comp.get("activationLevel"):
            continue
        if champ_id not in units:
            continue
        companion_id = rule.get("companion_id")
        if companion_id and companion_id not in units:
            continue
        offensive = set(rule.get("offensive_item_ids") or [])
        build = builds_by_id.get(champ_id)
        signature_items = set(build.get("itemIds") or []) & offensive if build else set()
        if len(signature_items) >= 2 or existing_carry == champ_id:
            return rule
    return None


def set_comp_strategy(comp: dict, champ_by_id: dict[str, dict], rules: dict | None = None) -> None:
    activation = comp["activationLevel"]
    reroll_cost = activation - 4 if 5 <= activation <= 7 else None

    def is_deferred(champion_id: str, cost: int) -> bool:
        required_level = champ_by_id.get(champion_id, {}).get("unlock", {}).get("required_level", 0)
        return (reroll_cost is not None and cost >= 4) or required_level > activation

    builds = comp["builds"]
    active_builds = [b for b in builds if not is_deferred(b["championId"], b["cost"])]
    hero_rule = match_hero_carry_strategy(comp, rules or {})
    main_carry = None
    if hero_rule:
        main_carry = next((b for b in active_builds if b["championId"] == hero_rule["champion_id"]), None)
    if main_carry is None:
        main_carry = next((b for b in active_builds if b["roleLabel"] == "核心主C"), None)
    if main_carry is None:
        main_carry = next((b for b in active_builds if "坦" not in b["roleLabel"]), None)
    main_tank = next((b for b in active_builds if b is not main_carry and "坦" in b["roleLabel"]), None)
    main_carry_id = main_carry["championId"] if main_carry else None
    main_tank_id = main_tank["championId"] if main_tank else None
    reroll_targets = list(dict.fromkeys(
        b["championId"] for b in [main_carry, main_tank, *active_builds] if b and b["cost"] == reroll_cost
    ))
    unit_ids = dict.fromkeys([*comp["units"], *(b["championId"] for b in builds)])
    late_additions = [
        uid for uid in unit_ids
        if uid in champ_by_id and uid not in (main_carry_id, main_tank_id)
        and (champ_by_id[uid]["cost"] >= 5 or is_deferred(uid, champ_by_id[uid]["cost"]))
    ]
    comp["strategy"] = {
        "mainCarryId": main_carry_id,
        "mainTankId": main_tank_id,
        "rerollTargetIds": reroll_targets,
        "lateAdditionIds": late_additions,
    }
    for build in builds:
        if build is main_carry:
            build["roleLabel"] = "核心主C"
        elif build is main_tank:
            build["roleLabel"] = "核心主坦"
        elif build["championId"] in late_additions:
            build["roleLabel"] = "後期補強"
        elif "坦" in build["roleLabel"]:
            build["roleLabel"] = "副坦／核心"
        else:
            build["roleLabel"] = "副C／核心"


def main():
    current = json.loads((ROOT / "current.json").read_bytes())
    set_num = int(current["set"])
    set_code = current.get("set_code", f"TFTSet{set_num}")
    lolchess_season = current.get("lolchess_season", f"set{set_num}")
    metatft_lookup = current.get("metatft_lookup", f"{set_code}_latest_zh_tw.json")
    lolchess_urls = build_lolchess_urls(lolchess_season)
    metatft_urls = build_metatft_urls(metatft_lookup)

    catalog = json.loads((ROOT / current["catalog"]).read_bytes())
    rules = json.loads((ROOT / current["rules"]).read_bytes())
    rules["patch"] = rules.get("patch") or current["patch"]
    curated_comps = json.loads((ROOT / current["comps"]).read_bytes())["comps"]
    champ_by_id = {c["id"]: c for c in catalog["champions"]}
    item_by_id = {i["id"]: i for i in catalog["items"]}
    trait_by_id = {t["id"]: t for t in catalog["traits"]}
    craftable_components_by_item = {
        i["id"]: i["components"] for i in catalog["craftable_items"]
    }

    print(f"Fetching LoLCHESS zh-TW Set {set_num} metadata ({lolchess_season})...")
    lc_champs_raw = fetch_json(lolchess_urls["champions"])["champions"]
    lc_items_raw = fetch_json(lolchess_urls["items"])["items"]
    lc_augs_raw = fetch_json(lolchess_urls["augments"])["augments"]
    lc_traits_raw = fetch_json(lolchess_urls["traits"])["traits"]

    lc_trait_name_by_key = {t["key"]: t["name"] for t in lc_traits_raw}
    lc_champ_by_ingame = {c["ingameKey"]: c for c in lc_champs_raw if c.get("ingameKey")}
    lc_item_by_ingame = {i["ingameKey"]: i for i in lc_items_raw if i.get("ingameKey")}

    print(f"Fetching MetaTFT {set_code} lookup (Team Planner hex codes) & live ranked statistics...")
    mt_lookup = fetch_json(metatft_urls["lookup"])
    hex_code_by_id = {
        u["apiName"]: u["code"]
        for u in mt_lookup.get("units", [])
        if u.get("apiName") in champ_by_id and u.get("code")
    }
    role_by_id = {
        u["apiName"]: u.get("role", "")
        for u in mt_lookup.get("units", [])
        if u.get("apiName") in champ_by_id
    }

    mt_units = fetch_json(metatft_urls["units"])["results"]
    mt_items = fetch_json(metatft_urls["items"])["results"]
    mt_traits = fetch_json(metatft_urls["traits"])["results"]
    mt_comps_data = fetch_json(metatft_urls["comps_data"])["results"]["data"]
    mt_comps_stats = fetch_json(metatft_urls["comps_stats"])["results"]

    total_games_row = next((r for r in mt_comps_stats if r.get("cluster") == ""), None)
    total_boards = int(total_games_row["places"][0]) if total_games_row and total_games_row.get("places") else 1

    # 1. Champions stats merged with LoLCHESS traits/recommended items + Team Planner hex code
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
            "plannerCode": hex_code_by_id.get(uid, ""),
            "role": role_by_id.get(uid, lc.get("role", "")),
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

    # 4. Augments metadata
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

    # 5. Live Meta Comps (top 25 ranked clusters with Team Planner Code, Activation Window, Carries vs Support)
    stats_by_cluster = {str(r["cluster"]): r for r in mt_comps_stats if r.get("cluster")}
    live_comps = []
    cluster_details = mt_comps_data.get("cluster_details", {})
    for cid, details in cluster_details.items():
        stat_row = stats_by_cluster.get(str(cid))
        if not stat_row or not stat_row.get("places"):
            continue
        metrics = compute_place_metrics(stat_row["places"], total_boards)
        if metrics["games"] < 3000:
            continue

        unit_ids = [u.strip() for u in (details.get("units_string") or "").split(",") if u.strip() and u.strip() in champ_by_id]
        unit_names = [champ_by_id[u]["name"] for u in unit_ids]
        name_parts = []
        for token in details.get("name", [])[:2]:
            tname = token.get("name", "")
            if token.get("type") == "trait":
                name_parts.append(trait_by_id.get(tname, {}).get("name", tname))
            elif token.get("type") == "unit":
                name_parts.append(champ_by_id.get(tname, {}).get("name", tname))
        comp_name = " ".join(name_parts) if name_parts else " / ".join(unit_names[:2])

        builds = []
        comp_component_counts: dict[str, int] = {}
        seen_build_units = set()
        for b in (details.get("builds") or [])[:5]:
            b_unit = b.get("unit", "")
            b_item_ids = [x for x in (b.get("buildName") or []) if x in item_by_id]
            b_items = [item_by_id[x]["name"] for x in b_item_ids]
            if b_unit in champ_by_id and b_items and b_unit not in seen_build_units:
                seen_build_units.add(b_unit)
                for iid in b_item_ids:
                    for comp_id in craftable_components_by_item.get(iid, []):
                        comp_component_counts[comp_id] = comp_component_counts.get(comp_id, 0) + 1
                role_tag = role_by_id.get(b_unit, "")
                is_tank = "tank" in role_tag.lower()
                builds.append({
                    "championId": b_unit,
                    "championName": champ_by_id[b_unit]["name"],
                    "cost": champ_by_id[b_unit]["cost"],
                    "roleLabel": "核心主坦" if is_tank else ("核心主C" if len(builds) == 0 else "副C／核心"),
                    "itemIds": b_item_ids,
                    "items": b_items,
                    "avgPlace": round(float(b.get("avg", 4.5)), 2),
                })

        # Ensure first non-tank build is marked 核心主C if tank appeared first
        if builds and builds[0]["roleLabel"] == "核心主坦":
            for b in builds[1:]:
                if b["roleLabel"] != "核心主坦":
                    b["roleLabel"] = "核心主C"
                    break

        core_carry_ids = {b["championId"] for b in builds[:3]}
        support_units = [
            {
                "championId": uid,
                "name": champ_by_id[uid]["name"],
                "cost": champ_by_id[uid]["cost"],
                "unlockable": champ_by_id[uid]["unlockable"],
            }
            for uid in unit_ids
            if uid not in core_carry_ids
        ]

        key_components = [
            cid_comp for cid_comp, _ in sorted(comp_component_counts.items(), key=lambda x: -x[1])[:5]
        ]

        levelling = details.get("levelling", "Standard")
        activation = infer_activation_profile(levelling, rules)
        team_code = generate_team_code(unit_ids, hex_code_by_id, set_code)

        comp = {
            "id": f"cluster_{cid}",
            "name": comp_name,
            "levelling": levelling,
            "teamCode": team_code,
            "units": unit_ids,
            "unitNames": unit_names,
            "keyComponents": key_components,
            "builds": builds[:3],
            "supportUnits": support_units,
            **activation,
            **metrics,
        }
        set_comp_strategy(comp, champ_by_id, rules)
        live_comps.append(comp)

    live_comps.sort(key=lambda c: c["avgPlace"])
    live_comps = live_comps[:25]
    n_comps = len(live_comps)
    for idx, comp in enumerate(live_comps):
        pct = idx / max(1, n_comps - 1) if n_comps > 1 else 0.0
        comp["tier"] = "S" if pct <= 0.2 else "A" if pct <= 0.55 else "B" if pct <= 0.85 else "C"

    output = {
        "set": set_num,
        "patch": current.get("live_patch", current["patch"]),
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalBoardsAnalyzed": total_boards,
        "sources": {
            "rankedStats": "MetaTFT Live Ranked API (queue 1100, current patch)",
            "zhTwMetadata": f"LoLCHESS.GG (tft.dakgg.io) Set {set_num} zh-TW API",
            "teamPlannerCodes": f"Official Riot {set_code} 12-bit hex planner codes ({len(hex_code_by_id)}/{len(champ_by_id)} champions)",
            "augmentStatsNote": "Riot Games 已於公開對戰 API 停用單獨增幅勝率統計，因此增幅顯示官方銀/金/稜鏡分級、效果說明與推薦標記（不虛構假勝率）。",
        },
        "teamPlannerCodes": hex_code_by_id,
        "champions": champions,
        "items": items,
        "traits": traits,
        "augments": augments,
        "liveComps": live_comps,
    }

    out_path = ROOT / current.get("live_stats", f"{current['patch']}-live-stats.json")
    content = json.dumps(output, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=out_path.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        tmp_path.replace(out_path)
    finally:
        tmp_path.unlink(missing_ok=True)

    print(
        f"Wrote {out_path}: {len(champions)} champions ({len(hex_code_by_id)} planner codes), "
        f"{len(items)} items, {len(live_comps)} live comps with Team Planner codes & activation windows "
        f"({total_boards:,} ranked boards analyzed)"
    )


if __name__ == "__main__":
    main()
