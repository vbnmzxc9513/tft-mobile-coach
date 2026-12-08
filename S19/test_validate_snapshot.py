import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import validate_snapshot


class SnapshotValidationTests(unittest.TestCase):
    def setUp(self):
        source = validate_snapshot.ROOT
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.current_file = self.root / "current.json"
        shutil.copyfile(source / "current.json", self.current_file)
        self.current = validate_snapshot.read_json(self.current_file)
        for filename in self.current["sha256"]:
            target = self.root / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / filename, target)
        sources = Path(self.current["source_manifest"]).parent
        shutil.copytree(source / sources, self.root / sources, dirs_exist_ok=True)
        root_patch = patch.object(validate_snapshot, "ROOT", self.root)
        root_patch.start()
        self.addCleanup(root_patch.stop)

    def save_and_rehash(self, file_key, document):
        filename = self.current[file_key]
        path = self.root / filename
        path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
        self.current["sha256"][filename] = validate_snapshot.sha256(path)
        self.current_file.write_text(json.dumps(self.current, ensure_ascii=False), encoding="utf-8")

    def test_live_patch_mismatch_fails_with_valid_hash(self):
        bundle = validate_snapshot.read_json(self.root / self.current["live_stats"])
        bundle["patch"] = "wrong-ranked-patch"
        self.save_and_rehash("live_stats", bundle)
        with self.assertRaisesRegex(ValueError, "live_stats patch mismatch"):
            validate_snapshot.main()

    def test_unknown_live_champion_and_item_fail_with_valid_hash(self):
        bundle = validate_snapshot.read_json(self.root / self.current["live_stats"])
        first_comp = bundle["liveComps"][0]
        first_build = first_comp["builds"][0]
        for ids, group in ((first_comp["units"], "units"), (first_build["itemIds"], "build itemIds")):
            with self.subTest(group=group):
                ids.append("unknown-id")
                self.save_and_rehash("live_stats", bundle)
                with self.assertRaisesRegex(ValueError, rf"live comp .+ {group}: unknown-id"):
                    validate_snapshot.main()
                ids.pop()

    def test_unknown_augment_fingerprint_fails_with_valid_hash(self):
        fingerprints = validate_snapshot.read_json(self.root / self.current["fingerprints"])
        fingerprints["augments"]["unknown-augment"] = next(iter(fingerprints["augments"].values()))
        self.save_and_rehash("fingerprints", fingerprints)
        with self.assertRaisesRegex(ValueError, "fingerprints augments: unknown-augment"):
            validate_snapshot.main()

    def test_invalid_item_categories_or_vectors_fail_with_valid_hash(self):
        base_fp = validate_snapshot.read_json(self.root / self.current["fingerprints"])
        sample_emblem = next(k for k, v in base_fp["item_categories"].items() if v == "emblem")
        sample_artifact = next(k for k, v in base_fp["item_categories"].items() if v == "artifact")
        cases = [
            (
                lambda fp: fp.pop("item_categories"),
                r"fingerprints\.item_categories must be an object",
            ),
            (
                lambda fp: fp["item_categories"].pop(sample_emblem),
                r"item_categories keys must match fingerprints\.items keys",
            ),
            (
                lambda fp: fp["item_categories"].__setitem__(sample_emblem, "radiant"),
                r"Invalid item_categories values: radiant",
            ),
            (
                lambda fp: fp["item_categories"].__setitem__(sample_emblem, "artifact"),
                r"Non-artifact item tagged as artifact",
            ),
            (
                lambda fp: fp["items"].__setitem__(sample_artifact, [1, 2, 3]),
                r"Invalid item RGB vector length",
            ),
            (
                lambda fp: (
                    [fp["items"].pop(k) for k, v in list(fp["item_categories"].items()) if v == "emblem"],
                    [fp["item_categories"].pop(k) for k, v in list(fp["item_categories"].items()) if v == "emblem"],
                ),
                r"Expected at least 1 emblem visual fingerprint",
            ),
        ]
        for idx, (mutate, pattern) in enumerate(cases):
            with self.subTest(case=idx):
                fp = json.loads(json.dumps(base_fp))
                mutate(fp)
                self.save_and_rehash("fingerprints", fp)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()

    def test_unknown_hero_carry_strategy_references_fail(self):
        base_rules = validate_snapshot.read_json(self.root / self.current["rules"])
        cases = [
            ("champion_id", "DA_UnknownChamp99", r"hero_carry_strategies .+ champion_id: DA_UnknownChamp99"),
            ("required_augment_id", "DA_UnknownAugment99", r"hero_carry_strategies .+ required_augment_id: DA_UnknownAugment99"),
            ("companion_id", "DA_UnknownCompanion99", r"hero_carry_strategies .+ companion_id: DA_UnknownCompanion99"),
            ("offensive_item_ids", ["DA_UnknownItem99"], r"hero_carry_strategies .+ offensive_item_ids: DA_UnknownItem99"),
        ]
        for field, value, pattern in cases:
            with self.subTest(field=field):
                rules = json.loads(json.dumps(base_rules))
                rules["hero_carry_strategies"][0][field] = value
                self.save_and_rehash("rules", rules)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()

    def test_unknown_unlock_rule_references_fail(self):
        base_rules = validate_snapshot.read_json(self.root / self.current["rules"])
        cases = [
            (
                lambda r: r["unlock_rules"]["deadlines"][0].__setitem__("champion_id", "DA_UnknownUnlock99"),
                r"unlock_rules deadlines champion_id: DA_UnknownUnlock99",
            ),
            (
                lambda r: r["unlock_rules"]["deadlines"][0].__setitem__("condition_name", "DA_WrongCond99"),
                r"unlock_rules deadlines condition_name: DA_WrongCond99",
            ),
            (
                lambda r: r["unlock_rules"]["deadlines"][0].__setitem__("before_round", "stage2"),
                r"Invalid before_round",
            ),
            (
                lambda r: r["unlock_rules"]["exclusive_pairs"][0]["champion_ids"].__setitem__(1, "DA_UnknownPair99"),
                r"unlock_rules exclusive_pairs champion_ids: DA_UnknownPair99",
            ),
            (
                lambda r: r["unlock_rules"]["exclusive_pairs"][0]["display_prefixes"].__setitem__("DA_WrongPrefix99", "X "),
                r"unlock_rules exclusive_pairs display_prefixes: DA_WrongPrefix99",
            ),
        ]
        for idx, (mutate, pattern) in enumerate(cases):
            with self.subTest(case=idx):
                rules = json.loads(json.dumps(base_rules))
                mutate(rules)
                self.save_and_rehash("rules", rules)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()

    def test_invalid_activation_profiles_fail(self):
        base_rules = validate_snapshot.read_json(self.root / self.current["rules"])
        cases = [
            (
                lambda r: r["activation_profiles"].pop("7"),
                r"Missing activation_profiles levels: 7",
            ),
            (
                lambda r: r["activation_profiles"]["8"].__setitem__("activation_level", 9),
                r"Invalid activation_level in activation_profiles\[8\]",
            ),
            (
                lambda r: r["activation_profiles"]["6"]["how_to_play"].__setitem__("spike", ""),
                r"Missing how_to_play\.spike in activation_profiles\[6\]",
            ),
        ]
        for idx, (mutate, pattern) in enumerate(cases):
            with self.subTest(case=idx):
                rules = json.loads(json.dumps(base_rules))
                mutate(rules)
                self.save_and_rehash("rules", rules)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()

    def test_invalid_comp_recommended_augments_fail(self):
        base_comps = validate_snapshot.read_json(self.root / self.current["comps"])
        cases = [
            (
                lambda doc: doc["comps"][0]["recommended_augment_ids"].append("DA_UnknownAug99"),
                r"comp .+ recommended_augment_ids: DA_UnknownAug99",
            ),
            (
                lambda doc: doc["comps"][0]["recommended_augments"].append("不存在的增幅名稱"),
                r"comp .+ recommended_augments: 不存在的增幅名稱",
            ),
            (
                lambda doc: doc["comps"][0]["recommended_augments"].pop(),
                r"recommended_augments out of sync with recommended_augment_ids",
            ),
        ]
        for idx, (mutate, pattern) in enumerate(cases):
            with self.subTest(case=idx):
                doc = json.loads(json.dumps(base_comps))
                mutate(doc)
                self.save_and_rehash("comps", doc)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()

    def test_invalid_comp_variants_fail(self):
        base_rules = validate_snapshot.read_json(self.root / self.current["rules"])
        cases = [
            (
                lambda r: r["comp_variants"][1].__setitem__("strategy_id", r["comp_variants"][0]["strategy_id"]),
                r"Missing or duplicate comp_variants strategy_id",
            ),
            (
                lambda r: r["comp_variants"][0].__setitem__("strategy_id", r["hero_carry_strategies"][0]["strategy_id"]),
                r"Missing or duplicate comp_variants strategy_id",
            ),
            (
                lambda r: r["comp_variants"][0].__setitem__("applicable_patch", ""),
                r"Missing or empty applicable_patch",
            ),
            (
                lambda r: r["comp_variants"][0]["matcher"]["required_unit_ids"].append("DA_FakeChamp99"),
                r"matcher\.required_unit_ids: DA_FakeChamp99",
            ),
            (
                lambda r: r["comp_variants"][1]["conditions"]["preferred"][0].__setitem__("id", "DA_FakeItem99"),
                r"conditions\.preferred emblem: DA_FakeItem99",
            ),
            (
                lambda r: r["comp_variants"][1]["conditions"]["preferred"][0]["recommended_holder_ids"].append("DA_FakeHolder99"),
                r"recommended_holder_ids: DA_FakeHolder99",
            ),
            (
                lambda r: r["comp_variants"][0]["build_overrides"][0].__setitem__("with_item_id", "DA_FakeOverrideItem99"),
                r"build_overrides with_item_id: DA_FakeOverrideItem99",
            ),
            (
                lambda r: r["comp_variants"][1]["conditions"]["preferred"].append(
                    {"kind": "encounter", "id": "DA_FakeEncounter99", "reason_zh_tw": "測試"}
                ),
                r"conditions\.preferred encounter: DA_FakeEncounter99",
            ),
            (
                lambda r: r["comp_variants"][1]["conditions"]["preferred"].append(
                    {"kind": "augment", "id": "DA_FakeAugment99", "reason_zh_tw": "測試"}
                ),
                r"conditions\.preferred augment: DA_FakeAugment99",
            ),
        ]
        for idx, (mutate, pattern) in enumerate(cases):
            with self.subTest(case=idx):
                rules = json.loads(json.dumps(base_rules))
                mutate(rules)
                self.save_and_rehash("rules", rules)
                with self.assertRaisesRegex(ValueError, pattern):
                    validate_snapshot.main()


if __name__ == "__main__":
    unittest.main()
