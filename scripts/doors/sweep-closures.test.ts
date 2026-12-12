import { describe, expect, it } from "bun:test";
import { closureWarnings } from "./sweep-closures";

describe("closure-sweep", (): void => {
  it("use the close door's checks without executing issue text or reopening issues", (): void => {
    const warnings = closureWarnings(
      {
        issues: [
          { body: "- [ ] remaining", number: 1 },
          { body: "```\n- [ ] example\n```", number: 2 },
        ],
        merged: [],
      },
      [
        {
          args: ["retired"],
          due: "2026-12-31",
          issue: 2,
          max: 0,
          until: "gone",
        },
      ],
      (args: string[]): { matches: string[] } => ({ matches: args }),
      (): never => {
        throw new Error("unexpected PR lookup");
      }
    );
    expect(warnings).toStrictEqual([
      "Issue #1 · unticked checkbox at line 1: remaining",
      "Issue #2 · retiring search `retired` still has 1 hit(s)",
    ]);
  });

  it("ignore fenced verdicts and exempt tooling, fetch files only for candidates", (): void => {
    const warnings = closureWarnings(
      {
        issues: [],
        merged: [
          {
            body: ["```", "## Debt verdict", "example", "```"].join("\n"),
            number: 1,
          },
          { body: "", number: 2 },
          { body: "## Debt verdict\nVerdict: debt reduced", number: 3 },
        ],
      },
      [],
      (): never => {
        throw new Error("unexpected search");
      },
      (pr: number): string[] =>
        pr === 2 ? ["tools/sweep.sh"] : ["apps/server/src/example.ts"]
    );
    expect(warnings).toStrictEqual(["PR #1 · missing debt verdict"]);
  });
});
