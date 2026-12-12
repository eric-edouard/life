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


if __name__ == "__main__":
    unittest.main()
