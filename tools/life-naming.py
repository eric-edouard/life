"""Dry run: python3 tools/life-naming.py > /tmp/tool-inventory.json
Preview: python3 tools/life-naming.py --patch /tmp/tool-inventory.json > /tmp/tools.diff
After the coordinated switch: python3 tools/life-naming.py --verify
Contract retirement inventory (reporting mode): python3 tools/life-naming.py --desk-inventory
Contract retirement strict check (post-M19): python3 tools/life-naming.py --desk-check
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
CHECKS = {"tools/naming-evidence.json", "tools/life-naming.py", "tools/test_life_naming.py"}
HISTORY = ("plan/", "docs/plans/", "docs/research/", "docs/handoff/", "openspec/changes/archive/")
BINARY_EXTENSIONS = {".png", ".webp", ".jpg", ".ogg", ".ttf", ".woff2", ".bin", ".m4a", ".ico", ".jar", ".wav", ".onnx", ".caf"}
BINARY_PATHS = {"apps/server/src/test-data/restic-empty/config", "scripts/release/installer.tiff"}
REGISTRATION = re.compile(r'^\s*name: "([a-z0-9_]+)",', re.M)
IDENTITY = re.compile(r'\b(?:askLifeRefOf|hisAskRefOf)\(')

DESK_RAW = re.compile(r"desk", re.I)
DESK_TOKEN = re.compile(r"[A-Za-z0-9_-]*desk[A-Za-z0-9_-]*", re.I)
DESKTOP_SUB = re.compile(r"desktop", re.I)
ACCIDENTAL_CAMEL = re.compile(r"(?<=[a-z])des(?=K)")
DESK_ORDINARY_PROSE = re.compile(
    r"\b(?:front|reception|check-in|hotel|concierge|lobby|help|service|info(?:rmation)?|"
    r"standing|writing|study|wooden|corner)\s+desks?\b"
    r"|\b(?:at|on|under|behind|from|to)\s+(?:my|her|their|a)\s+desk\b",
    re.I,
)
# Literal-anchored prefilter for non-desk D23-D25/D33/N1-N4 contracts (fast C scan, no leading wildcards).
CONTRACT_OTHER_RAW = re.compile(r"[dD]oors|decision|billed|equivalent|reported|\"ok\"|'ok'|\bcase\s+\.?ok\b")
CONTRACT_OTHER_SCAN = re.compile(
    r"(?P<n1_doors>(?<![A-Za-z0-9_])[dD][oO][oO][rR][sS](?![A-Za-z0-9_]))"
    r"|(?P<n2_store_decision>\b(?:decision_owner(?:_by_assignment)?|spending_stop_decision|decision_id|decisionOwner|spendingStopDecision|decisionId)\b)"
    r"|(?P<n3_decisions_jsonl>\bdecisions\.jsonl\b)"
    r"|(?P<d33_notification>\b(?:seen-decisions\.json|watch\.decisions|life\.decision(?:\.[A-Za-z0-9_.-]+)?|decision(?:Life|Client)|life-decisions|decision\.(?:new|answered|withdrawn|lapsed|revision_asked|asked|sent_back|push_accepted)|decisions\.removed)\b)"
    r"""|(?P<n4_network_reach_ok>["']state["']\s*:\s*["']ok["']|\bstate\s*(?::|===?)\s*["']ok["']|\breach\(["']ok["']\)|\bnetwork_reach\b[^\n]*["']ok["']|\bcase\s+\.?ok\b(?:\s*=\s*"ok"|\s*[,:]))"""
    r"""|(?P<n4_cost_fields>(?<=["'`.])(?:billed|equivalent|reported)(?=["'`]|[^A-Za-z0-9_]|$)|(?<![A-Za-z0-9_-])(?:billed|equivalent|reported)(?=\s*:(?!=)))"""
    r"""|(?P<n4_decision_payload>(?<=complaint\.)decision\b|(?<=complaint\[")decision(?="\])|(?<=memory )decisions\b|(?<=["'])decisions?(?=["']\s*\])|(?<=["'])decisions(?=["']\s*:)|(?<=kind: ")decision(?=")|(?<=["'])decision(?=["']\s*:)|(?<=@SerialName\(")decision(?="\))|(?<=userInfoKey = ")decision(?=")|(?<=o\[")decision(?="\])|(?<=\[")decision(?=":\s)|(?<=read_contested_request", \{ )decision(?=\s*\})|(?<![A-Za-z0-9_-])decision(?=\s*:(?!=)))"""
)
CODING_KEYS_DECISION = re.compile(r"\bCodingKeys\b[^\n]*\b(decisions?)\b")
PATH_CONTRACT_SCAN = re.compile(
    r"(?P<n1_doors>(?<![A-Za-z0-9_])[dD][oO][oO][rR][sS](?![A-Za-z0-9_]))"
    r"|(?P<n2_store_decision>\b(?:decision_owner|spending_stop_decision|decision_id)\b)"
    r"|(?P<n3_decisions_jsonl>\bdecisions\.jsonl\b)"
    r"|(?P<d33_notification>\b(?:seen-decisions\.json|watch\.decisions|life\.decision(?:\.[A-Za-z0-9_.-]+)?|decision(?:Life|Client)|life-decisions)\b)"
)

# Truly immutable frozen baseline snapshots and opaque case-id ledger only.
# Live baseline consumers (fallow-policy-baseline.json, behaviour-renames.json values, approved-drift.json key/after)
# are never frozen as immutable evidence.
IMMUTABLE_EVIDENCE_FILES = {
    "scripts/gates/behaviour-baseline.json",
    "prompts/rechecks/cli-only-digest-change.json",
    "scripts/gates/inline-regression-cases.json",
}
BEHAVIOUR_RENAMES = "scripts/gates/behaviour-renames.json"
APPROVED_DRIFT_DIR = "scripts/gates/approved-drift/"
APPROVED_DRIFT_FIELD = re.compile(r'^\s*"(after|before|key|ruling)":')
def is_approved_drift(path):
    return path.startswith(APPROVED_DRIFT_DIR) and path.endswith(".json")


VENDOR_MIN = "apps/voice-server/assets/plotly-4.0.0.min.js"

WEB_RELAY_FILES = {
    "apps/web-relay/relay.ts",
    "apps/web-relay/signup.ts",
    "apps/web-relay/signup.test.ts",
    "scripts/gates/relay-wire.test.ts",
}
WEB_RELAY_TOKENS = {"signupDesk", "deskWith", "Desk", "desk"}
WEB_RELAY_EXPR = re.compile(
    r'signupDesk\b|deskWith\b|Pick<Desk, "answer">|type Desk = ReturnType<typeof signupDesk>|'
    r'\bdesk\.answer\(|(?:serveMac|answerStream|serveSignups)\([^)]*\bdesk\b|'
    r'expect\(desk\)\.toBeDefined\(\)|\{[^}]*\bdesk\b[^}]*\} = deskWith\(|return \{[^}]*\bdesk\b[^}]*\};'
)
ONBOARDING_CSS = "docs/design/2026-11-28-onboarding/index.html"
MIGRATION_SCHEMA = "apps/server/src/agent-service/test-support/desk-store-v2.sql"
MIGRATION_SCHEMA_REFS = {"apps/server/src/agent-service/store/store-step.test.ts", "docs/health/map.json"}
DATED_DESIGN_RECORD = "docs/design/2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md"
HEALTH_CRITERION_FILES = {"docs/health/map.json", "docs/health/gates.md", "scripts/gates/ts-probes.json"}
CONFIG_FILES = {
    "oxlint.config.ts", "oxfmt.config.ts", ".fallowrc.json", "package.json", "tsconfig.json",
    "bunfig.toml", ".work-on-code.json", "sgconfig.yml", ".swiftlint.yml",
}
TEST_PATH_MARKERS = (".test.", "/Tests/", "/test/", "/test-support/", "/test-data/", "/LifeE2E/")

# Contextual matchers for non-desk contracts (active vs unrelated vs investigate).
DOORS_MERGE_SCRIPT = re.compile(
    r'scripts\\?/doors(?:/|\\/|")|join\(import\.meta\.dir, "\.\./doors"|\(bench, doors, e2e,'
)
DOORS_ACTIVE_CRED = re.compile(r'desk/doors|agent-service/doors|["\'`]doors["\'`]|(?<!scripts/)doors/', re.I)
DOORS_ORDINARY_PROSE = re.compile(
    r"\b(?:its|his|three|two|all|the|terminal['’]s|memory['’]s)\s+(?:three\s+)?doors\b", re.I
)
SPENDING_PATH = re.compile(
    r"spending|money-tools|spends(?:\.test)?\.ts|run-log|source-use|"
    r"agent-tools\.ts|fixtures/(?:wire/life|design)/read_(?:model_spending|matter|registered_agents)|"
    r"^docs/(?:SCHEMA|glossary|operations)\.md$|^docs/glossary/[^/]+\.md$"
)
SPENDING_LINE = re.compile(
    r'amountOf\(|basis["\']?\s*:|meteredUsageCost|estimatedListPriceCost|hasCompleteCostData|'
    r'billedUsd|equivalentUsd|"currency"\s*:\s*"USD"|tokens.*reported|reported.*tokens|spending'
)
MESSAGING_REACH_PATH = re.compile(
    r"ChatWire|ChatRowLines|ChatSendsTests|MessageActsTests|apps/server/src/host/(?:messaging|bridges)/|"
    r"messaging-tools-test-harness|fixtures/wire/life/read_(?:chat_list|messaging_chat_page)"
)
MESSAGING_REACH_LINE = re.compile(
    r'\b(?:network_reach|networkReach|recordNetworkReaches|reach)\b|case ok = "ok"|case \.ok, \.unknown'
)
UNRELATED_OK_LINE = re.compile(
    r'\b(?:read|work|r|agentService|file|res|result|out|row|check|status|reply|entry|item|turn|step|state|lines|service)\??\.state\s*===?\s*["\']ok["\']|'
    r'\{\s*state:\s*"ok"[;,]\s*(?:value|result)\b|\{\s*state:\s*"ok"\s*\|\s*"failed"'
)
UNRELATED_OK_FILES = ("StateGlyph.swift", "StatusLine.swift", "RegisteredAgent.swift")
DECISION_WIRE_PATH = re.compile(
    r"^fixtures/(?:wire/life|design)/|OwnerRequestNotification|NotificationRoute|RequestThreadItem|"
    r"MainSessionWire|LifeAPI\.kt|work-tools\.ts|agent-tool-(?:server|caller)|owner-request|"
    r"AnswerWordsTests|AskAnswerTests|ComposerAndAskScreenTests|LifeActionsTests|"
    r"ChatStripTests|QuotedFileTests|ThreadRequestsTests|WakeLineTests|life-thread|"
    r"submit-owner-request|answer-submitted-request|submitted-request"
)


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
    if path == "apps/mac/Sources/LifeAppCore/SetupProgress.swift":
        return line.strip() in {
            'recordLocal(step: "finish", outcome: "ok")',
            '_ = await run(["settings", "setup-report", "finish"])',
        }
    if path == "apps/mac/Tests/LifeAppCoreTests/SetupProgressTests.swift":
        return line.strip() in {
            '#expect(events.count == 7 && events.last == ["finish"])',
            '["finish"],',
        }
    if path == "apps/server/src/host/setup/setup-reporting.ts":
        return line.strip() in {
            '* Post-pair `address` / `web-address-read` events stay active until `finish` closes setup (or opt-out); any other',
            'if (args.length === 1 && args[0] === "finish") {',
        }
    if path == "apps/server/src/host/setup/setup-reporting.test.ts":
        return line.strip() == 'expect(reporter.mac(["finish"])).toBe("finished");'
    if path == "apps/server/src/host/connector/mac-link.ts":
        return line.strip() == 'send: Pick<SendStream, "finish" | "reset" | "writeAll">;'
    if path == "apps/server/src/host/connector/mac-link.test.ts":
        return line.strip() in {
            'finish: () => Promise.resolve(ends.push("finish")),',
            'expect(stream.ends).toEqual(["finish"]);',
            'ends.push("finish");', 'ends: ["finish"],',
        }
    if path == "scripts/gates/check-outcome.ts":
        return line.strip() == 'eventKind: "finish",'
    if path == "scripts/gates/check-logger-v2.test.ts":
        return line.strip() == '(e) => e.eventKind === "finish" && e.result === "preflight_failed"'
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
    if path.endswith(("-baseline.json", ".min.js")) or is_approved_drift(path):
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


def read_tracked_text(path, skipped):
    file = Path(path)
    if file.is_symlink() or not file.is_file():
        raise ValueError(f"Unsupported or missing tracked path: {path}")
    if file.suffix.lower() in BINARY_EXTENSIONS or path in BINARY_PATHS:
        skipped.append(path)
        return None
    data = file.read_bytes()
    if b"\0" in data[:8192]:
        raise ValueError(f"Unclassified binary: {path}")
    return data, data.decode()


def scan(pairs, paths):
    # A single pass preserves original offsets, including for several calls on one line.
    pattern = re.compile(r"(?:(?<![a-zA-Z0-9_])|(?<=__))(?:" + "|".join(pairs) + r")(?![a-zA-Z0-9_])")
    files, skipped, changes, definitions = {}, [], {}, collections.Counter()
    for path in paths:
        loaded = read_tracked_text(path, skipped)
        if loaded is None:
            continue
        data, text = loaded
        if path.endswith("-tools.ts") and path.startswith("apps/server/src/"):
            definitions.update(REGISTRATION.findall(text))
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
    "history": "206573844c11438cb92ee5cd24301cc33ecb54a3f271309abc5bad05798c45c9",
    "verification fixtures": "7a69842cbedb3f2d189870b116e413a4598650c74ec00df2f59477044fe81cdb",
    "persistent identity": "523eb49696214e12064814806499ee4a90f566bd712530ee7ab732d6bece91fa",
    "unrelated literal": "e8a33b22e2c3fecdf21a3d70cceb8d3ce897d4753ef0aa1c5e20b290702ea4fb",
}


def signature(records):
    return hashlib.sha256(json.dumps(sorted(records)).encode()).hexdigest()


def evidence(path, line, match):
    if path == "apps/server/src/test-data/model-stage-fixtures.json" and line.lstrip().startswith('"previousText":'):
        return "history"  # Each original text is also tested against its frozen v1 digest.
    if path.startswith(HISTORY) or is_approved_drift(path) or path in {
        "scripts/gates/behaviour-renames.json", "prompts/rechecks/cli-only-digest-change.json",
        "scripts/gates/behaviour-baseline.json",
    }:
        return "history"
    if path in CHECKS or path in {"scripts/gates/naming.test.ts", "scripts/gates/prompt-source-contracts.test.ts"}:
        return "verification fixtures"
    before, after = line[:match.start()], line[match.end():]
    if before.endswith('"') and after.startswith('"') and re.search(r'\b(?:askLifeRefOf|hisAskRefOf)\([^;"{}]*"$', before):
        return "persistent identity"
    if "_" in match[0] or before.endswith("__"):
        return "active"
    if other_finish(path, line) or path == "apps/voice-server/assets/plotly-4.0.0.min.js":
        return "unrelated literal"
    if (before.endswith(('"', "'", "`")) and after.lstrip("\\").startswith(before[-1]) or
            re.search(r"\b(?:tool|call|invoke|nor|refuses?|both)\s+$", before, re.I) and not after.startswith("()") or
            re.match(r"\s+(?:calls?\b|refused\b|ends the agent)", after) or
            match[0] == "complain" and (before.endswith(".") or after.startswith(":"))):
        return "active"
    return "unrelated verb"


def retired_symbols(pairs):
    # Simple verbs are ordinary identifiers too. Their tool uses are checked in retirement.
    names = []
    for name in pairs:
        first, *rest = name.split("_")
        if rest:
            names.extend((name.upper(), first + "".join(part.title() for part in rest)))
    return re.compile(r"\b(?:" + "|".join(map(re.escape, names)) + r")\b")


def retirement(pairs, paths, skipped):
    symbols = retired_symbols(pairs)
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
            category = "history" if path.startswith(HISTORY) else "active"
            hits[category].append((path, 0, m.start()+1, m[0]))
            if category in records:
                records[category].append((path, "<path>"))
        if path in skipped:
            continue
        text = Path(path).read_text()
        check_symbols = not path.startswith(HISTORY) and path not in CHECKS and symbols.search(text)
        if not check_symbols and not pattern.search(text):
            continue
        for number, line in enumerate(text.splitlines(), 1):
            if check_symbols:
                for m in symbols.finditer(line):
                    if path == "docs/health/map.json" and line.strip().startswith('"command": "rg ') and m[0] == "REQUEST_DECISION":
                        continue
                    if evidence(path, line, m) not in ("history", "verification fixtures"):
                        hits["active"].append((path, number, m.start()+1, m[0]))
            for m in pattern.finditer(line):
                category = evidence(path, line, m)
                hits[category].append((path, number, m.start()+1, m[0]))
                if category in records:
                    records[category].append((path, line))
    changed = {k: signature(v) for k, v in records.items() if signature(v) != EVIDENCE[k]}
    return dict(changedEvidence=changed, unresolved=hits.pop("active", []), classified=hits)


# Pinned multiset digests for non-active retirement evidence (no counts, no broad exclusions).
FAMILY_EVIDENCE = {
    "history": "2e366465398be6e6b9c60c38b335739a760aa3b36be0ca95d8f3c9a2683d122a",
    "immutable_evidence": "9d23b5b8fd752ed9c030a4ddea05f44ee2db53922a6093ef2fd2ce3e6f2e70ea",
    "migration_input": "946374b821d24cecd97681190581d92d0857c179538fba97c43cee4490e9eec2",
    "negative_test": "4acf073ce1786131ec7ba987a73f9f1186981f8392cf09d44bcb00168dc033c9",
    "unrelated_domain": "07a755a377cea2e54ebae84e9900824c55157060dbc4e99c24454f9b872e677e",
}


def load_desk_context():
    inline = json.loads(Path("scripts/gates/inline-regression-cases.json").read_text())
    health = json.loads(Path("docs/health/map.json").read_text())
    return {
        "inline_case_ids": set(inline["active"]) | set(inline["retired"]),
        "health_criterion_ids": sorted(
            {c["id"] for c in health["criteria"] if DESK_RAW.search(c["id"])},
            key=len,
            reverse=True,
        ),
    }


def desk_surface(path):
    if path.startswith(".claude/"):
        return "hidden_rules"
    if path.startswith("prompts/"):
        return "prompts"
    if path.startswith(("rules/", ".githooks/")) or path in CONFIG_FILES:
        return "configs"
    if path.startswith("fixtures/"):
        return "fixtures"
    if path.startswith("docs/") or path in {"AGENTS.md", "SECURITY.md", "PRIVACYANDSECURITY.md", "README.md"}:
        return "docs"
    if path.startswith("tools/"):
        return "tools"
    if path.startswith("scripts/"):
        return "scripts"
    if any(marker in path for marker in TEST_PATH_MARKERS):
        return "active_tests"
    return "production"


def json_key_end(line):
    quote = line.find('"')
    if quote < 0:
        return -1
    try:
        _, end = json.JSONDecoder().raw_decode(line, quote)
        return end
    except ValueError:
        return -1


def desk_matches(text):
    for match in DESK_TOKEN.finditer(text):
        start, token = match.start(), match[0]
        if start > 0 and text[start - 1] == "\\" and token.startswith("b") and DESK_RAW.search(token[1:]):
            start += 1
            token = token[1:]
        yield start, token


def path_contract_matches(path):
    hits = []
    if DESK_RAW.search(path):
        for start, token in desk_matches(path):
            hits.append((start, token, "desk-family"))
    for match in PATH_CONTRACT_SCAN.finditer(path):
        hits.append((match.start(), match[0], match.lastgroup.replace("_", "-")))
    hits.sort(key=lambda item: (item[0], item[2]))
    return hits


def line_contract_matches(line, has_desk, has_other):
    hits = []
    if has_desk and DESK_RAW.search(line):
        for start, token in desk_matches(line):
            hits.append((start, token, "desk-family"))
    if has_other and CONTRACT_OTHER_RAW.search(line):
        for match in CONTRACT_OTHER_SCAN.finditer(line):
            hits.append((match.start(), match[0], match.lastgroup.replace("_", "-")))
        if "CodingKeys" in line:
            for match in CODING_KEYS_DECISION.finditer(line):
                hits.append((match.start(1), match.group(1), "n4-decision-payload"))
    hits.sort(key=lambda item: (item[0], item[2]))
    return hits


def classify_shared_evidence(path, line, start, token, context, drift_field=None):
    if path in CHECKS or path == "scripts/gates/naming.test.ts":
        return "negative_test", "naming-verification-fixture"
    if path == MIGRATION_SCHEMA:
        return "migration_input", "frozen-v2-store-schema"
    if (line is not None and path in MIGRATION_SCHEMA_REFS and token == "desk-store-v2"
            and line[start:start + 17] == "desk-store-v2.sql"):
        return "migration_input", "frozen-v2-store-schema-ref"
    if path in IMMUTABLE_EVIDENCE_FILES:
        return "immutable_evidence", "pinned-gate-baseline"
    if path == BEHAVIOUR_RENAMES and line is not None:
        key_end = json_key_end(line)
        if key_end >= 0 and start < key_end:
            return "immutable_evidence", "behaviour-rename-frozen-key"
    if is_approved_drift(path) and drift_field in {"before", "ruling", "retired_key"}:
        return "immutable_evidence", "approved-drift-frozen-evidence"
    if token in context["inline_case_ids"]:
        return "immutable_evidence", "opaque-inline-regression-case-id"
    if path in HEALTH_CRITERION_FILES and line is not None:
        if any(line[start:].startswith(cid) for cid in context["health_criterion_ids"]):
            return "immutable_evidence", "pinned-health-criterion-id"
    if path.startswith(HISTORY):
        return "history", "historical-record"
    if path == DATED_DESIGN_RECORD:
        return "history", "dated-design-record"
    return None


def classify_desk_hit(path, line, start, token, context, drift_field=None):
    if not DESK_RAW.search(DESKTOP_SUB.sub("", token)):
        return "unrelated_word", "desktop-word"
    if not DESK_RAW.search(ACCIDENTAL_CAMEL.sub("", token)):
        return "unrelated_word", "accidental-camel-substring"
    if path in WEB_RELAY_FILES and line is not None and token in WEB_RELAY_TOKENS and WEB_RELAY_EXPR.search(line):
        return "unrelated_domain", "web-relay-signup-desk"
    if path == ONBOARDING_CSS and line is not None and token == "desk" and (
            (start >= 1 and line[start - 1:start + 5] == ".desk{") or
            (start >= 7 and line[start - 7:start + 5] == 'class="desk"')):
        return "unrelated_domain", "onboarding-css-desktop"
    shared = classify_shared_evidence(path, line, start, token, context, drift_field)
    if shared is not None:
        return shared
    if (
        line is not None
        and token.lower() in {"desk", "desks"}
        and (start == 0 or line[start - 1] not in "`./_-")
        and (start + len(token) >= len(line) or line[start + len(token)] not in "`/_-")
        and not re.match(r"\.[A-Za-z0-9_]", line[start + len(token):])
        and any(m.start() <= start < m.end() for m in DESK_ORDINARY_PROSE.finditer(line))
    ):
        return "unrelated_word", "ordinary-desk-prose"
    return "active", desk_surface(path)


# Only the reviewed matching lines in each named file qualify. A new, edited
# or duplicated match invalidates its file and prints the locations for review.
REVIEWED_CONTEXTS = json.loads(Path(__file__).with_name("naming-evidence.json").read_text())


def reviewed_contracts(path, text):
    entry = REVIEWED_CONTEXTS.get(path)
    if entry is None:
        return {}
    matches = [(token, contract, "<path>") for _, token, contract in path_contract_matches(path)]
    for line in text.splitlines():
        matches.extend((token, contract, line) for _, token, contract in line_contract_matches(line, True, True))
    return entry["contracts"] if signature(matches) == entry["sha256"] else {}


EVIDENCE_KIND = {
    "staged-conversion": "migration_input",
    "refusal-or-source-comparison": "negative_test",
    "stable-event-or-idempotency-key": "immutable_evidence",
    "frozen-record": "immutable_evidence",
}


def classify_contract_hit(path, line, start, token, contract, context, drift_field=None, reviewed=None):
    reason = (reviewed or {}).get(contract)
    if reason and classify_shared_evidence(path, line, start, token, context, drift_field) is None:
        return EVIDENCE_KIND.get(reason, "unrelated_domain"), reason
    if contract == "desk-family":
        return classify_desk_hit(path, line, start, token, context, drift_field)
    shared = classify_shared_evidence(path, line, start, token, context, drift_field)
    if shared is not None:
        return shared
    if contract == "n1-doors":
        if path.startswith("scripts/doors/") or (line is not None and DOORS_MERGE_SCRIPT.search(line)):
            return "unrelated_domain", "merge-door-scripts"
        if line is None or DOORS_ACTIVE_CRED.search(line):
            return "active", desk_surface(path)
        if DOORS_ORDINARY_PROSE.search(line):
            return "unrelated_word", "ordinary-doors-prose"
        return "investigate", "contextual-doors"
    if contract in {"n2-store-decision", "n3-decisions-jsonl", "d33-notification"}:
        return "active", desk_surface(path)
    if contract == "n4-network-reach-ok":
        if MESSAGING_REACH_PATH.search(path) or (line is not None and MESSAGING_REACH_LINE.search(line)):
            return "active", desk_surface(path)
        if (line is not None and UNRELATED_OK_LINE.search(line)) or path.endswith(UNRELATED_OK_FILES):
            return "unrelated_word", "non-network-reach-ok"
        return "investigate", "contextual-network-reach-ok"
    if contract == "n4-cost-fields":
        if line is not None and re.search(r"\bconst reported\s*:", line):
            return "unrelated_word", "local-reported-variable"
        if path == "apps/server/src/memory/pages/doubts.ts" and line is not None and "modality" in line or (
                path == "apps/server/src/memory/pages/doubts.ts" and line is not None and '"fact" | "plan" | "reported"' in line):
            return "unrelated_domain", "observation-modality-reported"
        if SPENDING_PATH.search(path) or (line is not None and SPENDING_LINE.search(line)):
            return "active", desk_surface(path)
        return "investigate", "contextual-cost-field"
    if contract == "n4-decision-payload":
        if DECISION_WIRE_PATH.search(path) or (line is not None and ("read_contested_request" in line or "CodingKeys" in line)):
            return "active", desk_surface(path)
        return "investigate", "contextual-decision-key"
    return "active", desk_surface(path)


def desk_inventory(paths, context=None, expected_evidence=None):
    ctx = load_desk_context() if context is None else context
    expected = FAMILY_EVIDENCE if expected_evidence is None else expected_evidence
    ordered = sorted(paths)
    skipped = []
    active = []
    investigate = []
    active_paths = set()
    surface_hits = collections.Counter()
    surface_files = collections.defaultdict(set)
    contract_hits = collections.Counter()
    contract_files = collections.defaultdict(set)
    classified = collections.defaultdict(list)
    records = {category: [] for category in expected}

    def record(path, lineno, col, token, contract, category, reason, evidence_line):
        if category == "active":
            active.append([path, lineno, col, token, reason, contract])
            if lineno == 0:
                active_paths.add(path)
            surface_hits[reason] += 1
            surface_files[reason].add(path)
            contract_hits[contract] += 1
            contract_files[contract].add(path)
        elif category == "investigate":
            investigate.append([path, lineno, col, token, contract, reason])
        else:
            classified[category].append([path, lineno, col, token, reason, contract])
            if category in records:
                records[category].append((path, evidence_line))

    for path in ordered:
        loaded = read_tracked_text(path, skipped)
        reviewed = reviewed_contracts(path, loaded[1] if loaded else "")
        for start, token, contract in path_contract_matches(path):
            category, reason = classify_contract_hit(path, None, start, token, contract, ctx, reviewed=reviewed)
            record(path, 0, start + 1, token, contract, category, reason, "<path>")
        if loaded is None:
            continue
        data, text = loaded
        if path == VENDOR_MIN:
            record(path, 0, 1, "vendor", "vendor", "unrelated_domain", "vendor-minified",
                   hashlib.sha256(data).hexdigest())
            continue
        has_desk = bool(DESK_RAW.search(text))
        has_other = bool(CONTRACT_OTHER_RAW.search(text))
        if not has_desk and not has_other:
            continue
        drift_field = None
        drift_is_removal = False
        for number, line in enumerate(text.splitlines(), 1):
            if is_approved_drift(path):
                fm = APPROVED_DRIFT_FIELD.match(line)
                if fm:
                    field_name = fm.group(1)
                    if field_name == "after":
                        drift_is_removal = line.strip().startswith('"after": null')
                    drift_field = "retired_key" if field_name == "key" and drift_is_removal else field_name
            for start, token, contract in line_contract_matches(line, has_desk, has_other):
                category, reason = classify_contract_hit(path, line, start, token, contract, ctx, drift_field, reviewed)
                ev = line[:json_key_end(line)] if reason == "behaviour-rename-frozen-key" else line
                record(path, number, start + 1, token, contract, category, reason, ev)

    digests = {k: signature(v) for k, v in records.items()}
    changed = {k: digests[k] for k in sorted(expected) if digests[k] != expected[k]}
    counts = {
        "active": len(active),
        "investigate": len(investigate),
        **{k: len(classified[k]) for k in sorted(classified)},
    }
    surfaces = {k: {"files": len(surface_files[k]), "hits": surface_hits[k]} for k in sorted(surface_hits)}
    contracts = {k: {"files": len(contract_files[k]), "hits": contract_hits[k]} for k in sorted(contract_hits)}
    return dict(
        tracked=len(ordered),
        binary=skipped,
        counts=counts,
        surfaces=surfaces,
        contracts=contracts,
        activePaths=sorted(active_paths),
        evidenceDigests={k: digests[k] for k in sorted(digests)},
        changedEvidence=changed,
        active=active,
        investigate=investigate,
        classified={k: classified[k] for k in sorted(classified)},
    )


REQUEST_IDENTIFIERS = {
    "DECISIONS": "OWNER_REQUESTS",
    "DECISION": "OWNER_REQUEST",
    "DISMISSABLE_DECISIONS": "DISMISSIBLE_OWNER_REQUESTS",
    "STALE_DECISION": "STALE_OWNER_REQUEST",
    "DECISIONS_FILENAME": "V1_REQUESTS_FILENAME",
    "DECISION_ANSWERED": "OWNER_REQUEST_ANSWERED",
    "DECISION_LAPSED": "OWNER_REQUEST_LAPSED",
    "DECISION_REVISION_ASKED": "OWNER_REQUEST_REVISION_ASKED",
    "DECISION_WITHDRAWN": "OWNER_REQUEST_WITHDRAWN",
    "DECISION_EVENTS": "OWNER_REQUEST_EVENTS",
    "DECISION_EVENT_OF": "OWNER_REQUEST_EVENT_OF",
    "DECISION_RULES": "OWNER_REQUEST_RULES",
    "DECISION_SELF_CHECK": "OWNER_REQUEST_SELF_CHECK",
    "DECISION_ID": "OWNER_REQUEST_ID",
    "DECISIONS_TRIGGER": "OWNER_REQUESTS_TRIGGER",
    "DECISIONS_SETTLE_MS": "OWNER_REQUESTS_SETTLE_MS",
    "DECISIONS_VERSION": "OWNER_REQUESTS_VERSION"
}
REQUEST_IDENTIFIER = re.compile(r"\b(?:" + "|".join(REQUEST_IDENTIFIERS) + r")\b")


def request_patch(paths):
    for path in paths:
        if not (path.startswith("apps/server/src/") and path.endswith(".ts") or
                path.startswith("docs/") and path.count("/") == 1 and path.endswith(".md") or
                path.startswith(("docs/glossary/", "docs/product/", "docs/security/")) and path.endswith(".md") or
                path in {"scripts/gates/names.test.ts", "scripts/gen/prompt-catalog.ts"}):
            continue
        text = Path(path).read_text()
        updated = REQUEST_IDENTIFIER.sub(lambda match: REQUEST_IDENTIFIERS[match[0]], text)
        if updated != text:
            yield from difflib.unified_diff(text.splitlines(True), updated.splitlines(True), "a/"+path, "b/"+path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--patch", type=Path)
    mode.add_argument("--request-identifiers-patch", action="store_true")
    mode.add_argument("--verify", action="store_true")
    mode.add_argument("--check-all", action="store_true", help="Check tool registrations and all retired contracts")
    mode.add_argument("--desk-inventory", "--retirement-inventory", dest="desk_inventory", action="store_true")
    mode.add_argument("--desk-check", "--retirement-check", dest="desk_check", action="store_true")
    args = parser.parse_args()
    paths = git("ls-files", "-z").rstrip("\0").split("\0")
    revision = git("rev-parse", "HEAD").strip()
    if args.request_identifiers_patch:
        sys.stdout.writelines(request_patch(paths))
        return False
    if args.desk_inventory or args.desk_check:
        result = desk_inventory(paths)
        mode_name = "check" if args.desk_check else "inventory"
        print(json.dumps(dict(revision=revision, mode=mode_name, **result), indent=2))
        if args.desk_check:
            return bool(result["active"] or result["investigate"] or result["changedEvidence"])
        return bool(result["changedEvidence"])
    pairs, kept = mapping(Path(PLAN).read_text())
    files, skipped, changes, definitions = scan(pairs, paths)
    # Retired tools removed after the naming switch (follow_life_work, lifeWork/T3 seat tools, caretaker tools,
    # pi's web tools, removed in #3513, and the two Apify tools, the owner's nuke of 19 Dec 2026).
    retired_tools = {
        pairs["follow_life_work"],
        "delegate_life_change_to_t3",
        "find_apify_actors",
        "read_apify_run",
        "read_complaint",
        "read_quick_suggestions",
        "read_t3_thread",
        "report_life_problem",
        "send_coding_brief_to_t3",
        "web_fetch",
        "web_search",
    }
    # Tools added after plan/2026-12-12-life-naming.md (which keeps its frozen 35/37 inventory).
    added_tools = {
        "start_live_voice",  # 29 Dec 2026: offered only while a live voice is ready
        "read_calendar",  # 28 Dec 2026: his registered agents read the calendar Life is given
        "act_on_signed_in_site",
        "answer_follow_up",
        "ask_owner_to_unlock_host",
        "ask_peer_life",
        "change_ai_account",
        "create_web_page_draft",
        "deliver_part",
        "set_reply_sound",
        "drop_own_matter",
        "end_matter_steps",
        "keep_file",
        "list_peers",
        "manage_connected_life",
        "mint_pairing_code",
        "publish_web_page",
        "read_agent_work",
        "read_chat_notification",
        "read_connected_lives",
        "read_current_situation",
        "read_hey_life_readiness",
        "read_hey_life_request_end",
        "read_next_calendar_event",
        "read_screen_words_today",
        "read_signed_in_site",
        "read_web_pages",
        "change_reminder",
        "reply_to_peer",
        "settle_reminder",
        "read_work_result",
        "reconnect_messaging_network",
        "remove_messaging_network",
        "estimate_history",
        "report_work_result",
        "request_host_update",
        "request_owner_face_id",
        "run_read_only_on_second_mac",
        "search_phone",
        "sleep_host",
        "take_down_web_page",
        "update_web_page_preferences",
    }
    current = set(pairs.values()) - retired_tools
    switched = current <= definitions.keys()
    expected = (set(kept) - retired_tools) | added_tools | (current if args.verify or args.check_all or switched else set(pairs))
    unexpected = sorted(definitions.keys() - expected)
    duplicates = sorted(name for name, count in definitions.items() if count > 1)
    missing = sorted(expected - definitions.keys())
    counts = collections.Counter(hit[3] for f in files.values() for hit in f["hits"])
    report = dict(revision=revision, pairs=pairs, tracked=len(paths),
                  binary=skipped, missing=missing, unexpected=unexpected, duplicates=duplicates, counts=counts, files=files)
    if args.patch:
        if report != json.loads(args.patch.read_text()) or git("status", "--porcelain", "-uno"):
            raise ValueError("The dry run or tracked tree changed. Reconcile and scan again.")
        if missing or unexpected or duplicates:
            raise ValueError("Missing source or existing destination registration")
        for path, (before, after) in changes.items():
            for line in difflib.unified_diff(before, after, "a/"+path, "b/"+path):
                sys.stdout.write(line if line.endswith("\n") else line+"\n\\ No newline at end of file\n")
    elif args.check_all:
        old = retirement(pairs, paths, set(skipped))
        contracts = desk_inventory(paths)
        blocking = {
            key: value
            for key, value in dict(
                missing=missing, unexpected=unexpected, duplicates=duplicates
            ).items()
            if value
        }
        listed = {
            key: value
            for key, value in dict(
                tools=old["unresolved"],
                toolEvidence=old["changedEvidence"],
                active=contracts["active"],
                investigate=contracts["investigate"],
                contractEvidence=contracts["changedEvidence"],
            ).items()
            if value
        }
        for key, value in listed.items():
            if isinstance(value, dict):
                for sub_key, digest in value.items():
                    print(f"listed: naming {key} {sub_key}: {digest}")
            else:
                for item in value:
                    print(f"listed: naming {key}: {json.dumps(item)}")
        print(json.dumps(blocking, indent=2))
        return bool(blocking)
    elif args.verify:
        result = retirement(pairs, paths, set(skipped))
        print(json.dumps(dict(missing=missing, unexpected=unexpected, duplicates=duplicates, **result), indent=2))
        return bool(missing or unexpected or duplicates or result["unresolved"] or result["changedEvidence"])
    else:
        print(json.dumps(report, indent=2))
    return False


if __name__ == "__main__":
    sys.exit(main())
