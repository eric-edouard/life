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
        tokens = {(p, ln, tok, surf) for p, ln, _, tok, surf in forward["active"]}
        self.assertIn(("prompts/desk-brief.v5.md", 0, "desk-brief", "prompts"), tokens)
        self.assertIn(("prompts/desk-brief.v5.md", 1, "mcp__desk__read_matter", "prompts"), tokens)
        self.assertIn(("prompts/desk-brief.v5.md", 1, "desk_off", "prompts"), tokens)
        self.assertIn((".claude/rules/agent-service.md", 1, "desk", "hidden_rules"), tokens)
        self.assertIn(("rules/fallow/life.json", 1, "desk-sql", "configs"), tokens)
        self.assertIn(("apps/server/src/sample.test.ts", 1, "codexDesk", "active_tests"), tokens)
        self.assertIn(("apps/server/src/sample.test.ts", 1, "LIFE_DESK_AGENT", "active_tests"), tokens)
        self.assertIn(("apps/server/src/runtime.ts", 1, "desks", "production"), tokens)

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
        active_tokens = [(p, ln, tok) for p, ln, _, tok, _ in res["active"]]
        self.assertEqual(active_tokens, [
            ("apps/server/src/ui.ts", 3, "desk_desktop"),
            ("apps/server/src/ui.ts", 3, "desktopDesk"),
            ("apps/server/src/ui.ts", 3, "DecodesKnownDesk"),
            ("apps/web-relay/relay.ts", 2, "LIFE_DESK_AGENT"),
            ("docs/design/2026-11-28-onboarding/index.html", 3, "desk"),
        ])
        unrelated_words = {tok for _, _, _, tok, _ in res["classified"]["unrelated_word"]}
        self.assertIn("desktop", unrelated_words)
        self.assertIn("closedMatterProofDecodesKnownAndToleratesUnknowns", unrelated_words)
        unrelated_domain = {(p, tok) for p, _, _, tok, _ in res["classified"]["unrelated_domain"]}
        self.assertIn(("apps/web-relay/relay.ts", "signupDesk"), unrelated_domain)
        self.assertIn(("docs/design/2026-11-28-onboarding/index.html", "desk"), unrelated_domain)

    def test_migration_immutable_negative_and_history_evidence(self):
        files = {
            "apps/server/src/agent-service/test-support/desk-store-v2.sql": "opened_by in ('owner', 'desk')\n",
            "apps/server/src/agent-service/store/store-step.test.ts": (
                'const V2 = "../test-support/desk-store-v2.sql";\n'
                'const live = "desk.sqlite";\n'
            ),
            "scripts/gates/approved-drift.json": '{"note": "desk"}\n',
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
            [(p, ln, tok) for p, ln, _, tok, _ in res["active"]],
            [
                ("apps/server/src/agent-service/store/store-step.test.ts", 2, "desk"),
                ("docs/health/map.json", 2, "desk"),
            ],
        )
        self.assertEqual(
            [(p, ln, tok) for p, ln, _, tok, _ in res["classified"]["migration_input"]],
            [
                ("apps/server/src/agent-service/store/store-step.test.ts", 1, "desk-store-v2"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 0, "desk-store-v2"),
                ("apps/server/src/agent-service/test-support/desk-store-v2.sql", 1, "desk"),
            ],
        )
        immutable_reasons = {(p, tok, why) for p, _, _, tok, why in res["classified"]["immutable_evidence"]}
        self.assertIn(("scripts/gates/approved-drift.json", "desk", "pinned-gate-baseline"), immutable_reasons)
        self.assertIn(("apps/server/src/agent-service/agent-turns/turn-spine.test.ts", "desk-claim-hands-events", "opaque-inline-regression-case-id"), immutable_reasons)
        self.assertIn(("docs/health/map.json", "desk", "pinned-health-criterion-id"), immutable_reasons)
        self.assertEqual(len(res["classified"]["negative_test"]), 1)
        self.assertEqual(len(res["classified"]["history"]), 1)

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
        clean = dict(tracked=1, binary=[], counts={"active": 0}, surfaces={}, activePaths=[],
                     evidenceDigests={}, changedEvidence={}, active=[], classified={})
        with_active = dict(clean, counts={"active": 1}, active=[["a.ts", 1, 1, "desk", "production"]])
        with_drift = dict(clean, changedEvidence={"history": "abc"})
        for argv, payload, expected_exit in [
            (["prog", "--desk-inventory"], with_active, False),
            (["prog", "--desk-inventory"], with_drift, True),
            (["prog", "--desk-check"], with_active, True),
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


if __name__ == "__main__":
    unittest.main()
