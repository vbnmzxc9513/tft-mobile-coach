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


if __name__ == "__main__":
    unittest.main()
