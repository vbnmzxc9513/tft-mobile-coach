"""Rebuild a versioned S19 (Prismatic Tour) zh-TW catalog from TFT Unreal Data Dragon."""

import argparse
import hashlib
import json
import re
import tempfile
import urllib.request
from collections import Counter
from pathlib import Path


DATA_DRAGON_BUILD = "16.23.1"
PATCH = "19.1"
SOURCE_FILES = (
    "tft-champion.json",
    "tft-trait.json",
    "tft-item.json",
    "tft-augments.json",
    "tft-unlockable.json",
    "tft-encounters.json",
    "tft-stage-round-data.json",
)

# Standard 8 craftable base components and 36 standard completed item recipes in TFT.
BASE_COMPONENTS = [
    ("DA_Component_BFSword", "暴風之劍", "大劍"),
    ("DA_Component_RecurveBow", "反曲弓", "反曲弓"),
    ("DA_Component_NeedlesslyLargeRod", "巨型魔棒", "魔棒"),
    ("DA_Component_TearOfTheGoddess", "女神之淚", "水滴"),
    ("DA_Component_ChainVest", "鎖子甲", "鎖子甲"),
    ("DA_Component_NegatronCloak", "負極斗篷", "斗篷"),
    ("DA_Component_GiantsBelt", "巨人腰帶", "腰帶"),
    ("DA_Component_SparringGloves", "格鬥手套", "拳套"),
]

CRAFTABLE_RECIPES = [
    ("DA_Deathblade", ("DA_Component_BFSword", "DA_Component_BFSword")),
    ("DA_GiantSlayer", ("DA_Component_BFSword", "DA_Component_RecurveBow")),
    ("DA_HextechGunblade", ("DA_Component_BFSword", "DA_Component_NeedlesslyLargeRod")),
    ("DA_SpearOfShojin", ("DA_Component_BFSword", "DA_Component_TearOfTheGoddess")),
    ("DA_EdgeOfNight", ("DA_Component_BFSword", "DA_Component_ChainVest")),
    ("DA_Bloodthirster", ("DA_Component_BFSword", "DA_Component_NegatronCloak")),
    ("DA_SteraksGage", ("DA_Component_BFSword", "DA_Component_GiantsBelt")),
    ("DA_InfinityEdge", ("DA_Component_BFSword", "DA_Component_SparringGloves")),
    ("DA_RedBuff", ("DA_Component_RecurveBow", "DA_Component_RecurveBow")),
    ("DA_GuinsoosRageblade", ("DA_Component_RecurveBow", "DA_Component_NeedlesslyLargeRod")),
    ("DA_VoidStaff", ("DA_Component_RecurveBow", "DA_Component_TearOfTheGoddess")),
    ("DA_TitansResolve", ("DA_Component_RecurveBow", "DA_Component_ChainVest")),
    ("DA_KrakensFury", ("DA_Component_RecurveBow", "DA_Component_NegatronCloak")),
    ("DA_NashorsTooth", ("DA_Component_RecurveBow", "DA_Component_GiantsBelt")),
    ("DA_LastWhisper", ("DA_Component_RecurveBow", "DA_Component_SparringGloves")),
    ("DA_RabadonsDeathcap", ("DA_Component_NeedlesslyLargeRod", "DA_Component_NeedlesslyLargeRod")),
    ("DA_ArchangelsStaff", ("DA_Component_NeedlesslyLargeRod", "DA_Component_TearOfTheGoddess")),
    ("DA_Crownguard", ("DA_Component_NeedlesslyLargeRod", "DA_Component_ChainVest")),
    ("DA_IonicSpark", ("DA_Component_NeedlesslyLargeRod", "DA_Component_NegatronCloak")),
    ("DA_Morellonomicon", ("DA_Component_NeedlesslyLargeRod", "DA_Component_GiantsBelt")),
    ("DA_JeweledGauntlet", ("DA_Component_NeedlesslyLargeRod", "DA_Component_SparringGloves")),
    ("DA_BlueBuff", ("DA_Component_TearOfTheGoddess", "DA_Component_TearOfTheGoddess")),
    ("DA_ProtectorsVow", ("DA_Component_TearOfTheGoddess", "DA_Component_ChainVest")),
    ("DA_AdaptiveHelm", ("DA_Component_TearOfTheGoddess", "DA_Component_NegatronCloak")),
    ("DA_SpiritVisage", ("DA_Component_TearOfTheGoddess", "DA_Component_GiantsBelt")),
    ("DA_HandOfJustice", ("DA_Component_TearOfTheGoddess", "DA_Component_SparringGloves")),
    ("DA_BrambleVest", ("DA_Component_ChainVest", "DA_Component_ChainVest")),
    ("DA_GargoyleStoneplate", ("DA_Component_ChainVest", "DA_Component_NegatronCloak")),
    ("DA_SunfireCape", ("DA_Component_ChainVest", "DA_Component_GiantsBelt")),
    ("DA_SteadfastHeart", ("DA_Component_ChainVest", "DA_Component_SparringGloves")),
    ("DA_DragonsClaw", ("DA_Component_NegatronCloak", "DA_Component_NegatronCloak")),
    ("DA_Evenshroud", ("DA_Component_NegatronCloak", "DA_Component_GiantsBelt")),
    ("DA_Quicksilver", ("DA_Component_NegatronCloak", "DA_Component_SparringGloves")),
    ("DA_WarmogsArmor", ("DA_Component_GiantsBelt", "DA_Component_GiantsBelt")),
    ("DA_StrikersFlail", ("DA_Component_GiantsBelt", "DA_Component_SparringGloves")),
    ("DA_ThiefsGloves", ("DA_Component_SparringGloves", "DA_Component_SparringGloves")),
]


