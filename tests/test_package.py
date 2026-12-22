import io
import json
import tarfile
import unittest
from pathlib import Path

from ops.check_package import ALLOWED, CONFIGURED, public_manifest, scan, unique, validate_manifest


def fixture(extra=None, content=b"test", manifest=None):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as tar:
        for name in sorted(ALLOWED) + ([extra] if extra else []):
            data = (manifest or json.dumps(public_manifest()).encode()) if name.endswith("package.json") else content
            item = tarfile.TarInfo(name)
            item.size = len(data)
            tar.addfile(item, io.BytesIO(data))
    return output.getvalue()


class CandidateTest(unittest.TestCase):
    def test_reject_aliases_undeclared_metadata_and_ambiguous_manifests(self):
        metadata = json.loads(Path("packages/ui/package.json").read_bytes())
        for key, value in [("dependencies", {"clsx": "npm:other@1.0.0"}),
                           ("devDependencies", {"private-module": "1.0.0"}),
                           ("scripts", {"test": "unexpected"}), ("publishConfig", {"tag": "other"}),
                           ("author", {"name": "private"})]:
            with self.assertRaises(ValueError):
                validate_manifest({**metadata, key: {**metadata.get(key, {}), **value}})
        with self.assertRaises(ValueError):
            json.loads('{"name":"a","name":"b"}', object_pairs_hook=unique)

    def test_allow_exact_and_reject_additions(self):
        self.assertEqual(len(scan(fixture())["files"]), 5)
        for name in ["package/README.md", "package/../secret", "package/file.map"]:
            with self.assertRaises(ValueError):
                scan(fixture(name))

    def test_project_only_reviewed_fields(self):
        metadata = json.loads(Path("packages/ui/package.json").read_bytes())
        self.assertEqual(public_manifest(), validate_manifest({**metadata, "devDependencies": CONFIGURED}))
        self.assertFalse({"devDependencies", "scripts"} & set(public_manifest()))
        for manifest in [
            metadata,
            {**public_manifest(), "scripts": {}},
            {**public_manifest(), "sideEffects": 0},
            {**public_manifest(), "peerDependencies": {"react": "*"}},
            {**public_manifest(), "exports": {".": {"import": "./dist/index.js", "types": "./dist/index.d.ts"}}},
        ]:
            with self.assertRaises(ValueError):
                scan(fixture(manifest=json.dumps(manifest).encode()))
        with self.assertRaises(ValueError):
            scan(fixture(manifest=b'{"name":"x",' + json.dumps(public_manifest()).encode()[1:]))

    def test_internal_paths_and_generated_dependency_lines(self):
        for content in (b"@vector-lab/motion", b"workspace:*", b"packages/private/dist",
                        b"apps/web", b"// src/index.tsx", b"../other", b"tsconfig.json"):
            with self.assertRaises(ValueError):
                scan(fixture(content=content))

    def test_local_only(self):
        blob = fixture(content=b"fictional-build-only")
        self.assertTrue(scan(blob))
        with self.assertRaises(ValueError):
            scan(blob, [b"fictional-build-only"])
        for bad in [b"broken", blob[:-50], fixture(content=b"//# sourceMappingURL=hidden")]:
            with self.assertRaises(Exception):
                scan(bad)
