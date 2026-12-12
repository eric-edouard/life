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
                definitions.update(re.findall(r'const WEB_SEARCH = "([a-z_]+)"', text) * text.count("name: WEB_SEARCH,"))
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


# Exact matching lines only. A new hit in a plan, a gate or a test must fail.
# Digest the multiset, so moving lines in a document is harmless, copying one is not.
EVIDENCE = {
    "history": "0753bb26844c43d1b97d58276e4df521f2bd2bb10db31aeac13f91d612b5ee29",
    "verification fixtures": "7b08d824f76908ba91f90b547c785bb5cda09279c652996fb1733e47da29573f",
    "persistent identity": "9c17a924dd6ef9eb347b9d591368b889dcbd92fac8baf288353b11004349144b",
    "unrelated literal": "a06de2bc8f7b328f5c5dc8d84f2c883b40950ce8453c2efec8a8b9be2801912f",
}


def signature(records):
    return hashlib.sha256(json.dumps(sorted(records)).encode()).hexdigest()


def evidence(path, line, match):
    if path == "apps/server/src/test-data/model-stage-fixtures.json" and line.lstrip().startswith('"previousText":'):
        return "history"  # Each original text is also tested against its frozen v1 digest.
    if path.startswith(HISTORY) or path in {
        "scripts/gates/behaviour-renames.json", "prompts/rechecks/cli-only-digest-change.json",
        "scripts/gates/approved-drift.json", "scripts/gates/behaviour-baseline.json",
    }:
        return "history"
    if path in CHECKS or path in {"scripts/gates/naming.test.ts", "scripts/gates/prompt-source-contracts.test.ts"}:
        return "verification fixtures"
    before, after = line[:match.start()], line[match.end():]
    if before.endswith('"') and after.startswith('"') and re.search(r'\b(?:askLifeRefOf|hisAskRefOf)\([^;"{}]*"$', before):
        return "persistent identity"
    if "_" in match[0] or before.endswith("__"):
        return "active"
    if other_finish(path, line) or path == "apps/voice-server/src/voices/plotly-4.0.0.min.js":
        return "unrelated literal"
    if (before.endswith(('"', "'", "`")) and after.lstrip("\\").startswith(before[-1]) or
            re.search(r"\b(?:tool|call|invoke|nor|refuses?|both)\s+$", before, re.I) and not after.startswith("()") or
            re.match(r"\s+(?:calls?\b|refused\b|ends the agent)", after) or
            match[0] == "complain" and (before.endswith(".") or after.startswith(":"))):
        return "active"
    return "unrelated verb"


def retirement(pairs, paths, skipped):
    # Include names embedded in longer fixture identifiers and qualified calls.
    # The canonical area reader contains the old reader as a prefix.
    multi = "|".join(name for name in pairs if "_" in name)
    verbs = "|".join(name for name in pairs if "_" not in name)
    targets = "|".join(pairs.values())
    pattern = re.compile(r"(?<![A-Za-z0-9])(?!(?:" + targets + r")(?![A-Za-z0-9]))(?:" +
                         multi + r"(?![A-Za-z0-9])|(?:(?<!_)|(?<=__))(?:" + verbs + r")(?![A-Za-z0-9_]))")
    records = {category: [] for category in EVIDENCE}
    hits = collections.defaultdict(list)
    for path in paths:
        for m in pattern.finditer(path):
            hits["active"].append((path, 0, m.start()+1, m[0]))
        if path in skipped:
            continue
        text = Path(path).read_text()
        if not pattern.search(text):
            continue
        for number, line in enumerate(text.splitlines(), 1):
            for m in pattern.finditer(line):
                category = evidence(path, line, m)
                hits[category].append((path, number, m.start()+1, m[0]))
                if category in records:
                    records[category].append((path, line))
    changed = {k: signature(v) for k, v in records.items() if signature(v) != EVIDENCE[k]}
    return dict(changedEvidence=changed, unresolved=hits.pop("active", []), classified=hits)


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
        result = retirement(pairs, paths, set(skipped))
        print(json.dumps(dict(missing=missing, unexpected=unexpected, duplicates=duplicates, **result), indent=2))
        return bool(missing or unexpected or duplicates or result["unresolved"] or result["changedEvidence"])
    else:
        print(json.dumps(report, indent=2))
    return False


if __name__ == "__main__":
    sys.exit(main())
