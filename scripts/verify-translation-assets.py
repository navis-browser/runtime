#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Check the frozen translation catalog and exact asset authority, offline."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
COLLECTIONS = {"main/translations-models-v2", "main/translations-wasm-v2"}
BASE = "https://firefox-settings-attachments.cdn.mozilla.net/"


def added_file(patch: str, name: str) -> bytes:
    sections = re.split(r"(?=^diff --git )", patch, flags=re.M)
    matches = [part for part in sections if part.startswith(f"diff --git a/{name} b/{name}\n")]
    if len(matches) != 1 or "new file mode 100644\n" not in matches[0]:
        raise ValueError(f"missing complete catalog in translation port: {name}")
    return "".join(line[1:] for line in matches[0].splitlines(keepends=True)
                   if line.startswith("+") and not line.startswith("+++")).encode()


def verify(root: Path = ROOT, gecko: Path | None = None) -> dict:
    manifest = json.loads((root / "config/translation-assets.json").read_text())
    if manifest["schema_version"] != 1 or manifest["attachment_base_url"] != BASE or \
            manifest["signer"] != "remote-settings.content-signature.mozilla.org":
        raise ValueError("translation asset authority differs")
    rows = manifest["collections"]
    if len(rows) != 2 or {row["collection"] for row in rows} != COLLECTIONS:
        raise ValueError("translation collection inventory differs")
    patch = (root / "patches/gecko/0048-local-page-translations.patch").read_text()
    total = 0
    for row in rows:
        collection = row["collection"].split("/", 1)[1]
        expected = f"services/settings/dumps/main/{collection}.json"
        if row["dump"] != expected:
            raise ValueError("unsafe translation dump path")
        raw = added_file(patch, expected)
        if hashlib.sha256(raw).hexdigest() != row["sha256"]:
            raise ValueError(f"catalog hash differs: {collection}")
        if gecko is not None and (gecko / expected).read_bytes() != raw:
            raise ValueError(f"prepared catalog differs: {collection}")
        snapshot = json.loads(raw)
        data = snapshot["data"]
        if len(data) != row["records"] or snapshot["timestamp"] != row["timestamp"] or not data or \
                len({record["id"] for record in data}) != len(data) or \
                max(record["last_modified"] for record in data) != row["timestamp"]:
            raise ValueError(f"catalog record identity differs: {collection}")
        signature = row["signature"]
        if signature["mode"] != "p384ecdsa" or not signature["x5u"].startswith("https://content-signature-2.cdn.mozilla.net/") or \
                len(signature["signature"]) != 128 or "-----BEGIN CERTIFICATE-----" not in row["certificate_chain"]:
            raise ValueError("missing content-signature provenance")
        for record in data:
            attachment = record["attachment"]
            if not re.fullmatch(r"[a-f0-9]{64}", attachment["hash"]) or \
                    not isinstance(attachment["size"], int) or attachment["size"] <= 0 or \
                    not re.fullmatch(re.escape("main-workspace/" + collection + "/") + r"[A-Za-z0-9._-]+", attachment["location"]) or \
                    not re.fullmatch(r"[a-f0-9]{64}", record["decompressedHash"]) or record["decompressedSize"] <= 0:
                raise ValueError("unbounded or unauthenticated translation asset")
        total += len(data)
    return {"collections": len(rows), "records": total, "catalog_hashes": "verified",
            "native_signatures": "require tests/native/check-translation-signatures.mjs on the current native product"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gecko-dir", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(gecko=args.gecko_dir), indent=2))
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"Translation asset policy failed: {error}\n")
