"""Dry run: python3 tools/life-naming.py > /tmp/tool-inventory.json
Preview: python3 tools/life-naming.py --patch /tmp/tool-inventory.json > /tmp/tools.diff
After the coordinated switch: python3 tools/life-naming.py --verify
Never executes a tool, writes a file, or reads owner data.
"""
import argparse
import collections
import difflib
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

PLAN = "plan/2026-12-12-life-naming.md"
CHECKS = {"tools/life-naming.py", "tools/test_life_naming.py"}
HISTORY = ("plan/", "docs/plans/", "docs/research/", "docs/handoff/", "openspec/changes/archive/")
REGISTRATION = re.compile(r'^\s*name: "([a-z0-9_]+)",', re.M)
IDENTITY = re.compile(r'\b(?:askLifeRefOf|hisAskRefOf)\(')


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def mapping(plan):
    renamed, kept = plan.split("## A. Every tool\n", 1)[1].split("## B.", 1)[0].split("### Keep these names", 1)
    rows = re.findall(r'^\| `(\w+)` +\| `(\w+)` +\|', renamed, re.M)
    unchanged = re.findall(r'^\| `(\w+)` +\|', kept, re.M)
    names = [name for pair in rows for name in pair] + unchanged
    if len(rows) != 35 or len(unchanged) != 37 or len(set(names)) != len(names):
        raise ValueError("Expected the approved 35 changes and 37 unchanged tools without duplicates or chains")
    return dict(rows), unchanged


# These are unrelated operations with the same English verb. Match the
# local expression, so a new tool invocation in the same file still fails.
def other_finish(path, line):
    if path.endswith(".swift") and line.lstrip().startswith("//"):
        return "`finish`" in line and path.endswith((
            "/DrainCoordinator+Drain.swift", "/LiveWords.swift", "/MemoryAudioAssetTests.swift",
            "/DictationCapture.swift", "/Setup.swift"))
    if path.endswith("/mac-link.test.ts"):
        return 'ends.push("finish")' in line or 'stream.ends).toEqual(["finish"])' in line
    return path.endswith("/2026-11-26-original-components.md") and "(`finish`, `:716`)" in line


def disposition(path, line, match):
    if path in CHECKS:
        return "verification fixtures"
    if path.startswith(HISTORY):
        return "history"
    if path.startswith("prompts/"):
        return "version or recheck"
    if path == "docs/prompts.md":
        return "regenerate"
    if IDENTITY.search(line[:match.start()]):
        return "persistent identity"
    if path.endswith(("-baseline.json", "approved-drift.json", ".min.js")):
        return "review evidence or vendor"
    if match[0] == "finish" and other_finish(path, line) and not line[:match.start()].endswith("__"):
        return "unrelated verb"
    if match[0] in ("finish", "complain"):
        before, after = line[:match.start()], line[match.end():]
        if not (before.endswith("__") or
                (before.endswith(('"', "'", "`")) and after.startswith(before[-1])) or
                (before.endswith("\\`") and after.startswith("\\`"))):
            return "check meaning"
    return "replace"


def scan(pairs, paths):
    # A single pass preserves original offsets, including for several calls on one line.
    pattern = re.compile(r"(?:(?<![a-zA-Z0-9_])|(?<=__))(?:" + "|".join(pairs) + r")(?![a-zA-Z0-9_])")
    files, skipped, changes, definitions = {}, [], {}, collections.Counter()
    for path in paths:
        file = Path(path)
        if file.is_symlink() or not file.is_file():
            raise ValueError(f"Unsupported or missing tracked path: {path}")
        data = file.read_bytes()
        if (file.suffix.lower() in {".png", ".jpg", ".ogg", ".ttf", ".bin", ".m4a", ".ico", ".jar", ".wav", ".onnx"}
                or path == "apps/server/src/test-data/restic-empty/config"):
            skipped.append(path)
            continue
        if b"\0" in data[:8192]:
            raise ValueError(f"Unclassified binary: {path}")
        text = data.decode()
        if path.endswith("-tools.ts") and path.startswith("apps/server/src/"):
            definitions.update(REGISTRATION.findall(text))
            if path.endswith("/pi/web-tools.ts") and "name: WEB_SEARCH," in text:
                definitions.update(re.findall(r'const WEB_SEARCH = "([a-z_]+)"', text))
        if not pattern.search(text):
            continue
        hits, output = [], []
        for number, line in enumerate(text.splitlines(keepends=True), 1):
            def replace(match):
                action = disposition(path, line, match)
                hits.append([number, match.start()+1, match[0], action])
                return pairs[match[0]] if action == "replace" else match[0]
            output.append(pattern.sub(replace, line))
        files[path] = {"sha256": hashlib.sha256(data).hexdigest(), "hits": hits}
        if text != "".join(output):
            changes[path] = (text.splitlines(keepends=True), output)
    return files, skipped, changes, definitions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--patch", type=Path)
    mode.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    pairs, kept = mapping(Path(PLAN).read_text())
    paths = git("ls-files", "-z").rstrip("\0").split("\0")
    files, skipped, changes, definitions = scan(pairs, paths)
    switched = set(pairs.values()) <= definitions.keys()
    expected = set(kept) | {"web_search", "web_fetch"} | set(pairs.values() if args.verify or switched else pairs)
    unexpected = sorted(definitions.keys() - expected)
    duplicates = sorted(name for name, count in definitions.items() if count > 1)
    missing = sorted(expected - definitions.keys())
    counts = collections.Counter(hit[3] for f in files.values() for hit in f["hits"])
    report = dict(revision=git("rev-parse", "HEAD").strip(), pairs=pairs, tracked=len(paths),
                  binary=skipped, missing=missing, unexpected=unexpected, duplicates=duplicates, counts=counts, files=files)
    if args.patch:
        if report != json.loads(args.patch.read_text()) or git("status", "--porcelain", "-uno"):
            raise ValueError("The dry run or tracked tree changed. Reconcile and scan again.")
        if missing or unexpected or duplicates:
            raise ValueError("Missing source or existing destination registration")
        for path, (before, after) in changes.items():
            for line in difflib.unified_diff(before, after, "a/"+path, "b/"+path):
                sys.stdout.write(line if line.endswith("\n") else line+"\n\\ No newline at end of file\n")
    elif args.verify:
        # Independently inspect all tracked text, including filenames and embedded prefixes.
        old = set(pairs)
        unresolved = []
        for path in paths:
            if path.startswith(HISTORY) or path in skipped or path in CHECKS:
                continue
            for index, line in enumerate([path, *Path(path).read_text().splitlines()]):
                for token in re.findall(r"[A-Za-z0-9_]+", line):
                    name = token.split("__")[-1]
                    if name == token == "finish" and other_finish(path, line):
                        continue
                    if name in old and (name not in ("finish", "complain") or
                            token != name or "Tool finish not found" in line or re.search(r'["\x27`]' + name + r'["\x27`]', line)):
                        unresolved.append((path, index, name))
        print(json.dumps(dict(missing=missing, unexpected=unexpected, duplicates=duplicates, unresolved=unresolved), indent=2))
        return bool(missing or unexpected or duplicates or unresolved)
    else:
        print(json.dumps(report, indent=2))
    return False


if __name__ == "__main__":
    sys.exit(main())
