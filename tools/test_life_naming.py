"""Synthetic cases for the offline tool rename preview."""
import re
from pathlib import Path
import runpy
import tempfile
import unittest

script = runpy.run_path(str(Path(__file__).with_name("life-naming.py")))
plan = Path(script["PLAN"]).read_text()
pairs, kept = script["mapping"](plan)


class ToolNaming(unittest.TestCase):
    def test_retired_caller_spellings(self):
        symbols = script["retired_symbols"](pairs)
        for name in pairs:
            first, *rest = name.split("_")
            if rest:
                camel = first + "".join(part.title() for part in rest)
                self.assertTrue(symbols.fullmatch(camel))
                self.assertTrue(symbols.fullmatch(name.upper()))
                self.assertFalse(symbols.search(camel + "Extra"))
        self.assertFalse(symbols.search("stream.finish()"))

    def test_retirement_reports_callers_and_limits_health_query_exception(self):
        from unittest.mock import patch
        retirement = script["retirement"]
        query = '"command": "rg REQUEST_DECISION"'
        with tempfile.TemporaryDirectory() as directory:
            caller = Path(directory) / "caller.ts"
            caller.write_text("api.readPersonPictures()\nuse(OPEN_MAC_STEP)\n" + query)
            hits = retirement(pairs, [str(caller)], set())["unresolved"]
            self.assertEqual([(line, name) for _, line, _, name in hits],
                             [(1, "readPersonPictures"), (2, "OPEN_MAC_STEP"), (3, "REQUEST_DECISION")])
        with patch.object(Path, "read_text", return_value=query + '\n"key": "REQUEST_DECISION"'):
            hits = retirement(pairs, ["docs/health/map.json"], set())["unresolved"]
            self.assertEqual([(line, name) for _, line, _, name in hits], [(2, "REQUEST_DECISION")])

    def test_collision(self):
        with self.assertRaises(ValueError):
            script["mapping"](plan.replace("`finish_assignment`", "`ask_life`"))

    def test_exact_tools_and_ordinary_verbs(self):
        sample = ('name: "finish",\ncall("mcp__desk__finish")\n'
                  'stream.finish()\nconst read_thread_id = 1;\n'
                  'askLifeRefOf(desk, turn, "tell_agent", {})\n'
                  'hisAskRefOf(desk, turn, said, "hand_life_work")\n')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "example.ts"
            path.write_text(sample)
            hits, _, patch, _ = script["scan"](pairs, [str(path)])
            result = "".join(patch[str(path)][1])
            self.assertEqual(result, sample.replace('finish"', 'finish_assignment"'))
            self.assertEqual([h[-1] for h in hits[str(path)]["hits"]].count("persistent identity"), 2)
            path.write_text(result)
            self.assertFalse(script["scan"](pairs, [str(path)])[2])

    def test_protected_inputs(self):
        for path, text, action in [
            ("docs/plans/a.md", "read_thread", "history"),
            ("prompts/a.v1.md", "read_inbox", "version or recheck"),
            ("docs/prompts.md", "read_packet", "regenerate"),
            ("apps/ios/LiveWords.swift", "// `finish`", "unrelated verb"),
            ("apps/ios/LiveWords.swift", 'call("finish")', "replace"),
        ]:
            match = re.search(r'finish|read_\w+', text)
            self.assertEqual(script["disposition"](path, text, match), action)

    def test_retirement(self):
        reader, area, verb = (next(old for old, target in pairs.items() if target == name)
                              for name in ("read_life_conversation", "read_area_page_by_area_or_project", "finish_assignment"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / (reader + "_fixture.json")
            path.write_text(f'{reader}_draft mcp__a__{reader}__suffix {pairs[area]}\n'
                            f'call("{verb}") stream.{verb}() Tool {verb} not found\n'
                            f'askLifeRefOf(desk, turn, "{reader}", {{}}); call("{reader}")\n')
            result = script["retirement"](pairs, [str(path)], set())
            self.assertEqual([(line, name) for _, line, _, name in result["unresolved"]],
                             [(0, reader), (1, reader), (1, reader), (2, verb), (2, verb), (3, reader)])
            self.assertIn("persistent identity", result["changedEvidence"])
            self.assertEqual(len(result["classified"]["unrelated verb"]), 1)
            self.assertEqual(len(script["retirement"](pairs, [str(path)], {str(path)})["unresolved"]), 1)

    def test_retirement_classifies_history_paths_and_setup_finish(self):
        from unittest.mock import patch
        history_path = "plan/2026-12-18-finish-t3.md"
        with patch.object(Path, "read_text", return_value="no tool here\n"):
            result = script["retirement"](pairs, [history_path], set())
        self.assertEqual(result["unresolved"], [])
        self.assertEqual([(p, ln, tok) for p, ln, _, tok in result["classified"]["history"]], [(history_path, 0, "finish")])
        setup_path = "apps/server/src/host/setup/setup-reporting.ts"
        sample = 'if (args.length === 1 && args[0] === "finish") {\ncall("finish")\n'
        with patch.object(Path, "read_text", return_value=sample):
            result = script["retirement"](pairs, [setup_path], set())
        self.assertEqual([(ln, tok) for _, ln, _, tok in result["unresolved"]], [(2, "finish")])
        self.assertEqual([(ln, tok) for _, ln, _, tok in result["classified"]["unrelated literal"]], [(1, "finish")])

    def test_registration_count(self):
        from unittest.mock import patch
        root = "apps/server/src/agent-service/registered-agent-tools/"
        names = list(pairs.values())
        source = "".join(f'  name: "{name}",\n' for name in names[:-1] + [names[0]])
        with patch.object(Path, "is_file", return_value=True), patch.object(Path, "read_bytes", return_value=source.encode()):
            counts = script["scan"](pairs, [root + "work-tools.ts"])[3]
        self.assertEqual(set(names) - counts.keys(), {names[-1]})
        self.assertEqual([name for name, count in counts.items() if count > 1], [names[0]])

    def test_evidence_cannot_expand(self):
        sig = script["signature"]
        row = ("docs/plans/a.md", next(iter(pairs)))
        self.assertNotEqual(sig([row]), sig([row, row]))
        self.assertNotEqual(sig([row]), sig([(row[0], "call " + row[1])]))


class DeskFamilyInventory(unittest.TestCase):
    EMPTY_CTX = {
        "inline_case_ids": {"desk-claim-hands-events"},
        "health_criterion_ids": ["desk.agent.content-is-data"],
    }

    def scan_virtual(self, files, expected=None):
        from unittest.mock import patch
        data = {path: text.encode() for path, text in files.items()}
        with patch.object(Path, "is_symlink", return_value=False), \
             patch.object(Path, "is_file", return_value=True), \
             patch.object(Path, "read_bytes", lambda self: data[str(self)]):
            return script["desk_inventory"](
                list(files.keys()),
                context=self.EMPTY_CTX,
                expected_evidence={} if expected is None else expected,
            )

    def test_paths_compounds_surfaces_and_determinism(self):
        files = {
            "prompts/desk-brief.v5.md": "Use mcp__desk__read_matter and desk_off.\n",
            ".claude/rules/agent-service.md": "Off until his `desk` setting and desk.sqlite.\n",
            "rules/fallow/life.json": '{"id": "desk-sql"}\n',
            "apps/server/src/sample.test.ts": "const x = codexDesk; const r = /\\bLIFE_DESK_AGENT/;\n",
            "apps/server/src/runtime.ts": "/** The runtime `desk` drives; On `desk`, desks run. */\n",
        }
        forward = self.scan_virtual(files)
        reversed_run = self.scan_virtual(dict(reversed(list(files.items()))))
        self.assertEqual(forward, reversed_run)
        self.assertEqual(forward["activePaths"], ["prompts/desk-brief.v5.md"])
        tokens = {(p, ln, tok, surf, contract) for p, ln, _, tok, surf, contract in forward["active"]}
        self.assertIn(("prompts/desk-brief.v5.md", 0, "desk-brief", "prompts", "desk-family"), tokens)
        self.assertIn(("prompts/desk-brief.v5.md", 1, "mcp__desk__read_matter", "prompts", "desk-family"), tokens)
        self.assertIn(("prompts/desk-brief.v5.md", 1, "desk_off", "prompts", "desk-family"), tokens)
        self.assertIn((".claude/rules/agent-service.md", 1, "desk", "hidden_rules", "desk-family"), tokens)
        self.assertIn(("rules/fallow/life.json", 1, "desk-sql", "configs", "desk-family"), tokens)
        self.assertIn(("apps/server/src/sample.test.ts", 1, "codexDesk", "active_tests", "desk-family"), tokens)
        self.assertIn(("apps/server/src/sample.test.ts", 1, "LIFE_DESK_AGENT", "active_tests", "desk-family"), tokens)
        self.assertIn(("apps/server/src/runtime.ts", 1, "desks", "production", "desk-family"), tokens)

    def test_unrelated_words_and_compound_traps(self):
        files = {
            "apps/server/src/ui.ts": (
                "const a = 'desktop Desktop DESKTOP_DOC agent-desktop claude_desktop_config';\n"
                "const b = 'closedMatterProofDecodesKnownAndToleratesUnknowns twoIdenticalCodesKeepTheSecondAsItsLine';\n"
                "const trap = 'desk_desktop desktopDesk DecodesKnownDesk';\n"
            ),
            "apps/web-relay/relay.ts": (
                "const desk = signupDesk({}); await desk.answer({}, id);\n"
                "const leak = signupDesk({}); const bad = LIFE_DESK_AGENT;\n"
            ),
            "docs/design/2026-11-28-onboarding/index.html": (
                '.desk{position:relative}\n'
                '<div class="desk"></div>\n'
                '<!-- stale desk note -->\n'
            ),
        }
        res = self.scan_virtual(files)
        active_tokens = [(p, ln, tok) for p, ln, _, tok, _, _ in res["active"]]
        self.assertEqual(active_tokens, [
            ("apps/server/src/ui.ts", 3, "desk_desktop"),
            ("apps/server/src/ui.ts", 3, "desktopDesk"),
            ("apps/server/src/ui.ts", 3, "DecodesKnownDesk"),
            ("apps/web-relay/relay.ts", 2, "LIFE_DESK_AGENT"),
            ("docs/design/2026-11-28-onboarding/index.html", 3, "desk"),
        ])
        unrelated_words = {tok for _, _, _, tok, _, _ in res["classified"]["unrelated_word"]}
        self.assertIn("desktop", unrelated_words)
        self.assertIn("closedMatterProofDecodesKnownAndToleratesUnknowns", unrelated_words)
        unrelated_domain = {(p, tok) for p, _, _, tok, _, _ in res["classified"]["unrelated_domain"]}
        self.assertIn(("apps/web-relay/relay.ts", "signupDesk"), unrelated_domain)
        self.assertIn(("docs/design/2026-11-28-onboarding/index.html", "desk"), unrelated_domain)

    def test_ordinary_desk_prose_passes_while_code_identifiers_still_fail(self):
        files = {
            "apps/server/src/delivery.test.ts": (
                'const msg = "Package left at the front desk and hotel reception desk.";\n'
                'const note = "Left my keys on my desk at home.";\n'
                'const bad = "Use front_desk or `desk` or desk.sqlite";\n'
            ),
        }
        res = self.scan_virtual(files)
        active = [(ln, tok) for _, ln, _, tok, _, _ in res["active"]]
        self.assertEqual(active, [(3, "front_desk"), (3, "desk"), (3, "desk")])
        prose = [(ln, tok, why) for _, ln, _, tok, why, _ in res["classified"]["unrelated_word"]]
        self.assertEqual(
            prose,
            [
                (1, "desk", "ordinary-desk-prose"),
                (1, "desk", "ordinary-desk-prose"),
                (2, "desk", "ordinary-desk-prose"),
            ],
        )

    def test_migration_immutable_negative_and_history_evidence(self):
        files = {
            "apps/server/src/agent-service/test-support/desk-store-v2.sql": (
                "opened_by in ('owner', 'desk')\n"
                "create table decision_owner (decision_id text);\n"
            ),
            "apps/server/src/agent-service/store/store-step.test.ts": (
                'const V2 = "../test-support/desk-store-v2.sql";\n'
                'const live = "desk.sqlite";\n'
            ),
            "scripts/gates/behaviour-baseline.json": '{"const:DESK_AGENT": ["desk"]}\n',
            "apps/server/src/agent-service/agent-turns/turn-spine.test.ts": (
                'test("desk-claim-hands-events: keeps claim", () => {});\n'
            ),
            "docs/health/map.json": (
                '"id": "desk.agent.content-is-data",\n'
                '"question": "desk.agent.content-is-data checks the desk",\n'
            ),
            "scripts/gates/naming.test.ts": 'const sample = "TestDesk";\n',
            "docs/plans/2026-12-01-old.md": "historical desk note\n",
        }
        res = self.scan_virtual(files)
        self.assertEqual(
            [(p, ln, tok) for p, ln, _, tok, _, _ in res["active"]],
            [
                ("apps/server/src/agent-service/store/store-step.test.ts", 2, "desk"),
                ("docs/health/map.json", 2, "desk"),
            ],
        )
        self.assertEqual(
            [(p, ln, tok) for p, ln, _, tok, _, _ in res["classified"]["migration_input"]],
            [
                ("apps/server/src/agent-service/store/store-step.test.ts", 1, "desk-store-v2"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 0, "desk-store-v2"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 1, "desk"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 2, "decision_owner"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 2, "decision_id"),
            ],
        )
        immutable_reasons = {(p, tok, why) for p, _, _, tok, why, _ in res["classified"]["immutable_evidence"]}
        self.assertIn(("scripts/gates/behaviour-baseline.json", "DESK_AGENT", "pinned-gate-baseline"), immutable_reasons)
        self.assertIn(("apps/server/src/agent-service/agent-turns/turn-spine.test.ts", "desk-claim-hands-events", "opaque-inline-regression-case-id"), immutable_reasons)
        self.assertIn(("docs/health/map.json", "desk", "pinned-health-criterion-id"), immutable_reasons)
        self.assertEqual(len(res["classified"]["negative_test"]), 1)
        self.assertEqual(len(res["classified"]["history"]), 1)

    def test_non_desk_contracts_and_contextual_investigation(self):
        files = {
            "apps/push-relay/apns-request.ts": (
                '  "decision.new": { category: "life.decision", thread: "life-decisions" },\n'
            ),
            "apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift": (
                '  public static let userInfoKey = "decision"\n'
                '  public static let lifeKey = "decisionLife"\n'
                '  public static let pairingKey = "decisionClient"\n'
            ),
            "apps/server/src/agent-service-reads/agent-service-turn-reads.ts": (
                "  select decision_id from spending_stop_decision;\n"
            ),
            "apps/server/src/memory/store/memory-paths.ts": (
                'export const DECISIONS = join(MEMORY, "decisions.jsonl");\n'
            ),
            "apps/server/src/core/secret.ts": '  creds: join(STATE, "doors"),\n',
            "scripts/doors/merge-pr.ts": 'const helper = "scripts/doors/merge-pr.ts";\n',
            "apps/server/src/host/status/spending-read.ts": (
                '  return { billed: amountOf(1, "billed"), equivalent: amountOf(2, "equivalent"), reported: true };\n'
            ),
            "apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatWire.swift": '  case ok = "ok", ready = "ready"\n',
            "apps/ios/LifeWire/Sources/LifeWire/Cards/RequestThreadItem.swift": (
                "  private enum CodingKeys: String, CodingKey { case ref, decision, isOpen }\n"
            ),
            "apps/server/src/host/agents/action-log.ts": '  const v = read.state === "ok" ? read.value : null;\n',
            "apps/server/src/other/uncertain.ts": (
                "  const doorsCount = check(doors);\n"
                '  const row = { reported: true, state: "ok", decision: "maybe" };\n'
            ),
        }
        res = self.scan_virtual(files)
        active = {(p, tok, contract) for p, _, _, tok, _, contract in res["active"]}
        self.assertIn(("apps/push-relay/apns-request.ts", "life.decision", "d33-notification"), active)
        self.assertIn(("apps/push-relay/apns-request.ts", "life-decisions", "d33-notification"), active)
        self.assertIn(("apps/push-relay/apns-request.ts", "decision.new", "d33-notification"), active)
        self.assertIn(("apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift", "decisionLife", "d33-notification"), active)
        self.assertIn(("apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift", "decisionClient", "d33-notification"), active)
        self.assertIn(("apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift", "decision", "n4-decision-payload"), active)
        self.assertIn(("apps/server/src/agent-service-reads/agent-service-turn-reads.ts", "spending_stop_decision", "n2-store-decision"), active)
        self.assertIn(("apps/server/src/agent-service-reads/agent-service-turn-reads.ts", "decision_id", "n2-store-decision"), active)
        self.assertIn(("apps/server/src/memory/store/memory-paths.ts", "decisions.jsonl", "n3-decisions-jsonl"), active)
        self.assertIn(("apps/server/src/core/secret.ts", "doors", "n1-doors"), active)
        self.assertIn(("apps/server/src/host/status/spending-read.ts", "billed", "n4-cost-fields"), active)
        self.assertIn(("apps/server/src/host/status/spending-read.ts", "equivalent", "n4-cost-fields"), active)
        self.assertIn(("apps/server/src/host/status/spending-read.ts", "reported", "n4-cost-fields"), active)
        self.assertIn(("apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatWire.swift", 'case ok = "ok"', "n4-network-reach-ok"), active)
        self.assertIn(("apps/ios/LifeWire/Sources/LifeWire/Cards/RequestThreadItem.swift", "decision", "n4-decision-payload"), active)
        # Provider / unrelated items excluded from active
        unrelated_domain = {(p, tok, why) for p, _, _, tok, why, _ in res["classified"]["unrelated_domain"]}
        self.assertIn(("scripts/doors/merge-pr.ts", "doors", "merge-door-scripts"), unrelated_domain)
        unrelated_words = {(p, tok, why) for p, _, _, tok, why, _ in res["classified"]["unrelated_word"]}
        self.assertIn(("apps/server/src/host/agents/action-log.ts", 'state === "ok"', "non-network-reach-ok"), unrelated_words)
        # Contextual uncertain hits remain visible for investigation
        investigate = {(p, tok, contract) for p, _, _, tok, contract, _ in res["investigate"]}
        self.assertIn(("apps/server/src/other/uncertain.ts", "doors", "n1-doors"), investigate)
        self.assertIn(("apps/server/src/other/uncertain.ts", "reported", "n4-cost-fields"), investigate)
        self.assertIn(("apps/server/src/other/uncertain.ts", 'state: "ok"', "n4-network-reach-ok"), investigate)
        self.assertIn(("apps/server/src/other/uncertain.ts", "decision", "n4-decision-payload"), investigate)

    def test_baseline_files_separate_frozen_keys_from_live_consumers(self):
        files = {
            "scripts/gates/behaviour-renames.json": (
                "{\n"
                '  "const:DESK_AGENT": "const:AGENT_SERVICE_ID",\n'
                '  "prompt:prompts/desk-brief.v3.md": "prompt:prompts/desk-brief.v5.md"\n'
                "}\n"
            ),
            "scripts/gates/fallow-policy-baseline.json": (
                '{\n  "apps/server/src/agent-service/x.ts:policy_violations:desk-sql:db.query": 1\n}\n'
            ),
            "scripts/gates/approved-drift/prompt.json": (
                "[\n  {\n"
                '    "after": ["sha256:9f8ef666971558fe"],\n'
                '    "before": ["not migrated: the desk helper"],\n'
                '    "key": "prompt:prompts/desk-brief.v5.md",\n'
                '    "ruling": "desk ruling"\n'
                "  }\n]\n"
            ),
        }
        res = self.scan_virtual(files)
        active = [(p, ln, tok) for p, ln, _, tok, _, _ in res["active"]]
        self.assertEqual(active, [
            ("scripts/gates/approved-drift/prompt.json", 5, "desk-brief"),
            ("scripts/gates/behaviour-renames.json", 3, "desk-brief"),
            ("scripts/gates/fallow-policy-baseline.json", 2, "desk-sql"),
        ])
        frozen = [(p, ln, tok, why) for p, ln, _, tok, why, _ in res["classified"]["immutable_evidence"]]
        self.assertEqual(frozen, [
            ("scripts/gates/approved-drift/prompt.json", 4, "desk", "approved-drift-frozen-evidence"),
            ("scripts/gates/approved-drift/prompt.json", 6, "desk", "approved-drift-frozen-evidence"),
            ("scripts/gates/behaviour-renames.json", 2, "DESK_AGENT", "behaviour-rename-frozen-key"),
            ("scripts/gates/behaviour-renames.json", 3, "desk-brief", "behaviour-rename-frozen-key"),
        ])
        # Updating the live right-hand target keeps the frozen left-hand key digest stable; editing the left key drifts.
        before_rename = {"scripts/gates/behaviour-renames.json": files["scripts/gates/behaviour-renames.json"]}
        pinned = {"immutable_evidence": self.scan_virtual(before_rename, expected={"immutable_evidence": ""})["evidenceDigests"]["immutable_evidence"]}
        after_target_switch = {
            "scripts/gates/behaviour-renames.json": files["scripts/gates/behaviour-renames.json"].replace(
                "prompts/desk-brief.v5.md", "prompts/agent-service-brief.v6.md"
            )
        }
        switched = self.scan_virtual(after_target_switch, expected=pinned)
        self.assertEqual(switched["active"], [])
        self.assertEqual(switched["changedEvidence"], {})
        tampered_key = {
            "scripts/gates/behaviour-renames.json": files["scripts/gates/behaviour-renames.json"].replace(
                "prompts/desk-brief.v3.md", "prompts/desk-brief.v4.md"
            )
        }
        self.assertIn("immutable_evidence", self.scan_virtual(tampered_key, expected=pinned)["changedEvidence"])

    def test_new_usage_in_real_migration_file_invalidates_review(self):
        path = "apps/server/src/agent-service-reads/store-copies.ts"
        original = Path(path).read_text()
        self.assertTrue(script["reviewed_contracts"](path, original))
        extra = 'const activeReader = "seen-decisions.json";'
        changed = self.scan_virtual({path: original + "\n" + extra})
        self.assertIn("seen-decisions.json", [row[3] for row in changed["active"]])

    def test_quoted_plural_keys_and_old_links_are_not_silently_skipped(self):
        stale = ['wire["decisions"]', '{"decisions":[]}', 'kind: "decision"']
        result = self.scan_virtual({"apps/ios/ModelsTests.swift": "\n".join(stale)})
        self.assertEqual(len(result["active"]) + len(result["investigate"]), len(stale))

    def test_pinned_evidence_detects_addition_or_copy(self):
        base = {"docs/plans/a.md": "desk note\n"}
        first = self.scan_virtual(base, expected={"history": ""})
        pinned = {"history": first["evidenceDigests"]["history"]}
        self.assertEqual(self.scan_virtual(base, expected=pinned)["changedEvidence"], {})
        copied = {"docs/plans/a.md": "desk note\ndesk note\n"}
        self.assertIn("history", self.scan_virtual(copied, expected=pinned)["changedEvidence"])

    def test_inventory_and_check_cli_exit_modes(self):
        from unittest.mock import patch
        import io
        clean = dict(tracked=1, binary=[], counts={"active": 0, "investigate": 0}, surfaces={}, contracts={},
                     activePaths=[], evidenceDigests={}, changedEvidence={}, active=[], investigate=[], classified={})
        with_active = dict(clean, counts={"active": 1, "investigate": 0}, active=[["a.ts", 1, 1, "desk", "production", "desk-family"]])
        with_investigate = dict(clean, counts={"active": 0, "investigate": 1}, investigate=[["a.ts", 1, 1, "doors", "n1-doors", "contextual-doors"]])
        with_drift = dict(clean, changedEvidence={"history": "abc"})
        for argv, payload, expected_exit in [
            (["prog", "--desk-inventory"], with_active, False),
            (["prog", "--desk-inventory"], with_investigate, False),
            (["prog", "--desk-inventory"], with_drift, True),
            (["prog", "--desk-check"], with_active, True),
            (["prog", "--desk-check"], with_investigate, True),
            (["prog", "--desk-check"], with_drift, True),
            (["prog", "--desk-check"], clean, False),
        ]:
            buf = io.StringIO()
            with patch.object(script["sys"], "argv", argv), \
                 patch.object(script["sys"], "stdout", buf), \
                 patch.dict(script["main"].__globals__, {
                     "git": lambda *a: "a.ts\0" if a[0] == "ls-files" else "deadbeef\n",
                     "desk_inventory": lambda _paths: payload,
                 }):
                self.assertEqual(script["main"](), expected_exit)

    def test_check_all_blocks_only_on_registration_set_and_lists_retirements(self):
        from unittest.mock import patch
        import io
        clean_old = dict(changedEvidence={}, unresolved=[], classified={})
        dirty_old = dict(changedEvidence={"history": "abc"}, unresolved=[("a.ts", 1, 1, "old")], classified={})
        clean_contracts = dict(changedEvidence={}, active=[], investigate=[])
        dirty_contracts = dict(changedEvidence={"history": "def"}, active=[["a.ts", 1, 1, "x", "production", "c"]], investigate=[])
        tool_files = [
            p for p in script["git"]("ls-files", "-z").rstrip("\0").split("\0")
            if p.endswith("-tools.ts") and p.startswith("apps/server/src/")
        ]
        full_defs = dict(script["scan"](pairs, tool_files)[3])
        missing_defs = {k: v for k, v in list(full_defs.items())[1:]}
        inv_key = "de" + "sk_inventory"
        for defs, old_res, contract_res, expected_exit, expect_listed in [
            (full_defs, clean_old, clean_contracts, False, False),
            (full_defs, dirty_old, dirty_contracts, False, True),
            (missing_defs, clean_old, clean_contracts, True, False),
        ]:
            buf = io.StringIO()
            with patch.object(script["sys"], "argv", ["prog", "--check-all"]), \
                 patch.object(script["sys"], "stdout", buf), \
                 patch.dict(script["main"].__globals__, {
                     "git": lambda *a: "a.ts\0" if a[0] == "ls-files" else "deadbeef\n",
                     "scan": lambda _p, _paths: ({}, [], {}, defs),
                     "retirement": lambda _p, _paths, _s: old_res,
                     inv_key: lambda _paths: contract_res,
                 }):
                self.assertEqual(script["main"](), expected_exit)
                output = buf.getvalue()
                if expect_listed:
                    self.assertIn("listed: naming tools:", output)
                    self.assertIn("listed: naming active:", output)
                    self.assertIn("listed: naming toolEvidence history:", output)
                else:
                    self.assertNotIn("listed:", output)


if __name__ == "__main__":
    unittest.main()
