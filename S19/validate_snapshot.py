"""Validate the published S19 snapshot without modifying any project files."""

import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
ROUND_RE = re.compile(r"^\d+-\d+$")
REQUIRED_ACTIVATION_LEVELS = ("5", "6", "7", "8", "9")
REQUIRED_HOW_TO_PLAY_KEYS = ("early", "spike", "late", "missed")
VALID_ITEM_CATEGORIES = {"component", "completed", "emblem", "artifact"}
VALID_VARIANT_TYPES = {"standard", "emblem", "artifact", "opener"}
VALID_CONDITION_KINDS = {"emblem", "artifact", "augment", "encounter", "unlock"}


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def require(condition: bool, message: str):
    if not condition:
        raise ValueError(message)


def read_json(path: Path):
    return json.loads(path.read_bytes())


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require_references(ids, allowed: set[str], context: str):
    unknown = set(ids) - allowed
    require(not unknown, f"Unknown reference in {context}: {', '.join(sorted(map(str, unknown)))}")


def validate_rules(rules: dict, catalog: dict, guide_ids: set[str] | None = None):
    champ_by_id = {c["id"]: c for c in catalog["champions"]}
    champ_ids = set(champ_by_id)
    unlockable_ids = {c["id"] for c in catalog["champions"] if c.get("unlockable")}
    item_ids = {i["id"] for i in catalog["items"]}
    augment_ids = {a["id"] for a in catalog["augments"]}
    encounter_ids = {e["id"] for e in catalog.get("encounters", [])}

    strategies = rules.get("hero_carry_strategies")
    require(isinstance(strategies, list), "rules.hero_carry_strategies must be a list")
    seen_strategy_ids = set()
    for entry in strategies:
        require(isinstance(entry, dict), "Each hero_carry_strategies entry must be an object")
        sid = entry.get("strategy_id")
        require(
            isinstance(sid, str) and bool(sid) and sid not in seen_strategy_ids,
            f"Missing or duplicate hero_carry_strategies strategy_id: {sid}",
        )
        seen_strategy_ids.add(sid)
        context = f"rules hero_carry_strategies {sid}"
        require_references([entry.get("champion_id")], champ_ids, f"{context} champion_id")
        level = entry.get("activation_level")
        require(_is_int(level) and 1 <= level <= 10, f"Invalid activation_level in {context}: {level}")
        if "activation_levels" in entry and entry["activation_levels"] is not None:
            levels = entry["activation_levels"]
            require(
                isinstance(levels, list) and len(levels) >= 1 and all(_is_int(lv) and 1 <= lv <= 10 for lv in levels),
                f"Invalid activation_levels in {context}: {levels}",
            )
        require_references([entry.get("required_augment_id")], augment_ids, f"{context} required_augment_id")
        if entry.get("companion_id") is not None:
            require_references([entry["companion_id"]], champ_ids, f"{context} companion_id")
        offensive_items = entry.get("offensive_item_ids")
        require(
            isinstance(offensive_items, list) and len(offensive_items) >= 1,
            f"offensive_item_ids must be a non-empty list in {context}",
        )
        require_references(offensive_items, item_ids, f"{context} offensive_item_ids")

    variants = rules.get("comp_variants")
    require(isinstance(variants, list), "rules.comp_variants must be a list")
    for entry in variants:
        require(isinstance(entry, dict), "Each comp_variants entry must be an object")
        sid = entry.get("strategy_id")
        require(
            isinstance(sid, str) and bool(sid.strip()) and sid not in seen_strategy_ids,
            f"Missing or duplicate comp_variants strategy_id: {sid}",
        )
        seen_strategy_ids.add(sid)
        context = f"rules comp_variants {sid}"
        for field in ("family_id", "label_zh_tw", "source", "applicable_patch"):
            require(
                isinstance(entry.get(field), str) and bool(entry[field].strip()),
                f"Missing or empty {field} in {context}",
            )
        vtype = entry.get("variant_type")
        require(vtype in VALID_VARIANT_TYPES, f"Invalid variant_type in {context}: {vtype}")

        matcher = entry.get("matcher")
        require(isinstance(matcher, dict), f"Missing matcher object in {context}")
        has_matcher_criterion = False
        if "activation_levels" in matcher and matcher["activation_levels"] is not None:
            levels = matcher["activation_levels"]
            require(
                isinstance(levels, list) and len(levels) >= 1 and all(_is_int(lv) and 1 <= lv <= 10 for lv in levels),
                f"Invalid matcher.activation_levels in {context}: {levels}",
            )
            has_matcher_criterion = True
        for unit_field in ("required_unit_ids", "excluded_unit_ids", "main_carry_ids"):
            if unit_field in matcher and matcher[unit_field] is not None:
                unit_list = matcher[unit_field]
                require(isinstance(unit_list, list) and len(unit_list) >= 1, f"{unit_field} must be a non-empty list in {context}")
                require_references(unit_list, champ_ids, f"{context} matcher.{unit_field}")
                has_matcher_criterion = True
        if "guide_ids" in matcher and matcher["guide_ids"] is not None:
            gids = matcher["guide_ids"]
            require(
                isinstance(gids, list) and len(gids) >= 1 and all(isinstance(g, str) and bool(g.strip()) for g in gids),
                f"Invalid matcher.guide_ids in {context}: {gids}",
            )
            if guide_ids is not None:
                require_references(gids, guide_ids, f"{context} matcher.guide_ids")
            has_matcher_criterion = True
        require(has_matcher_criterion, f"matcher must define at least one criterion in {context}")

        conditions = entry.get("conditions")
        require(isinstance(conditions, dict), f"Missing conditions object in {context}")
        for clause_group in ("required", "preferred", "exclusive"):
            if clause_group in conditions and conditions[clause_group] is not None:
                clauses = conditions[clause_group]
                require(isinstance(clauses, list), f"conditions.{clause_group} must be a list in {context}")
                for clause in clauses:
                    require(isinstance(clause, dict), f"Each conditions.{clause_group} clause must be an object in {context}")
                    kind = clause.get("kind")
                    require(kind in VALID_CONDITION_KINDS, f"Invalid condition kind in {context}: {kind}")
                    cid = clause.get("id")
                    clause_ctx = f"{context} conditions.{clause_group} {kind}"
                    if kind in ("emblem", "artifact"):
                        require_references([cid], item_ids, clause_ctx)
                    elif kind == "augment":
                        require_references([cid], augment_ids, clause_ctx)
                    elif kind == "encounter":
                        require_references([cid], encounter_ids, clause_ctx)
                    elif kind == "unlock":
                        require_references([cid], unlockable_ids, clause_ctx)
                    min_count = clause.get("min_count")
                    if min_count is not None:
                        require(_is_int(min_count) and min_count >= 1, f"Invalid min_count in {clause_ctx}: {min_count}")
                    max_useful = clause.get("max_useful_count")
                    if max_useful is not None:
                        require(_is_int(max_useful) and max_useful >= 1, f"Invalid max_useful_count in {clause_ctx}: {max_useful}")
                        if min_count is not None:
                            require(max_useful >= min_count, f"max_useful_count < min_count in {clause_ctx}")
                    holders = clause.get("recommended_holder_ids")
                    if holders is not None:
                        require(isinstance(holders, list) and len(holders) >= 1, f"Invalid recommended_holder_ids in {clause_ctx}")
                        require_references(holders, champ_ids, f"{clause_ctx} recommended_holder_ids")
                    for bonus_field in ("score_bonus", "holder_match_bonus"):
                        if bonus_field in clause and clause[bonus_field] is not None:
                            require(_is_number(clause[bonus_field]), f"Invalid {bonus_field} in {clause_ctx}")
                    require(
                        isinstance(clause.get("reason_zh_tw"), str) and bool(clause["reason_zh_tw"].strip()),
                        f"Missing reason_zh_tw in {clause_ctx}",
                    )
        if "alternatives" in conditions and conditions["alternatives"] is not None:
            alts = conditions["alternatives"]
            require(isinstance(alts, list), f"conditions.alternatives must be a list in {context}")
            for alt in alts:
                require(isinstance(alt, dict), f"Each conditions.alternatives entry must be an object in {context}")
                for field in ("label_zh_tw", "reason_zh_tw"):
                    require(
                        isinstance(alt.get(field), str) and bool(alt[field].strip()),
                        f"Missing {field} in {context} conditions.alternatives",
                    )
                if alt.get("item_ids") is not None:
                    require(isinstance(alt["item_ids"], list), f"Invalid item_ids in {context} conditions.alternatives")
                    require_references(alt["item_ids"], item_ids, f"{context} conditions.alternatives item_ids")
                if alt.get("holder_ids") is not None:
                    require(isinstance(alt["holder_ids"], list), f"Invalid holder_ids in {context} conditions.alternatives")
                    require_references(alt["holder_ids"], champ_ids, f"{context} conditions.alternatives holder_ids")

        if "build_overrides" in entry and entry["build_overrides"] is not None:
            overrides = entry["build_overrides"]
            require(isinstance(overrides, list), f"build_overrides must be a list in {context}")
            for ov in overrides:
                require(isinstance(ov, dict), f"Each build_overrides entry must be an object in {context}")
                require_references([ov.get("champion_id")], champ_ids, f"{context} build_overrides champion_id")
                require_references([ov.get("replace_item_id")], item_ids, f"{context} build_overrides replace_item_id")
                require_references([ov.get("with_item_id")], item_ids, f"{context} build_overrides with_item_id")
                if ov.get("when_owned_lt") is not None:
                    require(
                        _is_int(ov["when_owned_lt"]) and ov["when_owned_lt"] >= 1,
                        f"Invalid when_owned_lt in {context} build_overrides",
                    )
                if ov.get("when_has_item_id") is not None:
                    require_references([ov["when_has_item_id"]], item_ids, f"{context} build_overrides when_has_item_id")
                if ov.get("when_not_assigned_holder_of") is not None:
                    require_references(
                        [ov["when_not_assigned_holder_of"]],
                        item_ids,
                        f"{context} build_overrides when_not_assigned_holder_of",
                    )

    unlock_rules = rules.get("unlock_rules")
    require(isinstance(unlock_rules, dict), "rules.unlock_rules must be an object")
    deadlines = unlock_rules.get("deadlines")
    require(isinstance(deadlines, list), "rules.unlock_rules.deadlines must be a list")
    for entry in deadlines:
        require(isinstance(entry, dict), "Each unlock_rules deadline must be an object")
        cid = entry.get("champion_id")
        require_references([cid], unlockable_ids, "rules unlock_rules deadlines champion_id")
        cond_name = entry.get("condition_name")
        require(
            isinstance(cond_name, str) and bool(cond_name),
            f"Invalid condition_name in unlock_rules deadline for {cid}",
        )
        champ_cond_names = {
            c.get("name") for c in champ_by_id[cid].get("unlock", {}).get("conditions", [])
        }
        require(
            cond_name in champ_cond_names,
            f"Unknown reference in rules unlock_rules deadlines condition_name: {cond_name}",
        )
        before_round = entry.get("before_round")
        require(
            isinstance(before_round, str) and bool(ROUND_RE.match(before_round)),
            f"Invalid before_round in unlock_rules deadline for {cid}: {before_round}",
        )
        for field in ("label_zh_tw", "reminder_zh_tw"):
            require(
                isinstance(entry.get(field), str) and bool(entry[field].strip()),
                f"Missing {field} in unlock_rules deadline for {cid}",
            )

    exclusive_pairs = unlock_rules.get("exclusive_pairs")
    require(isinstance(exclusive_pairs, list), "rules.unlock_rules.exclusive_pairs must be a list")
    for entry in exclusive_pairs:
        require(isinstance(entry, dict), "Each unlock_rules exclusive_pairs entry must be an object")
        pair_ids = entry.get("champion_ids")
        require(
            isinstance(pair_ids, list) and len(pair_ids) == 2 and pair_ids[0] != pair_ids[1],
            f"unlock_rules exclusive_pairs champion_ids must have 2 distinct IDs: {pair_ids}",
        )
        require_references(pair_ids, unlockable_ids, "rules unlock_rules exclusive_pairs champion_ids")
        prefixes = entry.get("display_prefixes", {})
        require(isinstance(prefixes, dict), "unlock_rules exclusive_pairs display_prefixes must be an object")
        require_references(prefixes.keys(), set(pair_ids), "rules unlock_rules exclusive_pairs display_prefixes")
        for key, value in prefixes.items():
            require(isinstance(value, str), f"Invalid display prefix for {key}")

    profiles = rules.get("activation_profiles")
    require(isinstance(profiles, dict), "rules.activation_profiles must be an object")
    missing_levels = set(REQUIRED_ACTIVATION_LEVELS) - set(profiles.keys())
    require(not missing_levels, f"Missing activation_profiles levels: {', '.join(sorted(missing_levels))}")
    for key, profile in profiles.items():
        require(isinstance(profile, dict), f"activation_profiles[{key}] must be an object")
        act_lv = profile.get("activation_level")
        max_lv = profile.get("max_viable_level")
        require(
            _is_int(act_lv) and str(act_lv) == key and 1 <= act_lv <= 10,
            f"Invalid activation_level in activation_profiles[{key}]: {act_lv}",
        )
        require(
            _is_int(max_lv) and act_lv <= max_lv <= 10,
            f"Invalid max_viable_level in activation_profiles[{key}]: {max_lv}",
        )
        for field in ("label", "stage"):
            require(
                isinstance(profile.get(field), str) and bool(profile[field].strip()),
                f"Missing {field} in activation_profiles[{key}]",
            )
        how_to_play = profile.get("how_to_play")
        require(isinstance(how_to_play, dict), f"Missing how_to_play in activation_profiles[{key}]")
        for phase in REQUIRED_HOW_TO_PLAY_KEYS:
            require(
                isinstance(how_to_play.get(phase), str) and bool(how_to_play[phase].strip()),
                f"Missing how_to_play.{phase} in activation_profiles[{key}]",
            )


