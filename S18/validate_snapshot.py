"""Validate the published S18 snapshot without changing any project files."""

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
GROUPS = {
    "champions": "champions", "traits": "traits", "items": "items",
    "augments": "augment_candidates", "augment_nonnumeric_details": "augment_candidates",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    current = read(ROOT / "current.json")
    rules, catalog, changes, overrides = (
        read(ROOT / current[key]) for key in ("rules", "catalog", "changes", "overrides")
    )
    for document in (rules, catalog, changes, overrides, read(ROOT / current["validation"])):
        require((document["set"], document["patch"]) == (current["set"], current["patch"]), "Snapshot set/patch mismatch")
    required_hashes = {current[key] for key in ("rules", "catalog", "changes", "overrides", "validation", "source_manifest")}
    required_hashes.update(f"{current['vision_dir']}/{group}.png" for group in ("champions", "traits", "items"))
    require(required_hashes <= current["sha256"].keys(), "Missing published hash")
    for filename, expected in current["sha256"].items():
        require(digest(ROOT / filename) == expected, f"Published hash mismatch: {filename}")
    manifest_path = ROOT / current["source_manifest"]
    manifest = read(manifest_path)
    for filename, source in manifest["sources"].items():
        path = manifest_path.parent / filename
        require(digest(path) == source["sha256"] and path.stat().st_size == source["bytes"], f"Raw source mismatch: {filename}")
    for filename, source in catalog["sources"].items():
        require(source == {key: manifest["sources"][filename][key] for key in ("url", "sha256")}, f"Catalog provenance mismatch: {filename}")
    for key in ("patch_changes", "patch_overrides"):
        require(catalog[key]["sha256"] == digest(ROOT / catalog[key]["file"]), f"Catalog {key} hash mismatch")

    groups = {}
    for group in ("champions", "lux_forms", "traits", "items", "augment_candidates", "wisp_candidates"):
        rows = catalog[group]
        groups[group] = {row["id"]: row for row in rows}
        require(len(rows) == len(groups[group]), f"Duplicate IDs: {group}")
    for row in catalog["champions"] + catalog["lux_forms"]:
        require(set(row["trait_ids"]) <= groups["traits"].keys(), f"Unknown trait: {row['id']}")
    for row in catalog["items"]:
        require(set(row["component_ids"]) <= groups["items"].keys(), f"Unknown component: {row['id']}")
    for row in overrides["champion_trait_additions"]:
        champion = groups["champions"][row["champion_id"]]
        require(row["trait_id"] in champion["trait_ids"], "Missing official trait addition")
        require("source_trait_ids" in champion, "Lost original source traits")
    require(all(sum(odds) == 100 for odds in rules["shop"]["slot_odds_percent_by_level"].values()), "Shop odds must sum to 100")

    expected_refs = {}
    for section, group in GROUPS.items():
        for row in changes.get(section, []):
            require(set(row["sources"]) <= changes["sources"].keys() and row["sources"], f"Missing sources: {section}")
            ids = [row["id"]] if "id" in row else row["candidate_ids"]
            for item_id in ids:
                require(item_id in groups[group], f"Unknown change ID: {item_id}")
                ref = {"section": section, "field": row["field"], "status": row["status"]}
                if "id" not in row:
                    require(row["client_verification"] == "pending", "Candidate variant must remain unverified")
                    ref["id_resolution"] = row["id_resolution"]
                expected_refs.setdefault((group, item_id), []).append(ref)
    for group, rows in groups.items():
        for item_id, row in rows.items():
            require(row.get("patch_change_refs", []) == expected_refs.get((group, item_id), []), f"Change links mismatch: {item_id}")
    all_ids = {item_id for rows in groups.values() for item_id in rows}
    ref_keys = {f"{section}.{row['field']}" for section in (*GROUPS, "systems") for row in changes.get(section, [])}
    for row in changes["coaching_implications"]:
        require(row["status"] == "inference_from_official_changes" and row["ranking_status"] == "not_measured", "Unsupported coaching ranking")
        require(set(row["related_ids"]) <= all_ids and set(row["change_refs"]) <= ref_keys, "Unknown coaching reference")
    coven, = (row for row in changes["traits"] if row["field"] == "essence_per_loss")
    kobuko, = (row for row in changes["champions"] if row["id"] == "DA_18_Kobuko" and row["field"] == "spell_damage_ap")
    require(coven["status"] == "conflicting_official_locales" and "after" not in coven, "Coven conflict lost")
    require(kobuko["status"] == "suspected_official_typo" and "after" not in kobuko and kobuko["literal_after"][-1] == 30, "Kobuko typo marker lost")
    conflicts = {row["field"] for row in rules["source_conflicts"]}
    require(all(row["field"] in conflicts for row in changes["conflicts"] if row["status"] != "resolved_by_official_override"), "Rules omit an unresolved conflict")

    with tempfile.TemporaryDirectory(prefix="tft-validate-") as directory:
        output = Path(directory) / "catalog.json"
        command = [sys.executable, str(ROOT / "build_catalog.py"), "--patch", current["patch"],
                   "--build", catalog["data_dragon_build"], "--source-dir", str(manifest_path.parent),
                   "--overrides", str(ROOT / current["overrides"]), "--changes", str(ROOT / current["changes"]),
                   "--output", str(output)]
        subprocess.run(command, check=True, capture_output=True)
        require(output.read_bytes() == (ROOT / current["catalog"]).read_bytes(), "Offline rebuild differs")
        original = output.read_bytes()
        for bad_kind in ("patch", "id"):
            bad = json.loads(json.dumps(changes))
            if bad_kind == "patch":
                bad["patch"] = "wrong-patch"
            else:
                bad["champions"][0]["id"] = "UnknownChampion"
            bad_path = Path(directory) / "bad-changes.json"
            bad_path.write_text(json.dumps(bad), encoding="utf-8")
            bad_command = list(command)
            bad_command[bad_command.index("--changes") + 1] = str(bad_path)
            result = subprocess.run(bad_command, capture_output=True)
            require(result.returncode != 0 and output.read_bytes() == original, f"Invalid {bad_kind} replaced valid output")
    print(f"PASS S{current['set']} {current['patch']}: hashes, source provenance, IDs, change links, pending fields, offline rebuild and rejected invalid inputs")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        sys.exit(1)
