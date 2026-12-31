"""Synthetic proof checks, with no network calls or Docker daemon."""
import gzip
import io
import json
from pathlib import Path
import tarfile
import unittest

import relay_proof as proof


def archive(name="app/relay.js", content=b"one", mode=0o644, when=1, kind=tarfile.REGTYPE):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as tar:
        item = tarfile.TarInfo(name)
        item.mtime, item.mode, item.type = when, mode, kind
        item.size = len(content)
        tar.addfile(item, io.BytesIO(content))
    return out.getvalue()


def image(base=b"bun", command="bun", **kwargs):
    blobs = {}

    def add(data, kind):
        key = proof.digest(data)
        blobs[key] = data
        return dict(mediaType=kind, digest=key, size=len(data))

    layers = [base] * proof.BASE + [archive(**kwargs)]
    config = dict(os="linux", architecture="amd64", config=dict(Cmd=[command]),
                  rootfs=dict(type="layers", diff_ids=list(map(proof.digest, layers))))
    return dict(schemaVersion=2, mediaType=proof.MANIFEST,
                config=add(json.dumps(config).encode(), proof.CONFIG),
                layers=[add(gzip.compress(data), proof.LAYER + "gzip") for data in layers]), blobs


def fingerprint(**kwargs):
    manifest, blobs = image(**kwargs)
    return proof.fingerprint("life-push", manifest, blobs.__getitem__)


class Proof(unittest.TestCase):
    def test_normalization(self):
        expected = fingerprint()
        self.assertEqual(expected, fingerprint(when=9000))
        for change in (dict(content=b"two"), dict(mode=0o755), dict(command="other"),
                       dict(base=b"other"), dict(name="app/not-relay.js")):
            self.assertNotEqual(expected, fingerprint(**change))

    def test_swapped_base_preserving_diff_id(self):
        manifest, blobs = image()
        other, replacement = image(base=b"other")
        manifest["layers"][0] = other["layers"][0]
        with self.assertRaisesRegex(ValueError, "diff ID"):
            proof.fingerprint("life-push", manifest, (blobs | replacement).__getitem__)

    def test_invalid_images(self):
        for change in (dict(name="../file"), dict(name="app/.wh.relay"), dict(kind=tarfile.SYMTYPE)):
            with self.assertRaises(ValueError):
                fingerprint(**change)
        for key in ("config", "layers"):
            manifest, blobs = image()
            desc = manifest[key] if key == "config" else manifest[key][-1]
            blobs[desc["digest"]] += b"x"
            with self.assertRaisesRegex(ValueError, "descriptor"):
                proof.fingerprint("life-push", manifest, blobs.__getitem__)

    def test_fleet(self):
        for app, folder in proof.APPS.items():
            cfg = proof.tomllib.loads(Path("apps", folder, "fly.toml").read_text())
            env = dict(cfg["env"], PRIMARY_REGION="sin", FLY_PROCESS_GROUP="app")
            mounts = [] if app == "life-push" else [dict(name="relay_data", path="/data")]
            conf = dict(init={}, env=env, mounts=mounts)
            ref = dict(digest=proof.digest(b"x"), repository=app, registry="registry.fly.io")
            m = dict(state="started", config=conf, image_ref=ref)
            self.assertEqual(proof.fleet(app, [m, dict(m, state="stopped")]), ref["digest"])
            for bad in ([], [dict(m, state="starting")],
                        [m, dict(m, image_ref=dict(ref, digest=proof.digest(b"y")))],
                        [dict(m, image_ref=dict(ref, digest="tag"))]):
                with self.assertRaises(ValueError):
                    proof.fleet(app, bad)
            for change in (dict(env={}), dict(init={"cmd": ["other"]}), dict(files=[{}]),
                           dict(mounts=[dict(name="relay_data", path="/app")])):
                with self.assertRaises(ValueError):
                    proof.fleet(app, [dict(m, config=conf | change)])

    def test_receipt_requires_both(self):
        built = {a: proof.digest(a.encode()) for a in proof.APPS}
        seen = {a: dict(fingerprint=v) for a, v in built.items()}
        proof.compare(built, seen)
        with self.assertRaises(ValueError):
            proof.compare({}, {})
        with self.assertRaises(ValueError):
            proof.compare(built, seen | {"life-push": seen["hostedbyme"]})

    def test_secret_only_in_observation(self):
        workflow = Path(".github/workflows/relay-proof.yml").read_text()
        build, tail = workflow.split("  observe:\n")
        observe, publish = tail.split("  publish:\n")
        self.assertNotIn("secrets.", build + publish)
        self.assertEqual(observe.count("secrets."), 1)
        self.assertIn("environment: relay-observation", observe)
        self.assertIn("refs/heads/main", observe)
        self.assertNotIn(": write", build + observe)
        self.assertIn("needs: [build, observe]", publish)


if __name__ == "__main__":
    unittest.main()
