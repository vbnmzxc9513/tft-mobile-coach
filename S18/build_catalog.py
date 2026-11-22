"""Rebuild a versioned S18 zh-TW lookup; validate before replacing the output."""

import argparse
import hashlib
import json
import subprocess
import tempfile
from collections import Counter
from pathlib import Path


DATA_DRAGON_BUILD = "16.23.1"
PATCH = "18.7"
CDRAGON_VERSION = "16.23"


def source_urls(build, cdragon_version):
    base = f"https://ddragon.leagueoflegends.com/cdn/{build}/data/zh_TW"
    return {
        **{name: f"{base}/{name}" for name in (
            "tft-champion.json", "tft-trait.json", "tft-item.json", "tft-augments.json"
        )},
        "cdragon-zh_tw.json": f"https://raw.communitydragon.org/{cdragon_version}/cdragon/tft/zh_tw.json",
    }
WISP_TAG = "{5b609ae2}"
LUX_BASE_ID = "DA_Lux18_Base"


def load_sources(source_dir, build=DATA_DRAGON_BUILD, cdragon_version=CDRAGON_VERSION):
    documents = {}
    provenance = {}
    for filename, url in source_urls(build, cdragon_version).items():
        if source_dir is None:
            raw = subprocess.run(
                ["curl.exe", "--fail", "--silent", "--show-error", "--location", "--max-time", "60", url],
                check=True,
                stdout=subprocess.PIPE,
            ).stdout
        else:
            raw = (source_dir / filename).read_bytes()
        document = json.loads(raw)
        if filename.startswith("tft-") and document["version"] != build:
            raise ValueError(f"Unexpected Data Dragon build in {filename}")
        documents[filename] = document
        provenance[filename] = {"url": url, "sha256": hashlib.sha256(raw).hexdigest()}
    return documents, provenance


