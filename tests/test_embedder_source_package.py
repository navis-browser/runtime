# SPDX-License-Identifier: MPL-2.0

from __future__ import annotations

import importlib.util
import io
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


NAVIS = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "embedder_source_package", NAVIS / "scripts/package-embedder-source.py"
)
assert SPEC is not None and SPEC.loader is not None
PACKAGE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PACKAGE)


class EmbedderSourcePackageTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "Node.js is required for module resolution")
    def test_archived_selection_fixture_is_importable(self) -> None:
        definition, _ = PACKAGE.validate_definition(PACKAGE.DEFAULT_DEFINITION)
        files = PACKAGE.collect_files(definition)
        manifest, contents = PACKAGE.prepare_source_manifest(definition, files)
        with tempfile.TemporaryDirectory() as directory:
            with tarfile.open(fileobj=io.BytesIO(PACKAGE.build_tar(manifest, contents))) as archive:
                archive.extractall(directory, filter="data")
            root = Path(directory) / manifest["archive_root"]
            # Resolve the fixture with Node's loader, without a sibling checkout
            # or prepared Gecko tree. Running its exported helper additionally
            # requires the pinned Gecko sources, as documented for these tests.
            result = subprocess.run(
                ["node", "--input-type=module", "--eval",
                 'await import("./tests/fixtures/selection-url-environment.mjs");'],
                cwd=root, capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_standalone_sources_without_siblings(self) -> None:
        definition, _ = PACKAGE.validate_definition(PACKAGE.DEFAULT_DEFINITION)
        original = PACKAGE.collect_files(definition)
        with tempfile.TemporaryDirectory() as directory:
            workspace = Path(directory)
            # Copy only the declared inputs. No Gecko, Git, objects or legacy
            # symlinks exist in this isolated sibling layout.
            for entry in original:
                relative = entry["path"]
                owner = "runtime"
                target = workspace / owner / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(PACKAGE.source_root(relative) / relative, target)
            self.assertFalse((workspace / "navis/core").exists())
            with patch.object(PACKAGE, "WORKSPACE", workspace / "runtime"):
                files = PACKAGE.collect_files(definition)
                self.assertEqual(files, original)
                manifest, contents = PACKAGE.prepare_source_manifest(definition, files)
                self.assertEqual(len(contents), len(files))
                self.assertEqual(manifest["aggregate_sha256"], PACKAGE.aggregate_hash(files))
                for entry in files:
                    self.assertEqual(
                        PACKAGE.sha256_bytes(contents[entry["path"]]), entry["sha256"]
                    )

    def test_owner_selection(self) -> None:
        for relative in (
            "core/rust/Cargo.lock",
            "embedder/modules/DesktopEngine.sys.mjs",
            "config/gecko-semantic-ports.json",
            "scripts/prepare-desktop-embedder.py",
        ):
            with self.subTest(path=relative):
                self.assertEqual(PACKAGE.source_root(relative), PACKAGE.WORKSPACE)
        for relative in (
            "docs/desktop-embedder-api.md",
            "config/desktop-embedder-source-package.json",
            "scripts/package-embedder-source.py",
        ):
            with self.subTest(path=relative):
                self.assertEqual(PACKAGE.source_root(relative), PACKAGE.WORKSPACE)

    def test_missing_conformance_and_unsafe_paths_are_rejected(self) -> None:
        definition, _ = PACKAGE.validate_definition(PACKAGE.DEFAULT_DEFINITION)
        files = PACKAGE.collect_files(definition)
        manifest, contents = PACKAGE.prepare_source_manifest(definition, files)
        self.assertEqual(manifest["conformance"]["windows_result"], "docs/runtime-validation.md")
        broken = dict(contents)
        broken.pop("docs/runtime-validation.md")
        with self.assertRaises(PACKAGE.PackageError):
            PACKAGE.validate_conformance_assets(broken)
        for unsafe in ("../escape", "/absolute", "a/../b", "a\\b"):
            with self.assertRaises(PACKAGE.PackageError):
                PACKAGE.normalized_relative(unsafe, "fixture")


if __name__ == "__main__":
    unittest.main()
