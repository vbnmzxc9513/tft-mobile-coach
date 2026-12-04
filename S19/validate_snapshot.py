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


def main():
    current = read_json(ROOT / "current.json")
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
    }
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
    require(len(champ_ids) == len(catalog["champions"]) == 94, "Expected 94 unique S19 champions")
    unlockable_ids = {c["id"] for c in catalog["champions"] if c["unlockable"]}
    require(len(unlockable_ids) == 32, "Expected 32 unlockable champions")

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
    require(rules["experience"]["xp_to_next_level"]["7"] == 60, "Patch 19.1 Lv7->8 XP must be 60")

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
        f"PASS S{current['set']} {current['patch']} ({current['title_zh_tw']}): "
        f"hashes, 94 champions (32 unlockables), 36 recipes, {len(comps['comps'])} starter comps, and offline rebuild verified"
    )


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