def build_catalog(documents, provenance, patch=PATCH, build=DATA_DRAGON_BUILD):
    game = documents["cdragon-zh_tw.json"]
    set_data, = (
        entry for entry in game["setData"]
        if entry["number"] == 18 and entry["mutator"] == "TFTSet18"
    )
    trait_labels = documents["tft-trait.json"]["data"]
    traits = [
        {
            "id": trait["apiName"],
            "name": trait_labels[trait["apiName"]]["name"],
            "breakpoints": sorted(effect["minUnits"] for effect in trait["effects"]),
        }
        for trait in set_data["traits"]
    ]
    trait_ids_by_name = {trait["name"]: trait["id"] for trait in traits}

    shop_units = documents["tft-champion.json"]["data"]
    units_by_id = {unit["apiName"]: unit for unit in set_data["champions"]}
    champions, lux_forms = [], []
    for path, unit in shop_units.items():
        if "/TFTSet18/Shop/" not in path:
            continue
        details = units_by_id[unit["id"]]
        if unit["cost"] != details["cost"]:
            raise ValueError(f"Sources disagree on the cost of {unit['id']}")
        row = {
            "id": unit["id"],
            "name": unit["name"],
            "cost": unit["cost"],
            "trait_ids": [trait_ids_by_name[name] for name in details["traits"]],
        }
        if unit["name"].startswith("拉克絲("):
            lux_forms.append({**row, "base_champion_id": LUX_BASE_ID})
        else:
            champions.append(row)

    items_by_id = {item["apiName"]: item for item in game["items"]}
    items = [
        {
            "id": item["id"],
            "name": item["name"],
            "component_ids": items_by_id[item["id"]]["composition"],
        }
        for path, item in documents["tft-item.json"]["data"].items()
        if path.startswith("TFTSet18/")
    ]
    augments_by_id = {
        item["id"]: item for item in documents["tft-augments.json"]["data"].values()
    }
    augment_candidates = [
        {"id": item_id, "name": augments_by_id.get(item_id, items_by_id[item_id])["name"]}
        for item_id in set_data["augments"]
        if items_by_id[item_id]["isAugment"]
    ]
    wisp_candidates = [
        {"id": item_id, "name": items_by_id[item_id]["name"]}
        for item_id in set_data["items"]
        if WISP_TAG in items_by_id[item_id]["tags"]
    ]

    if Counter(unit["cost"] for unit in champions) != {1: 14, 2: 13, 3: 14, 4: 14, 5: 10}:
        raise ValueError("Unexpected S18 base shop roster")
    if len(lux_forms) != 9 or LUX_BASE_ID not in {unit["id"] for unit in champions}:
        raise ValueError("Unexpected S18 Lux roster")
    if len(traits) != 36 or len(augment_candidates) != 594 or len(wisp_candidates) != 349:
        raise ValueError("Unexpected S18 trait, augment or wisp coverage")
    if len(items) != 156:
        raise ValueError("Unexpected S18 item catalog coverage")
    item_ids = {item["id"] for item in items}
    missing_components = {component for item in items for component in item["component_ids"]} - item_ids
    if missing_components:
        raise ValueError(f"Unknown component IDs: {sorted(missing_components)}")

    return {
        "set": 18,
        "patch": patch,
        "locale": "zh-TW",
        "data_dragon_build": build,
        "sources": provenance,
        "scope": {
            "augments": "Client candidates, including disabled or conditional entries.",
            "wisps": "Client candidates, including regular and upgraded variants.",
            "items": "S18-specific Data Dragon entries, including special items.",
        },
        "champions": sorted(champions, key=lambda unit: (unit["cost"], unit["id"])),
        "lux_forms": sorted(lux_forms, key=lambda unit: unit["id"]),
        "traits": sorted(traits, key=lambda trait: trait["id"]),
        "items": sorted(items, key=lambda item: item["id"]),
        "augment_candidates": sorted(augment_candidates, key=lambda item: item["id"]),
        "wisp_candidates": sorted(wisp_candidates, key=lambda item: item["id"]),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--patch", default=PATCH)
    parser.add_argument("--build", default=DATA_DRAGON_BUILD)
    parser.add_argument("--cdragon-version", default=CDRAGON_VERSION)
    parser.add_argument("--overrides", type=Path, help="Reviewed patch corrections; defaults to <patch>-overrides.json if present.")
    parser.add_argument("--changes", type=Path, help="Reviewed announcement deltas; defaults to <patch>-changes.json if present.")
    parser.add_argument("--source-dir", type=Path, help="Reuse the five downloaded source files.")
    parser.add_argument(
        "--output",
        type=Path,
    )
    args = parser.parse_args()
    if args.output is None:
        args.output = Path(__file__).with_name(f"{args.patch}-catalog.json")
    catalog = build_catalog(
        *load_sources(args.source_dir, args.build, args.cdragon_version),
        patch=args.patch, build=args.build,
    )
    override_path = args.overrides or Path(__file__).with_name(f"{args.patch}-overrides.json")
    if override_path.exists():
        raw = override_path.read_bytes()
        overrides = json.loads(raw)
        if overrides["set"] != catalog["set"] or overrides["patch"] != catalog["patch"]:
            raise ValueError("Override set/patch does not match the catalog")
        champions = {row["id"]: row for row in catalog["champions"]}
        trait_ids = {row["id"] for row in catalog["traits"]}
        for entry in overrides["champion_trait_additions"]:
            champion = champions[entry["champion_id"]]
            if entry["trait_id"] not in trait_ids:
                raise ValueError(f"Unknown override trait {entry['trait_id']}")
            if entry["trait_id"] not in champion["trait_ids"]:
                champion.setdefault("source_trait_ids", list(champion["trait_ids"]))
                champion["trait_ids"].append(entry["trait_id"])
        catalog["patch_overrides"] = {
            "file": override_path.name,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "sources": overrides["sources"],
            "reason": overrides["reason"],
        }
    changes_path = args.changes or Path(__file__).with_name(f"{args.patch}-changes.json")
    if changes_path.exists():
        raw = changes_path.read_bytes()
        changes = json.loads(raw)
        if changes["set"] != catalog["set"] or changes["patch"] != catalog["patch"]:
            raise ValueError("Changes set/patch does not match the catalog")
        groups = {
            "champions": "champions", "traits": "traits",
            "augments": "augment_candidates", "augment_nonnumeric_details": "augment_candidates",
            "items": "items",
        }
        for section, group in groups.items():
            by_id = {row["id"]: row for row in catalog[group]}
            for change in changes.get(section, []):
                ids = [change["id"]] if "id" in change else change.get("candidate_ids", [])
                for item_id in ids:
                    if item_id not in by_id:
                        raise ValueError(f"Unknown {section} change ID {item_id}")
                    ref = {"section": section, "field": change["field"], "status": change["status"]}
                    if "id" not in change:
                        ref["id_resolution"] = change["id_resolution"]
                    by_id[item_id].setdefault("patch_change_refs", []).append(ref)
        catalog["patch_changes"] = {
            "file": changes_path.name,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "scope": "References to reviewed announcement deltas; read status and conflicts before using values. Candidate augment IDs do not verify live availability or variant.",
        }
        catalog["scope"]["numeric_effects"] = "Names and references only; raw client effects may lag the patch. Read patch_changes instead of importing raw effects as current values."
    content = json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=args.output.parent, delete=False) as temporary_file:
        temporary_path = Path(temporary_file.name)
    try:
        temporary_path.write_text(content, encoding="utf-8", newline="\n")
        temporary_path.replace(args.output)
    finally:
        temporary_path.unlink(missing_ok=True)
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
