"""Compare the two Fly images with fresh OCI builds. Never run or extract an image."""
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import urllib.request

APPS = {"life-push": "push-relay", "hostedbyme": "web-relay"}
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
CONFIG = "application/vnd.oci.image.config.v1+json"
LAYER = "application/vnd.oci.image.layer.v1.tar+"
BASE = 7
LIMIT = 512 * 1024 * 1024


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def compact(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def valid(value):
    return isinstance(value, str) and re.fullmatch(r"sha256:[a-f0-9]{64}", value)


def checked(data, descriptor):
    require(len(data) == descriptor["size"] and digest(data) == descriptor["digest"],
            "OCI descriptor mismatch")
    return data


def files(stream):
    entries = {}
    with tarfile.open(fileobj=stream, mode="r:") as archive:
        for item in archive:
            path = PurePosixPath(item.name)
            require(not path.is_absolute() and ".." not in path.parts and path.parts
                    and str(path) == item.name and item.name not in entries
                    and not path.name.startswith(".wh.") and not item.sparse
                    and not set(item.pax_headers) - {"mtime", "ctime", "atime"}
                    and item.type in (tarfile.DIRTYPE, tarfile.REGTYPE, tarfile.AREGTYPE),
                    "unsupported or duplicate relay layer entry")
            content = None if item.isdir() else digest(archive.extractfile(item).read())
            entries[item.name] = [item.mode, item.uid, item.gid, content]
        require(entries and not stream.read().strip(b"\0"), "empty or trailing layer data")
    return digest(compact(entries).encode())


def layer(blob, kind, expected, base):
    require(kind in (LAYER + "gzip", LAYER + "zstd"), "unexpected layer compression")
    # Keep decompressed bytes off the Python heap. Never unpack paths to the runner.
    with tempfile.TemporaryFile() as output:
        subprocess.run(["gzip" if kind.endswith("gzip") else "zstd", "-dc"],
                       input=blob, stdout=output, stderr=subprocess.DEVNULL,
                       check=True, timeout=60, env={"PATH": os.environ["PATH"]})
        require(output.tell() <= LIMIT, "oversize layer")
        output.seek(0)
        actual = "sha256:" + hashlib.file_digest(output, "sha256").hexdigest()
        require(actual == expected, "layer differs from claimed diff ID")
        output.seek(0)
        return actual if base else files(output)


def fingerprint(app, manifest, read):
    def blob(desc):
        require(valid(desc["digest"]) and 0 < desc["size"] <= LIMIT, "invalid descriptor")
        return checked(read(desc["digest"]), desc)

    require(manifest["schemaVersion"] == 2 and manifest["mediaType"] == MANIFEST
            and manifest["config"]["mediaType"] == CONFIG, "unsupported image")
    config = json.loads(blob(manifest["config"]))
    require(config["os"] == "linux" and config["architecture"] == "amd64"
            and not config["config"].get("Volumes") and config["rootfs"]["type"] == "layers",
            "unexpected platform or volumes")
    layers = manifest["layers"]
    ids = config["rootfs"]["diff_ids"]
    require(len(layers) == len(ids) == BASE + (1 if app == "life-push" else 2),
            "unexpected layer count")
    hashes = [layer(blob(desc), desc["mediaType"], ids[i], i < BASE)
              for i, desc in enumerate(layers)]
    return digest(compact([config["os"], config["architecture"], config["config"], hashes]).encode())


def build(app, directory):
    def read(key):
        require(valid(key), "bad OCI path")
        return (directory / "blobs/sha256" / key[7:]).read_bytes()

    [desc] = json.loads((directory / "index.json").read_bytes())["manifests"]
    manifest = json.loads(checked(read(desc["digest"]), desc))
    return fingerprint(app, manifest, read)


def fleet(app, machines):
    cfg = tomllib.loads(Path("apps", APPS[app], "fly.toml").read_text())
    require(cfg["app"] == app and machines, "missing fleet")
    env = dict(cfg["env"], PRIMARY_REGION=cfg["primary_region"], FLY_PROCESS_GROUP="app")
    mounts = [(cfg["mounts"]["source"], cfg["mounts"]["destination"])] if "mounts" in cfg else []
    digests = set()
    for machine in machines:
        ref, conf = machine["image_ref"], machine["config"]
        require(machine["state"] in ("started", "stopped") and ref["registry"] == "registry.fly.io"
                and ref["repository"] == app and valid(ref["digest"]), "unexpected machine image")
        require(conf["init"] == {} and not conf.get("files") and conf["env"] == env
                and [(m["name"], m["path"]) for m in conf.get("mounts", [])] == mounts,
                "unexpected machine overrides")
        digests.add(ref["digest"])
    require(len(digests) == 1, "mixed fleet")
    return digests.pop()


def observe(app, token):
    # Only these two fixed services receive the read-only credential, never redirected blob stores.
    def get(url, auth):
        request = urllib.request.Request(url)
        request.add_unredirected_header("Authorization", auth)
        if "/manifests/" in url:
            request.add_header("Accept", MANIFEST)
        with urllib.request.urlopen(request, timeout=45) as response:
            require(response.status == 200 and not response.headers.get("Link"), "partial response")
            data = response.read(LIMIT + 1)
            require(len(data) <= LIMIT, "oversize response")
            return data

    machines = json.loads(get(f"https://api.machines.dev/v1/apps/{app}/machines", "Bearer " + token))
    key = fleet(app, machines)
    observed = datetime.datetime.now(datetime.timezone.utc).isoformat()
    auth = "Basic " + base64.b64encode(("x:" + token).encode()).decode()
    url = f"https://registry.fly.io/v2/{app}/"
    data = get(url + "manifests/" + key, auth)
    require(digest(data) == key, "wrong registry manifest")
    value = fingerprint(app, json.loads(data), lambda d: get(url + "blobs/" + d, auth))
    return dict(observed=observed, machines=len(machines), image=key, fingerprint=value)


def compare(built, seen):
    require(built.keys() == seen.keys() == APPS.keys(), "missing relay")
    for app in APPS:
        require(valid(built[app]) and built[app] == seen[app]["fingerprint"],
                f"{app} differs from source")


def main(mode):
    if mode == "build":
        print(compact({a: build(a, Path(sys.argv[2], folder)) for a, folder in APPS.items()}))
    elif mode == "observe":
        token = os.environ.pop("FLY_READ_TOKEN")
        require(token, "missing Fly credential")
        print(compact({a: observe(a, token) for a in APPS}))
    elif mode == "compare":
        seen = json.loads(os.environ["OBSERVED"])
        compare(json.loads(os.environ["BUILT"]), seen)
        receipt = dict(source=os.environ["GITHUB_SHA"], run=os.environ["GITHUB_RUN_ID"],
                       attempt=os.environ["GITHUB_RUN_ATTEMPT"], relays=seen)
        Path("relay-proof.json").write_bytes(compact(receipt).encode())
    else:
        raise ValueError("unknown mode")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as error:
        # Never echo HTTP response bodies, redirect URLs or raw machine configurations.
        if sys.argv[1] == "observe":
            sys.exit("Fly observation failed: " + (str(error) if type(error) is ValueError else type(error).__name__))
        raise
