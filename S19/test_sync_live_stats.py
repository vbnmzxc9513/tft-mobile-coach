import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import sync_live_stats


class SyncLiveStatsTests(unittest.TestCase):
    def test_sync_uses_manifest_files_and_active_rule_values(self):
        places = [4000, 0, 0, 0, 0, 0, 0, 0]
        responses = {
            "champions": {"champions": []},
            "items": {"items": [], "results": []},
            "traits": {"traits": [], "results": []},
            "augments": {"augments": [{"ingameKey": "test-augment", "name": "測試增幅"}]},
            "alternate-lookup.json": {"units": []},
            "units": {"results": []},
            "comps_data": {"results": {"data": {"cluster_details": {
                "reroll": {"levelling": "Reroll 7"},
                "standard": {"levelling": "Standard"},
            }}}},
            "comps_stats": {"results": [{"cluster": key, "places": places} for key in ("reroll", "standard")]},
        }

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = {
                "current.json": {
                    "set": 19, "patch": "19.2", "live_patch": "19.2c",
                    "catalog": "alternate-catalog.json", "rules": "alternate-rules.json",
                    "comps": "alternate-guide.json", "live_stats": "alternate-stats.json",
                    "metatft_lookup": "alternate-lookup.json",
                },
                "alternate-catalog.json": {"champions": [], "items": [], "traits": [], "craftable_items": []},
                "alternate-rules.json": {
                    "patch": "19.2", "experience": {"xp_to_next_level": {"7": 72}},
                    "shop": {"cost_order": [1, 3, 2, 4, 5],
                             "slot_odds_percent_by_level": {"7": [19, 27.5, 30, 10, 13.5]}},
                },
                "alternate-guide.json": {"comps": [{"recommended_augments": ["測試增幅"]}]},
            }
            for filename, content in files.items():
                (root / filename).write_text(json.dumps(content, ensure_ascii=False), encoding="utf-8")

            def fetch_fixture(url):
                return responses[urlsplit(url).path.rsplit("/", 1)[-1]]

            with patch.object(sync_live_stats, "ROOT", root), patch.object(sync_live_stats, "fetch_json", fetch_fixture):
                sync_live_stats.main()

            stats = json.loads((root / "alternate-stats.json").read_bytes())

        self.assertEqual(stats["patch"], "19.2c")
        self.assertIsNone(stats["augments"]["test-augment"]["editorialTier"])
        reroll, standard = [comp["howToPlay"] for comp in stats["liveComps"]]
        self.assertIn("27.5% 機率出 3 費", reroll["spike"])
        self.assertIn("72 XP 拉 8", reroll["late"])
        self.assertIn("19.2 升 8 需要 72 XP", standard["early"])

    def test_activation_profiles_match_bundled_s19_live_stats(self):
        root = sync_live_stats.ROOT
        current = json.loads((root / "current.json").read_bytes())
        rules = json.loads((root / current["rules"]).read_bytes())
        live_stats = json.loads((root / current["live_stats"]).read_bytes())
        seen_levels = set()
        for comp in live_stats["liveComps"]:
            level = comp["activationLevel"]
            if level in seen_levels:
                continue
            seen_levels.add(level)
            profile = sync_live_stats.infer_activation_profile(comp["levelling"], rules)
            for key in ("activationLevel", "maxViableLevel", "activationLabel", "activationStage", "howToPlay"):
                self.assertEqual(profile[key], comp[key], f"Mismatch on level {level} field {key}")
        self.assertTrue(seen_levels <= {5, 6, 7, 8, 9})
        self.assertGreaterEqual(len(seen_levels), 4)
        for levelling, expected_level in (("Lvl 5", 5), ("Lvl 6", 6), ("Lvl 7", 7), ("Fast 8", 8), ("Fast 9", 9)):
            profile = sync_live_stats.infer_activation_profile(levelling, rules)
            self.assertEqual(profile["activationLevel"], expected_level)
            for phase in ("early", "spike", "late", "missed"):
                self.assertTrue(profile["howToPlay"][phase])
        self.assertTrue(all(a.get("editorialTier") is None for a in live_stats["augments"].values()))

    def test_custom_rules_activation_profile_and_hero_carry_strategy(self):
        custom_rules = {
            "patch": "20.4",
            "experience": {"xp_to_next_level": {"7": 64}},
            "shop": {
                "cost_order": [1, 2, 3, 4, 5],
                "slot_odds_percent_by_level": {"6": [25, 45, 25, 5, 0], "7": [19, 30, 38, 12, 1]},
            },
            "activation_profiles": {
                "6": {
                    "activation_level": 6,
                    "max_viable_level": 7,
                    "label": "S20 自訂6等（{patch}）",
                    "stage": "階段 3-2",
                    "how_to_play": {
                        "early": "前導 {patch_prefix}升 8 需 {xp_to_8}",
                        "spike": "慢刷 {reroll_odds}追三星",
                        "late": "成型後拉 8",
                        "missed": "轉陣",
                    },
                },
            },
            "hero_carry_strategies": [
                {
                    "strategy_id": "set20.braum.hero-carry",
                    "champion_id": "DA_Braum20",
                    "activation_level": 6,
                    "required_augment_id": "DA_Braum20_HeroAugment",
                    "offensive_item_ids": ["DA_ItemA", "DA_ItemB", "DA_ItemC"],
                },
            ],
        }
        profile = sync_live_stats.infer_activation_profile("Slow Roll 6", custom_rules)
        self.assertEqual(profile["activationLevel"], 6)
        self.assertEqual(profile["maxViableLevel"], 7)
        self.assertEqual(profile["activationLabel"], "S20 自訂6等（20.4）")
        self.assertEqual(profile["howToPlay"]["early"], "前導 20.4 升 8 需 64 XP")
        self.assertEqual(profile["howToPlay"]["spike"], "慢刷 45% 機率出 2 費，追三星")

        champ_by_id = {
            "DA_Braum20": {"id": "DA_Braum20", "cost": 2},
            "DA_Mage20": {"id": "DA_Mage20", "cost": 2},
            "DA_Tank20": {"id": "DA_Tank20", "cost": 2},
        }
        hero_comp = {
            "id": "cluster_custom",
            "activationLevel": 6,
            "units": ["DA_Braum20", "DA_Mage20", "DA_Tank20"],
            "builds": [
                {"championId": "DA_Braum20", "cost": 2, "roleLabel": "核心主坦", "itemIds": ["DA_ItemA", "DA_ItemB"]},
                {"championId": "DA_Mage20", "cost": 2, "roleLabel": "核心主C", "itemIds": ["DA_Other"]},
                {"championId": "DA_Tank20", "cost": 2, "roleLabel": "核心主坦", "itemIds": ["DA_Armor"]},
            ],
        }
        sync_live_stats.set_comp_strategy(hero_comp, champ_by_id, custom_rules)
        self.assertEqual(hero_comp["strategy"]["mainCarryId"], "DA_Braum20")
        self.assertEqual(hero_comp["strategy"]["mainTankId"], "DA_Tank20")
        self.assertEqual(hero_comp["builds"][0]["roleLabel"], "核心主C")

        tank_comp = {
            "id": "cluster_custom_tank",
            "activationLevel": 6,
            "units": ["DA_Braum20", "DA_Mage20"],
            "builds": [
                {"championId": "DA_Braum20", "cost": 2, "roleLabel": "核心主坦", "itemIds": ["DA_Armor"]},
                {"championId": "DA_Mage20", "cost": 2, "roleLabel": "核心主C", "itemIds": ["DA_Other"]},
            ],
        }
        sync_live_stats.set_comp_strategy(tank_comp, champ_by_id, custom_rules)
        self.assertEqual(tank_comp["strategy"]["mainCarryId"], "DA_Mage20")
        self.assertEqual(tank_comp["strategy"]["mainTankId"], "DA_Braum20")

        multi_level_rules = {
            "hero_carry_strategies": [
                {
                    "strategy_id": "set20.braum.multi",
                    "champion_id": "DA_Braum20",
                    "activation_level": 6,
                    "activation_levels": [5, 6],
                    "required_augment_id": "DA_Braum20_HeroAugment",
                    "offensive_item_ids": ["DA_ItemA", "DA_ItemB"],
                },
            ],
        }
        lv5_hero = {**hero_comp, "activationLevel": 5, "strategy": None}
        self.assertIsNotNone(sync_live_stats.match_hero_carry_strategy(lv5_hero, multi_level_rules))
        lv7_hero = {**hero_comp, "activationLevel": 7, "strategy": None}
        self.assertIsNone(sync_live_stats.match_hero_carry_strategy(lv7_hero, multi_level_rules))


if __name__ == "__main__":
    unittest.main()
