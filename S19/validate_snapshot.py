"""Validate the published S19 snapshot without modifying any project files."""

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent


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
