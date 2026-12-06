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
        self.assertEqual(stats["augments"]["test-augment"]["editorialTier"], "S")
        reroll, standard = [comp["howToPlay"] for comp in stats["liveComps"]]
        self.assertIn("27.5% 機率出 3 費", reroll["spike"])
        self.assertIn("72 XP 拉 8", reroll["late"])
        self.assertIn("19.2 升 8 需要 72 XP", standard["early"])
