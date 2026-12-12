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


if __name__ == "__main__":
    unittest.main()
