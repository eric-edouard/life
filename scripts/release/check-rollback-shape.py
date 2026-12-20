"""Read the final feeds and ZIP members without extracting or running either app."""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import stat
import sys
import xml.etree.ElementTree as ET
import zipfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def only(items, label):
    values = list(items)
    require(len(values) == 1, f"Expected exactly one {label}")
    return values[0]


def check_resource(package, path, shape, version):
    def installed(entry):
        name = entry.filename.replace("\\", "/")
        # Velopack removes lib/<target>/ when installing a Full package.
        if package.suffix == ".nupkg":
            return re.sub(r"^lib/[^/]+/", "", name) if name.startswith("lib/") else ""
        return name

    with zipfile.ZipFile(package) as archive:
        if package.suffix == ".nupkg":
            spec = only((e for e in archive.namelist() if e.endswith(".nuspec")), "package manifest")
            metadata = ET.fromstring(archive.read(spec)).find("{*}metadata")
            require(metadata is not None and metadata.findtext("{*}id") == "LifeApp"
                    and metadata.findtext("{*}version") == version, "Wrong Full package identity")
        else:
            info_file = only((e for e in archive.infolist()
                              if e.filename == "Life.app/Contents/Info.plist"), "Info.plist")
            info = plistlib.loads(archive.read(info_file))
            require(info["CFBundleVersion"] == version, "Wrong Mac bundle version")
        entry = only((e for e in archive.infolist()
                      if installed(e).casefold() == path.casefold()), path)
        require(installed(entry) == path
                and not stat.S_ISLNK(entry.external_attr >> 16)
                and entry.file_size == 64 and archive.read(entry) == shape.encode("ascii"),
                f"Wrong rollback resource in {package.name}")


def check_mac(dist, version, shape, repo):
    feed = dist / "updates/appcast.xml"
    namespace = only((uri for _, (prefix, uri) in ET.iterparse(feed, events=["start-ns"])
                      if prefix == "sparkle"), "Sparkle namespace")
    ns = "{" + namespace + "}"
    items = ET.parse(feed).findall("./channel/item")
    item = only((i for i in items if i.findtext(ns + "version") == version), "release item")
    only(item.findall(ns + "version"), "release version")
    require(only(item.findall(ns + "rollbackShape"), "rollbackShape").text == shape,
            "Wrong appcast rollback shape")
    enclosure = only(item.findall("enclosure"), "enclosure")
    package = dist / f"Life-{version}.zip"
    require(enclosure.get("url") == f"https://github.com/{repo}/releases/download/v{version}/{package.name}"
            and enclosure.get("length") == str(package.stat().st_size), "Wrong Mac enclosure")
    check_resource(package, "Life.app/Contents/Resources/rollback-shape.txt", shape, version)
    return enclosure.attrib[ns + "edSignature"]


def check_windows(folder, version, shape):
    feed = json.loads((folder / "releases.win.json").read_text(encoding="utf-8"))
    asset = only((a for a in feed["Assets"] if a["PackageId"] == "LifeApp"
                  and a["Type"] == "Full" and a["Version"] == version), "Full asset")
    package = only(folder.glob("*-full.nupkg"), "Full package")
    require(asset["FileName"] == package.name and asset["RollbackShape"] == shape
            and asset["Size"] == package.stat().st_size, "Wrong Full package metadata")
    digest = hashlib.sha256()
    with package.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    require(digest.hexdigest() == asset["SHA256"].lower(), "Wrong Full package digest")
    check_resource(package, "resources/rollback-shape.txt", shape, version)


if __name__ == "__main__":
    _, root, version, shape, repo, windows, mac = sys.argv
    dist = Path(root)
    if windows == "success":
        check_windows(dist / "windows", version, shape)
    else:
        require(windows == "skipped" and not (dist / "windows").exists(), "Unexpected Windows assets")
    if mac == "success":
        print(check_mac(dist, version, shape, repo))
    else:
        require(mac == "skipped" and windows == "success"
                and not (dist / "updates").exists() and not list(dist.glob("Life-*")),
                "Unexpected Mac assets or no new package")
