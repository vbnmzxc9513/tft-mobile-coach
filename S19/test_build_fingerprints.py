import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import build_fingerprints


class BuildFingerprintsTests(unittest.TestCase):
    def setUp(self):
        self.root = build_fingerprints.ROOT
        self.current = json.loads((self.root / "current.json").read_bytes())
        self.catalog = json.loads((self.root / self.current["catalog"]).read_bytes())
        self.live_stats = json.loads((self.root / self.current["live_stats"]).read_bytes())

    def test_classify_item_category_handles_all_four_categories_and_exclusions(self):
        comp_ids = {"Item_Comp_A"}
        craft_ids = {"Item_Craft_B"}

        self.assertEqual(
            build_fingerprints.classify_item_category({"id": "Item_Comp_A", "name": "劍"}, comp_ids, craft_ids),
            "component",
        )
        self.assertEqual(
            build_fingerprints.classify_item_category({"id": "Item_Craft_B", "name": "無盡"}, comp_ids, craft_ids),
            "completed",
        )
        self.assertEqual(
            build_fingerprints.classify_item_category({"id": "SetX_Mage_Emblem", "name": "法師徽章"}, comp_ids, craft_ids),
            "emblem",
        )
        self.assertEqual(
            build_fingerprints.classify_item_category({"id": "SetX_Artifact_Blade", "name": "神器之刃"}, comp_ids, craft_ids),
            "artifact",
        )
        self.assertIsNone(
            build_fingerprints.classify_item_category({"id": "SetX_Radiant_Blade", "name": "聖光之刃"}, comp_ids, craft_ids)
        )
        self.assertIsNone(
            build_fingerprints.classify_item_category({"id": "SetX_Consumable_Remover", "name": "移除器"}, comp_ids, craft_ids)
        )
        self.assertIsNone(
            build_fingerprints.classify_item_category({"id": "SetX_PrismaticQuestItem", "name": "稜鏡任務"}, comp_ids, craft_ids)
        )

    def test_collect_item_tasks_covers_components_completed_emblems_and_artifacts(self):
        build = self.catalog["data_dragon_build"]
        img_base = f"https://ddragon.leagueoflegends.com/cdn/{build}/img"
        tasks, categories = build_fingerprints.collect_item_tasks(self.catalog, self.live_stats, img_base)

        self.assertEqual(len(tasks), len(categories))
        by_cat = {cat: [k for k, v in categories.items() if v == cat] for cat in build_fingerprints.VALID_ITEM_CATEGORIES}
        self.assertEqual(len(by_cat["component"]), 8)
        self.assertEqual(len(by_cat["completed"]), 36)
        self.assertGreaterEqual(len(by_cat["emblem"]), 15)
        self.assertGreaterEqual(len(by_cat["artifact"]), 25)
        self.assertEqual(len(tasks), sum(len(v) for v in by_cat.values()))

    def test_build_fingerprints_payload_supports_local_cached_assets_and_items_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            asset_dir = Path(tmp)
            item_dir = asset_dir / "tft-item"
            item_dir.mkdir(parents=True, exist_ok=True)

            sample_items = [
                ("Mock_Comp_Sword", "暴風之劍", "comp.png", (200, 40, 40)),
                ("Mock_Completed_Edge", "無盡之刃", "completed.png", (40, 200, 40)),
                ("Mock_Trait_Emblem", "測試徽章", "emblem.png", (40, 80, 220)),
                ("Mock_Artifact_Shield", "測試聖盾", "artifact.png", (220, 180, 40)),
                ("Mock_Radiant_Edge", "聖光無盡之刃", "radiant.png", (255, 255, 255)),
                ("Mock_Artifact_Missing", "缺圖神器", "missing.png", None),
            ]
            for _, _, fname, color in sample_items:
                if color is not None:
                    img = Image.new("RGB", (64, 64), color)
                    # Add gradient so vector isn't zero-variance
                    for y in range(64):
                        for x in range(64):
                            img.putpixel((x, y), ((color[0] + x) % 256, (color[1] + y) % 256, color[2]))
                    img.save(item_dir / fname)

            mock_catalog = {
                "patch": "19.1",
                "data_dragon_build": "16.23.1",
                "champions": [],
                "augments": [],
                "traits": [],
                "components": [{"id": "Mock_Comp_Sword", "name": "暴風之劍", "image": "comp.png"}],
                "craftable_items": [{"id": "Mock_Completed_Edge", "name": "無盡之刃", "image": "completed.png"}],
                "items": [
                    {"id": item_id, "name": name, "image": fname}
                    for item_id, name, fname, _ in sample_items
                ],
            }
            existing = {
                "set": 19,
                "patch": "19.1",
                "data_dragon_build": "16.23.1",
                "dims": {"champions": [12, 7], "augments": [10, 10], "items": [10, 10], "traits": [10, 10]},
                "champions": {"Mock_Champ": [1, 2, 3]},
                "augments": {"Mock_Aug": [4, 5, 6]},
                "items": {},
                "traits": {"Mock_Trait": [7, 8, 9]},
            }

            def local_only_fetcher(urls, width, height, crop_box=None):
                local_urls = [u for u in urls if "://" not in u]
                return build_fingerprints.fetch_image_vector(local_urls, width, height, crop_box)

            payload = build_fingerprints.build_fingerprints_payload(
                current={"set": 19, "patch": "19.1"},
                catalog=mock_catalog,
                live_stats={"champions": {}, "augments": {}, "items": {}},
                fetcher=local_only_fetcher,
                asset_dir=asset_dir,
                existing_payload=existing,
                items_only=True,
                max_workers=2,
            )

            self.assertEqual(payload["champions"], {"Mock_Champ": [1, 2, 3]})
            self.assertEqual(payload["augments"], {"Mock_Aug": [4, 5, 6]})
            self.assertEqual(payload["traits"], {"Mock_Trait": [7, 8, 9]})
            self.assertEqual(
                payload["item_categories"],
                {
                    "Mock_Comp_Sword": "component",
                    "Mock_Completed_Edge": "completed",
                    "Mock_Trait_Emblem": "emblem",
                    "Mock_Artifact_Shield": "artifact",
                },
            )
            self.assertEqual(set(payload["items"].keys()), set(payload["item_categories"].keys()))
            for vec in payload["items"].values():
                self.assertEqual(len(vec), 10 * 10 * 3)


if __name__ == "__main__":
    unittest.main()