def validate_live_stats(live_stats: dict, current: dict, catalog: dict):
    require(live_stats.get("set") == current["set"], "live_stats set mismatch")
    require(
        live_stats.get("patch") == current["live_patch"],
        f"live_stats patch mismatch: expected {current['live_patch']}, got {live_stats.get('patch')}",
    )
    require(len(live_stats.get("liveComps", [])) >= 5, "Expected at least 5 live comps")

    champ_ids = {entry["id"] for entry in catalog["champions"]}
    item_ids = {entry["id"] for entry in catalog["items"]}
    component_ids = {entry["id"] for entry in catalog["components"]}
    trait_ids = {entry["id"] for entry in catalog["traits"]}

    for group in ("champions", "items", "traits", "augments"):
        for entry_id, entry in live_stats[group].items():
            require(entry_id == entry.get("id"), f"live_stats {group} key/ID mismatch: {entry_id}")
    require_references(live_stats["champions"], champ_ids, "live_stats champions")
    require_references(live_stats["items"], item_ids, "live_stats items")
    require_references((trait["traitId"] for trait in live_stats["traits"].values()), trait_ids, "live_stats traits")
    require_references(live_stats.get("teamPlannerCodes", {}), champ_ids, "live_stats teamPlannerCodes")

    comp_ids = set()
    for comp in live_stats["liveComps"]:
        comp_id = comp["id"]
        require(bool(comp_id) and comp_id not in comp_ids, f"Missing or duplicate live comp ID: {comp_id}")
        comp_ids.add(comp_id)
        context = f"live comp {comp_id}"
        require_references(comp["units"], champ_ids, f"{context} units")
        require_references(comp["keyComponents"], component_ids, f"{context} keyComponents")
        require_references((unit["championId"] for unit in comp["supportUnits"]), champ_ids, f"{context} supportUnits")
        for build in comp["builds"]:
            require_references([build["championId"]], champ_ids, f"{context} builds")
            require_references(build["itemIds"], item_ids, f"{context} build itemIds")
        if "strategy" in comp:
            strategy = comp["strategy"]
            strategy_units = set(comp["units"]) | {build["championId"] for build in comp["builds"]}
            for role in ("mainCarryId", "mainTankId"):
                if strategy[role] is not None:
                    require_references([strategy[role]], strategy_units, f"{context} strategy {role}")
            for role in ("rerollTargetIds", "lateAdditionIds"):
                require_references(strategy[role], strategy_units, f"{context} strategy {role}")


