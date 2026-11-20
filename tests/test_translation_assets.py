# SPDX-License-Identifier: MPL-2.0
from pathlib import Path
import importlib.util
import json
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("translation_assets", ROOT / "scripts/verify-translation-assets.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class TranslationAssetTests(unittest.TestCase):
    def fixture(self, base):
        root = Path(base)
        for name in ("config/translation-assets.json", "patches/gecko/0048-local-page-translations.patch"):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, path)
        return root

    def test_actual_snapshots_and_provenance(self):
        result = gate.verify()
        self.assertEqual(result["collections"], 2)
        self.assertEqual(result["records"], 405)

    def test_unreviewed_manifest_authority_is_rejected(self):
        for change in (lambda value: value.update(attachment_base_url="https://example.invalid/"),
                       lambda value: value["collections"][0].update(sha256="0" * 64),
                       lambda value: value["collections"].pop(),
                       lambda value: value["collections"][0].update(dump="../../not-a-dump")):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as base:
                root = self.fixture(base)
                path = root / "config/translation-assets.json"
                value = json.loads(path.read_text())
                change(value)
                path.write_text(json.dumps(value))
                with self.assertRaises(ValueError):
                    gate.verify(root)

    def test_prepared_state_cannot_silently_replace_port_owned_catalogs(self):
        with tempfile.TemporaryDirectory() as base:
            root = self.fixture(base)
            gecko = root / "gecko"
            manifest = json.loads((root / "config/translation-assets.json").read_text())
            for row in manifest["collections"]:
                path = gecko / row["dump"]
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('{"data":[],"timestamp":0}\n')
            with self.assertRaisesRegex(ValueError, "prepared catalog differs"):
                gate.verify(root, gecko)


if __name__ == "__main__":
    unittest.main()
