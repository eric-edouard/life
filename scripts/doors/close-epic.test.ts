import { expect, test } from "bun:test";

import { checkEpicForClose } from "./close-epic";
import { findUntickedCheckboxes } from "./door-helpers";

// Regression case: epic-guards-close-epic
test("findUntickedCheckboxes catches unticked and quoted items and skips fenced code", () => {
  const body = [
    "## Plan",
    "- [x] P0 contract",
    "- [ ] E2 delete old store",
    "> * [ ] E3 remove bridge",
    "```ts inline```",
    "- [ ] after inline code",
    "````md",
    "```",
    "- [ ] inside 4-backtick fence",
    "```",
    "````",
    "- [ ] after 4-backtick fence",
  ].join("\n");
  expect(findUntickedCheckboxes(body)).toEqual([
    { line: 3, text: "E2 delete old store" },
    { line: 4, text: "E3 remove bridge" },
    { line: 6, text: "after inline code" },
    { line: 12, text: "after 4-backtick fence" },
  ]);
});

test("checkEpicForClose refuses unticked checkboxes, retiring hits, and grep errors", () => {
  const errors = checkEpicForClose({
    body: "- [x] Done\n- [ ] Delete old store\n",
    issueNumber: 2881,
    retiringEntries: [
      {
        args: ["oldHelper", "apps/server/src"],
        due: "2026-12-31",
        issue: 2881,
        max: 2,
        until: "closes",
      },
      {
        args: ["badPattern", "apps/server/src"],
        due: "2026-12-31",
        issue: 2881,
        max: 1,
        until: "closes",
      },
      {
        args: ["otherEpic", "apps/server/src"],
        due: "2026-12-31",
        issue: 9999,
        max: 5,
        until: "closes",
      },
    ],
    search: (args) =>
      args[0] === "oldHelper"
        ? { matches: ["a.ts:1:oldHelper", "b.ts:2:oldHelper"] }
        : { error: "git grep failed (exit 2)", matches: [] },
  });
  expect(errors).toHaveLength(3);
  expect(errors[0]).toContain("unticked checkbox");
  expect(errors[1]).toContain("still has 2 hit(s)");
  expect(errors[2]).toContain("errored: git grep failed (exit 2)");
});

test("checkEpicForClose passes when boxes are ticked and all issue entries are empty", () => {
  expect(
    checkEpicForClose({
      body: "- [x] Done\n",
      issueNumber: 2881,
      retiringEntries: [
        {
          args: ["oldHelper", "apps/server/src"],
          due: "2026-12-31",
          issue: 2881,
          max: 1,
          until: "closes",
        },
        {
          args: ["otherEpic", "apps/server/src"],
          due: "2026-12-31",
          issue: 9999,
          max: 5,
          until: "closes",
        },
      ],
      search: () => ({ matches: [] }),
    })
  ).toEqual([]);
});
