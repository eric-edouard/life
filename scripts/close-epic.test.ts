import { expect, test } from "bun:test";
import {
  checkEpicForClose,
  findUntickedCheckboxes,
  parseMustBeEmptyPatterns,
  searchGitRef,
} from "./close-epic";

// Regression case: epic-guards-close-epic
test("findUntickedCheckboxes catches unticked items and ignores ticked ones and code fences", () => {
  const body = `
## Plan
- [x] P0 contract
- [ ] E2 delete matter-legacy
* [ ] E3 remove bridge

\`\`\`md
- [ ] example inside fence
\`\`\`
`;
  expect(findUntickedCheckboxes(body)).toEqual([
    { line: 4, text: "E2 delete matter-legacy" },
    { line: 5, text: "E3 remove bridge" },
  ]);
});

test("parseMustBeEmptyPatterns reads both fenced must-be-empty blocks and blocks after a Must be empty heading", () => {
  const body = `
## Must be empty
\`\`\`
# comment line
\\bappendMatter\\b
matter-legacy -- apps/server/src
\`\`\`

\`\`\`must-be-empty
matter-carry
\`\`\`
`;
  expect(parseMustBeEmptyPatterns(body)).toEqual([
    { paths: [], pattern: "\\bappendMatter\\b" },
    { paths: ["apps/server/src"], pattern: "matter-legacy" },
    { paths: [], pattern: "matter-carry" },
  ]);
});

test("checkEpicForClose refuses while checkboxes are unticked, must-be-empty searches hit, or retiring.json entries remain", () => {
  const body = `
- [x] Done
- [ ] Delete old store

## Must be empty
\`\`\`
\\bappendMatter\\b
\`\`\`
`;
  const errors = checkEpicForClose({
    body,
    issueNumber: 2443,
    retiringEntries: [
      {
        issue: 2443,
        max: 6,
        module: "apps/server/src/memory/matters/matter-carry",
      },
    ],
    search: (q) => ({
      matches: [`origin/main:apps/server/src/a.ts:10: ${q.pattern}`],
    }),
  });
  expect(errors).toHaveLength(3);
  expect(errors[0]).toContain("unticked checkbox");
  expect(errors[1]).toContain("must-be-empty search");
  expect(errors[2]).toContain("retiring.json still has");
});

test("checkEpicForClose passes when all boxes are ticked, searches are empty, and no retiring entry remains", () => {
  const body = `
- [x] Done

## Must be empty
\`\`\`
\\bdeadSymbol\\b
\`\`\`
`;
  expect(
    checkEpicForClose({
      body,
      issueNumber: 2443,
      retiringEntries: [
        {
          issue: 9999,
          max: 2,
          module: "apps/server/src/other",
        },
      ],
      search: () => ({ matches: [] }),
    })
  ).toEqual([]);
});

test("searchGitRef finds live matches on HEAD and returns empty for absent symbols", () => {
  const found = searchGitRef(
    { paths: ["apps/server/src"], pattern: "\\bappendMatter\\b" },
    "HEAD"
  );
  expect(found.error).toBeUndefined();
  expect(found.matches.length).toBeGreaterThan(0);

  const absent = searchGitRef(
    {
      paths: ["apps/server/src"],
      pattern: "definitely_nonexistent_epic_guard_symbol_987654",
    },
    "HEAD"
  );
  expect(absent).toEqual({ matches: [] });
});
