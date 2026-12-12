import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";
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

describe("scheduler trace", (): void => {
  it("keeps overlapping waits and runs without exposing job details", async () => {
    using state = testWorkspace();
    const trace = async (): Promise<unknown> => {
      const report =
        await Bun.$`LIFE_TOOLS_STATE=${state.path} bash tools/sweep.sh --trace`.json();
      return report.traceEvents;
    };
    expect(await trace()).toStrictEqual([]);
    await Bun.write(
      join(state.path, "history.jsonl"),
      `{"at":104,"cmd":"private","cwd":"private","lane":"land","rc":1,"run_s":3,"wait_s":1}
{"at":105,"lane":"private","rc":0,"run_s":3,"wait_s":0}`
    );
    const events = await trace();
    expect(events).toMatchObject([
      { name: "wait", tid: 1, ts: 0, dur: 1_000_000 },
      {
        name: "land",
        tid: 1,
        ts: 1_000_000,
        dur: 3_000_000,
        args: { failed: true },
      },
      {
        name: "other",
        tid: 2,
        ts: 2_000_000,
        dur: 3_000_000,
        args: { failed: false },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("private");
  });
});
