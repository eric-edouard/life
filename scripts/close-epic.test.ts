import { expect, test } from "bun:test";
import { checkEpicForClose, findUntickedCheckboxes } from "./close-epic";

// Regression case: epic-guards-close-epic
test("findUntickedCheckboxes catches unticked items and ignores ticked ones and code fences", () => {
  const body = `
## Plan
- [x] P0 contract
- [ ] E2 delete old store
* [ ] E3 remove bridge

\`\`\`md
- [ ] example inside fence
\`\`\`
`;
  expect(findUntickedCheckboxes(body)).toEqual([
    { line: 4, text: "E2 delete old store" },
    { line: 5, text: "E3 remove bridge" },
  ]);
});

test("checkEpicForClose refuses unticked checkboxes, retiring hits, and rg errors", () => {
  const errors = checkEpicForClose({
    body: "- [x] Done\n- [ ] Delete old store\n",
    issueNumber: 2881,
    retiringEntries: [
      { args: ["-n", "oldHelper", "apps/server/src"], issue: 2881, max: 2 },
      { args: ["-n", "badPattern", "apps/server/src"], issue: 2881, max: 1 },
      { args: ["-n", "otherEpic", "apps/server/src"], issue: 9999, max: 5 },
    ],
    search: (args) =>
      args[1] === "oldHelper"
        ? { matches: ["a.ts:1:oldHelper", "b.ts:2:oldHelper"] }
        : { error: "rg failed (exit 2)", matches: [] },
  });
  expect(errors).toHaveLength(3);
  expect(errors[0]).toContain("unticked checkbox");
  expect(errors[1]).toContain("still has 2 hit(s)");
  expect(errors[2]).toContain("errored: rg failed (exit 2)");
});

test("checkEpicForClose passes when boxes are ticked and all issue entries are empty", () => {
  expect(
    checkEpicForClose({
      body: "- [x] Done\n",
      issueNumber: 2881,
      retiringEntries: [
        { args: ["-n", "oldHelper", "apps/server/src"], issue: 2881, max: 1 },
        { args: ["-n", "otherEpic", "apps/server/src"], issue: 9999, max: 5 },
      ],
      search: () => ({ matches: [] }),
    })
  ).toEqual([]);
});