def clean_markup(text: str) -> str:
    """Convert TFT Unreal inline markup (<img .../>, <rules>, CRLF) to clean plain text."""
    if not text:
        return ""
    cleaned = text.replace("\r\n", "\n").replace("<br>", "\n")
    cleaned = re.sub(r"<img\s+[^>]*/>", "", cleaned)
    cleaned = re.sub(r"</?rules>", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"</?[^>]+>", "", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def source_urls(build: str) -> dict[str, str]:
    base = f"https://ddragon.leagueoflegends.com/cdn/{build}/data/zh_TW"
    return {name: f"{base}/{name}" for name in SOURCE_FILES}


def load_sources(source_dir: Path | None, build: str = DATA_DRAGON_BUILD):
    documents = {}
    provenance = {}
    for filename, url in source_urls(build).items():
        if source_dir is None:
            req = urllib.request.Request(url, headers={"User-Agent": "tft-coach-builder/1.0"})
            with urllib.request.urlopen(req, timeout=30) as response:
                raw = response.read()
        else:
            raw = (source_dir / filename).read_bytes()
        document = json.loads(raw)
        if document.get("version") != build:
            raise ValueError(f"Unexpected Data Dragon build in {filename}: {document.get('version')} != {build}")
        documents[filename] = document
        provenance[filename] = {
            "url": url,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "bytes": len(raw),
        }
    return documents, provenance


def build_catalog(documents, provenance, patch: str = PATCH, build: str = DATA_DRAGON_BUILD):
    unlockables_raw = documents["tft-unlockable.json"]["data"]
    champions = []
    for champ_id, unit in documents["tft-champion.json"]["data"].items():
        unlock_raw = unlockables_raw.get(champ_id)
        entry = {
            "id": unit["id"],
            "name": unit["name"],
            "cost": unit["cost"],
            "tier": unit["tier"],
            "icon": unit.get("image", {}).get("icon", ""),
            "splash": unit.get("image", {}).get("full", ""),
            "unlockable": unlock_raw is not None,
        }
        if unlock_raw is not None:
            entry["unlock"] = {
                "required_level": unlock_raw.get("requiredPlayerLevel", 0),
                "requires_post_combat": bool(unlock_raw.get("requiresPostCombatUnlock", False)),
                "field_in_combat": bool(unlock_raw.get("fieldInCombat", False)),
                "conditions": [
                    {
                        "name": cond.get("name", ""),
                        "description": clean_markup(cond.get("description", "")),
                        "required_value": cond.get("requiredValue", 0),
                    }
                    for cond in unlock_raw.get("conditions", [])
                ],
            }
        champions.append(entry)

    champions.sort(key=lambda u: (u["cost"], u["id"]))

    unknown_unlock_ids = set(unlockables_raw.keys()) - {u["id"] for u in champions}
    if unknown_unlock_ids:
        raise ValueError(f"Unlockable IDs missing from champion roster: {sorted(unknown_unlock_ids)}")

    traits = sorted(
        (
            {
                "id": trait["id"],
                "name": trait["name"],
                "unique": trait["id"].endswith("_UniqueTrait"),
                "image": trait.get("image", {}).get("full", ""),
            }
            for trait in documents["tft-trait.json"]["data"].values()
        ),
        key=lambda t: t["id"],
    )

    items_raw = documents["tft-item.json"]["data"]
    items = sorted(
        (
            {
                "id": item["id"],
                "name": item["name"],
                "image": item.get("image", {}).get("full", ""),
            }
            for item in items_raw.values()
        ),
        key=lambda i: i["id"],
    )
    items_by_id = {item["id"]: item for item in items}

    components = []
    for comp_id, expected_name, short_name in BASE_COMPONENTS:
        if comp_id not in items_by_id:
            raise ValueError(f"Missing base component in Data Dragon: {comp_id}")
        components.append({
            "id": comp_id,
            "name": items_by_id[comp_id]["name"],
            "short_name": short_name,
            "image": items_by_id[comp_id]["image"],
        })

    craftable_items = []
    for item_id, pair in CRAFTABLE_RECIPES:
        if item_id not in items_by_id:
            raise ValueError(f"Missing craftable item in Data Dragon: {item_id}")
        craftable_items.append({
            "id": item_id,
            "name": items_by_id[item_id]["name"],
            "components": list(pair),
            "component_names": [items_by_id[c]["name"] for c in pair],
            "image": items_by_id[item_id]["image"],
        })

    augments = sorted(
        (
            {
                "id": aug["id"],
                "name": aug["name"],
                "description": clean_markup(aug.get("description", "")),
                "image": aug.get("image", {}).get("full", ""),
            }
            for aug in documents["tft-augments.json"]["data"].values()
        ),
        key=lambda a: a["id"],
    )

    encounters = sorted(
        (
            {"id": enc_id, "name": enc["name"]}
            for enc_id, enc in documents["tft-encounters.json"]["data"].items()
        ),
        key=lambda e: e["id"],
    )

    cost_counts = Counter(u["cost"] for u in champions)
    if len(champions) != 94:
        raise ValueError(f"Expected 94 Set 19 champions, got {len(champions)}")
    if sum(1 for u in champions if u["unlockable"]) != 32:
        raise ValueError("Expected 32 Set 19 unlockable champions")

    return {
        "set": 19,
        "title_zh_tw": "稜鏡巡演",
        "title_en": "Prismatic Tour",
        "patch": patch,
        "locale": "zh-TW",
        "data_dragon_build": build,
        "pipeline": "tft_unreal_ddragon",
        "sources": provenance,
        "counts": {
            "champions": len(champions),
            "unlockable_champions": sum(1 for u in champions if u["unlockable"]),
            "champions_by_cost": {str(k): v for k, v in sorted(cost_counts.items())},
            "traits": len(traits),
            "items": len(items),
            "craftable_items": len(craftable_items),
            "augments": len(augments),
            "encounters": len(encounters),
        },
        "scope": {
            "champions": "Official TFT Unreal Data Dragon zh-TW roster (94 champions, including 32 unlockables). Per-champion trait links are not included in Unreal Data Dragon v1 exports yet.",
            "unlockables": "Official zh-TW unlock requirements from tft-unlockable.json with inline markup cleaned.",
            "augments": "Official zh-TW names and descriptions from tft-augments.json.",
            "craftable_items": "Standard 8-component 36-item recipe matrix cross-checked against tft-item.json IDs.",
        },
        "champions": champions,
        "traits": traits,
        "components": components,
        "craftable_items": craftable_items,
        "items": items,
        "augments": augments,
        "encounters": encounters,
    }


def write_manifest(provenance, checked_on: str, path: Path):
    manifest = {
        "set": 19,
        "patch": PATCH,
        "checked_on": checked_on,
        "sources": provenance,
    }
    content = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    path.write_text(content, encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--patch", default=PATCH)
    parser.add_argument("--build", default=DATA_DRAGON_BUILD)
    parser.add_argument("--source-dir", type=Path, help="Read the saved Data Dragon JSON files locally.")
    parser.add_argument("--write-manifest", type=Path, help="Optionally write sources manifest.json.")
    parser.add_argument("--checked-on", default="2026-12-03")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    if args.output is None:
        args.output = Path(__file__).with_name(f"{args.patch}-catalog.json")

    documents, provenance = load_sources(args.source_dir, args.build)
    catalog = build_catalog(documents, provenance, patch=args.patch, build=args.build)

    if args.write_manifest is not None:
        write_manifest(provenance, args.checked_on, args.write_manifest)

    content = json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=args.output.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        tmp_path.replace(args.output)
    finally:
        tmp_path.unlink(missing_ok=True)
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
