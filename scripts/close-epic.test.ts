import { expect, test } from "bun:test";
import {
  checkEpicForClose,
  findUntickedCheckboxes,
  parseMustBeEmptyLines,
  withOriginMainWorktree,
} from "./close-epic";
import { runRgLine } from "./retiring";

const REAL_2881_LINES = [
  "rg -n 'shownKeyOf\\.matterVersion\\(' apps/server/src -g '!*.test.ts'",
  "rg -n '\\.legacy\\b' apps/server/src -g '!**/memory/matters/matter-events.ts' -g '!*.test.ts'",
  "rg -n 'kind: \"notified\"' apps/server/src -g '!*.test.ts'",
  "rg -n '\\b(projectMatterLog|readMatterLog|foldMatterEvents|projectMatterEvents|emptyMatterFold)\\(' apps/server/src -g '!**/memory/matters/matter-index.ts' -g '!**/memory/matters/matter-events.ts' -g '!**/desk/store/store-step.ts' -g '!*.test.ts'",
] as const;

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

test("parseMustBeEmptyLines reads real #2881 rg lines only after a Must be empty heading", () => {
  const body = `
## Notes
\`\`\`sh
rg -n 'ignored_outside_section' apps/server/src
\`\`\`

## Must be empty on origin/main
\`\`\`sh
# comment line
${REAL_2881_LINES.join("\n")}
\`\`\`
`;
  expect(parseMustBeEmptyLines(body)).toEqual([...REAL_2881_LINES]);
});

test("checkEpicForClose refuses on real #2881 lines that hit on origin/main today", () => {
  const body = `
- [x] Done

## Must be empty on origin/main
\`\`\`sh
${REAL_2881_LINES[0]}
${REAL_2881_LINES[1]}
\`\`\`
`;
  const errors = withOriginMainWorktree((dir) =>
    checkEpicForClose({
      body,
      issueNumber: 2881,
      retiringEntries: [],
      search: (line) => runRgLine(line, dir),
    })
  );
  expect(errors).toHaveLength(2);
  expect(errors[0]).toContain("still has");
  expect(errors[1]).toContain("still has");
});

test("checkEpicForClose refuses unticked checkboxes, rg errors, and remaining retiring.json entries", () => {
  const body = `
- [x] Done
- [ ] Delete old store

## Must be empty on origin/main
\`\`\`sh
grep -n foo apps/server/src
\`\`\`
`;
  const errors = checkEpicForClose({
    body,
    issueNumber: 2881,
    retiringEntries: [
      {
        issue: 2881,
        max: 4,
        rg: REAL_2881_LINES[0],
      },
    ],
    search: (line) => runRgLine(line),
  });
  expect(errors).toHaveLength(3);
  expect(errors[0]).toContain("unticked checkbox");
  expect(errors[1]).toContain("errored: expected rg command");
  expect(errors[2]).toContain("retiring.json still has");
});

test("checkEpicForClose passes when all boxes are ticked, searches are empty, and no retiring entry remains", () => {
  const body = `
- [x] Done

## Must be empty on origin/main
\`\`\`sh
rg -n 'definitely_nonexistent_epic_guard_symbol_987654' apps/server/src -g '!*.test.ts'
\`\`\`
`;
  expect(
    checkEpicForClose({
      body,
      issueNumber: 2881,
      retiringEntries: [
        {
          issue: 9999,
          max: 2,
          rg: "rg -n 'other' apps/server/src",
        },
      ],
      search: (line) => runRgLine(line),
    })
  ).toEqual([]);
});