def main():
    current = read_json(ROOT / "current.json")
    for key in (
        "set_code", "lolchess_season", "metatft_lookup", "data_dragon_build",
        "live_patch", "live_stats", "fingerprints", "pack_version",
    ):
        require(bool(current.get(key)), f"Missing manifest key in current.json: {key}")
    rules = read_json(ROOT / current["rules"])
    catalog = read_json(ROOT / current["catalog"])
    comps = read_json(ROOT / current["comps"])
    manifest_path = ROOT / current["source_manifest"]
    manifest = read_json(manifest_path)

    for doc in (rules, catalog, comps, manifest):
        require(
            (doc["set"], doc["patch"]) == (current["set"], current["patch"]),
            "Snapshot set/patch mismatch",
        )

    required_hashes = {
        current["rules"],
        current["catalog"],
        current["comps"],
        current["source_manifest"],
        current["live_stats"],
        current["fingerprints"],
    }
    if current.get("vision_config"):
        required_hashes.add(current["vision_config"])
    require(required_hashes <= current["sha256"].keys(), "Missing published hash in current.json")
    for rel_path, expected in current["sha256"].items():
        actual = sha256(ROOT / rel_path)
        require(actual == expected, f"Published hash mismatch: {rel_path}")

    for filename, source in manifest["sources"].items():
        raw_path = manifest_path.parent / filename
        require(
            sha256(raw_path) == source["sha256"] and raw_path.stat().st_size == source["bytes"],
            f"Raw source mismatch: {filename}",
        )
        require(
            catalog["sources"][filename] == source,
            f"Catalog provenance mismatch: {filename}",
        )

    # Validate IDs & cross-references
    champ_ids = {c["id"] for c in catalog["champions"]}
    require(len(champ_ids) == len(catalog["champions"]) and len(champ_ids) >= 50, "Invalid champion list")
    unlockable_ids = {c["id"] for c in catalog["champions"] if c["unlockable"]}
    if current["patch"] == "19.1":
        require(len(champ_ids) == 94, "Expected 94 unique S19 19.1 champions")
        require(len(unlockable_ids) == 32, "Expected 32 unlockable champions in 19.1")
        require(rules["experience"]["xp_to_next_level"]["7"] == 60, "Patch 19.1 Lv7->8 XP must be 60")

    item_ids = {i["id"] for i in catalog["items"]}
    comp_ids = {c["id"] for c in catalog["components"]}
    require(len(comp_ids) == 8 and comp_ids <= item_ids, "Invalid base components")
    require(len(catalog["craftable_items"]) == 36, "Expected 36 craftable items")
    for recipe in catalog["craftable_items"]:
        require(recipe["id"] in item_ids, f"Unknown recipe item: {recipe['id']}")
        require(set(recipe["components"]) <= comp_ids, f"Unknown recipe component in {recipe['id']}")

    require(
        all(sum(odds) == 100 for odds in rules["shop"]["slot_odds_percent_by_level"].values()),
        "Shop odds must sum to 100",
    )

    # Validate externalized economy benchmarks if present
    econ = rules.get("economy_benchmarks")
    if econ:
        rounds = econ.get("rounds", [])
        require(len(rounds) >= 6, "Expected at least 6 round economy benchmarks")
        for r in rounds:
            require(
                0 <= r["p25"] < r["p50"] < r["p75"] < r["p90"],
                f"Invalid economy benchmark percentiles for round {r.get('round')}",
            )

    guide_ids = {c["id"] for c in comps["comps"]}
    validate_rules(rules, catalog, guide_ids)

    # Validate hot-reloadable live_stats & fingerprints artifacts
    live_stats = read_json(ROOT / current["live_stats"])
    validate_live_stats(live_stats, current, catalog)
    fingerprints = read_json(ROOT / current["fingerprints"])
    require(fingerprints.get("set") == current["set"], "fingerprints set mismatch")
    require(fingerprints.get("patch") == current["patch"], "fingerprints patch mismatch")
    require(len(fingerprints.get("champions", {})) >= 50, "Expected champion visual fingerprints")
    for group in ("champions", "champions_mobile", "champions_mobile_alt"):
        require_references(fingerprints.get(group, {}), champ_ids, f"fingerprints {group}")
    # Fingerprints use Riot IDs. LoLCHESS live augment metadata has a separate inventory.
    require_references(fingerprints["augments"], {entry["id"] for entry in catalog["augments"]}, "fingerprints augments")
    require_references(fingerprints["items"], item_ids, "fingerprints items")
    item_dims = fingerprints["dims"].get("items")
    require(
        isinstance(item_dims, list) and len(item_dims) == 2 and all(_is_int(v) and v > 0 for v in item_dims),
        f"Invalid item fingerprint grid: {item_dims}",
    )
    expected_item_vec_len = item_dims[0] * item_dims[1] * 3
    require(
        all(isinstance(vector, list) and len(vector) == expected_item_vec_len for vector in fingerprints["items"].values()),
        "Invalid item RGB vector length",
    )
    craftable_ids = {recipe["id"] for recipe in catalog["craftable_items"]}
    item_by_id = {entry["id"]: entry for entry in catalog["items"]}
    item_categories = fingerprints.get("item_categories")
    require(isinstance(item_categories, dict), "fingerprints.item_categories must be an object")
    require(
        set(item_categories.keys()) == set(fingerprints["items"].keys()),
        "fingerprints.item_categories keys must match fingerprints.items keys",
    )
    invalid_categories = sorted({str(cat) for cat in item_categories.values() if cat not in VALID_ITEM_CATEGORIES})
    require(not invalid_categories, f"Invalid item_categories values: {', '.join(invalid_categories)}")
    require(
        all(item_categories.get(cid) == "component" for cid in comp_ids),
        "All base components must be tagged as component in fingerprints.item_categories",
    )
    require(
        all(item_categories.get(cid) == "completed" for cid in craftable_ids),
        "All craftable items must be tagged as completed in fingerprints.item_categories",
    )
    for item_id, category in item_categories.items():
        if category == "component":
            require(item_id in comp_ids, f"Non-component item tagged as component: {item_id}")
        elif category == "completed":
            require(item_id in craftable_ids, f"Non-craftable item tagged as completed: {item_id}")
        elif category == "emblem":
            entry = item_by_id[item_id]
            require(
                "emblem" in item_id.lower() or "徽章" in entry.get("name", ""),
                f"Non-emblem item tagged as emblem: {item_id}",
            )
        elif category == "artifact":
            require("artifact" in item_id.lower(), f"Non-artifact item tagged as artifact: {item_id}")
    emblem_count = sum(1 for cat in item_categories.values() if cat == "emblem")
    artifact_count = sum(1 for cat in item_categories.values() if cat == "artifact")
    require(emblem_count >= 1, "Expected at least 1 emblem visual fingerprint")
    require(artifact_count >= 1, "Expected at least 1 artifact visual fingerprint")
    if current["patch"] == "19.1":
        require(emblem_count >= 15, f"Expected at least 15 S19 19.1 emblem fingerprints, got {emblem_count}")
        require(artifact_count >= 25, f"Expected at least 25 S19 19.1 artifact fingerprints, got {artifact_count}")
    mobile_alt = fingerprints.get("champions_mobile_alt", {})
    require(fingerprints["dims"].get("champions_mobile_alt") == [10, 8], "Invalid alternate mobile fingerprint grid")
    require(len(mobile_alt) >= 93 and "DA_Ziggs19" in mobile_alt, "Missing alternate mobile portraits")
    require(all(len(vector) == 10 * 8 * 3 for vector in mobile_alt.values()), "Invalid alternate mobile RGB vector")
    if current.get("vision_config"):
        vcfg = read_json(ROOT / current["vision_config"])
        require(len(vcfg.get("desktop_16x9", {}).get("shopSlots", [])) == 5, "vision_config desktop_16x9 must have 5 shopSlots")
        require(len(vcfg.get("android_landscape", {}).get("shopSlots", [])) == 5, "vision_config android_landscape must have 5 shopSlots")
        for layout in ("desktop_16x9", "android_landscape"):
            require(len(vcfg[layout].get("benchSlots", [])) == 9, f"vision_config {layout} must have 9 benchSlots")
        text_box = vcfg["android_landscape"].get("traitTextBox", {})
        require(text_box.get("anchor") == "left" and text_box.get("w", 0) > 0 and text_box.get("h", 0) > 0,
                "vision_config android_landscape must have a left-anchored traitTextBox")

    aug_by_id = {a["id"]: a for a in catalog["augments"]}
    aug_ids = set(aug_by_id)
    aug_names = {a["name"] for a in catalog["augments"]}
    for comp in comps["comps"]:
        require(set(comp["key_components"]) <= comp_ids, f"Unknown component in comp {comp['id']}")
        require(set(comp["core_units"]) <= champ_ids, f"Unknown champion in comp {comp['id']}")
        require(
            set(comp["unlock_targets"]) <= unlockable_ids,
            f"Non-unlockable or unknown champion in unlock_targets of {comp['id']}",
        )
        for role_list in (comp["carries"], comp["tanks"]):
            for unit in role_list:
                require(unit["champion_id"] in champ_ids, f"Unknown carry/tank ID in {comp['id']}")
        rec_aug_ids = comp.get("recommended_augment_ids")
        require(
            isinstance(rec_aug_ids, list) and len(rec_aug_ids) >= 1 and len(set(rec_aug_ids)) == len(rec_aug_ids),
            f"recommended_augment_ids must be a non-empty unique list in comp {comp['id']}",
        )
        require_references(rec_aug_ids, aug_ids, f"comp {comp['id']} recommended_augment_ids")
        rec_augs = comp.get("recommended_augments")
        require(
            isinstance(rec_augs, list) and len(rec_augs) >= 1,
            f"recommended_augments must be a non-empty list in comp {comp['id']}",
        )
        require_references(rec_augs, aug_names, f"comp {comp['id']} recommended_augments")
        expected_aug_names = [aug_by_id[aid]["name"] for aid in rec_aug_ids]
        require(
            set(rec_augs) == set(expected_aug_names),
            f"recommended_augments out of sync with recommended_augment_ids in comp {comp['id']}",
        )
        if "recommended_augment_notes" in comp and comp["recommended_augment_notes"] is not None:
            notes = comp["recommended_augment_notes"]
            require(isinstance(notes, dict), f"recommended_augment_notes must be an object in comp {comp['id']}")
            require_references(notes.keys(), set(rec_aug_ids), f"comp {comp['id']} recommended_augment_notes")
            for aug_id, note in notes.items():
                require(
                    isinstance(note, str) and bool(note.strip()),
                    f"Empty note for {aug_id} in comp {comp['id']} recommended_augment_notes",
                )

    # Offline byte-identical rebuild verification
    with tempfile.TemporaryDirectory(prefix="tft-s19-validate-") as tmp_dir:
        out_path = Path(tmp_dir) / "catalog.json"
        cmd = [
            sys.executable,
            str(ROOT / "build_catalog.py"),
            "--patch",
            current["patch"],
            "--build",
            catalog["data_dragon_build"],
            "--source-dir",
            str(manifest_path.parent),
            "--output",
            str(out_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        require(
            out_path.read_bytes() == (ROOT / current["catalog"]).read_bytes(),
            "Offline S19 catalog rebuild differs from published file",
        )

    print(
        f"PASS S{current['set']} {current['patch']} ({current['title_zh_tw']}, pack {current['pack_version']}): "
        f"hashes, {len(champ_ids)} champions ({len(unlockable_ids)} unlockables), 36 recipes, "
        f"{len(live_stats['liveComps'])} live comps, {len(fingerprints['champions'])} fingerprints, and offline rebuild verified"
    )


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
