import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { iso, MIN } from "../../../core/clock";
import { CLAUDE_HOME } from "../../../core/platform";
import { fakeQueryFactory } from "../../test-support/claude-fake-query";
import {
  expectSpendRecorded,
  readCutSpend,
  readRecordedSpend,
} from "../../test-support/spend-checks";
import type { Agent, RunEnd, Runtime } from "../contract";
import { agentToolConnectionOf } from "../session-tool-credentials";
import { claudeSdkRuntime } from "./claude-sdk-runtime";

// desk-spend-every-end-per-runtime, Claude: a completed, failed, cancelled and stopped turn of the Claude runtime (over a
// made-up SDK) and one a restart cut (its transcript read) each record what it spent on the turn's row.

const agent: Agent = {
  agentToolConnection: agentToolConnectionOf("agt_0123456789ab"),
  effort: "low",
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: "claude-sonnet-4-6",
  title: "Agent: Test",
};

const runtime = (): Runtime =>
  claudeSdkRuntime(false, MIN, MIN, {
    query: fakeQueryFactory([], { interrupts: 0 }),
    readBlock: (): Promise<undefined> => Promise.resolve(undefined),
    readProgram: (): string => "/usr/local/bin/claude",
  });

/** The end of a Claude turn on prompt `prompt`; `isCancelled`: cancelled once begun. */
const endOf = async (prompt: string, isCancelled = false): Promise<RunEnd> => {
  const rt = runtime();
  const run = await rt.start(agent, prompt);
  if (isCancelled) {
    await run.begun;
    await rt.cancel(run.ref);
  }
  const end = await run.ended;
  await rt.stop(run.ref);
  return end;
};

/** A made-up answer line of a transcript, `ms` after `after`. */
const answerLine = (after: string, ms: number, id: string): string =>
  `{"type":"assistant","timestamp":"${iso(Date.parse(after) + ms)}","message":{"id":"${id}","usage":{"input_tokens":50,"output_tokens":7}}}\n`;

describe("the claude runtime's spend per turn", () => {
  it("desk-spend-every-end-per-runtime: Claude's completed, failed, cancelled and stopped turns record their usage", async () => {
    const completed = await endOf("Go");
    const failed = await endOf("[fail]");
    const cancelled = await endOf("[hang]", true);
    const stopped = await endOf("[wrong]");
    expect([cancelled.why, stopped.why]).toStrictEqual([
      "cancelled",
      "Read was called wrong 5 times",
    ]);
    const rows = await Promise.all(
      [completed, failed, cancelled, stopped].map(readRecordedSpend)
    );
    for (const row of rows) {
      expectSpendRecorded(row);
    }
    expect(rows[0]).toStrictEqual({
      outcome: "waited",
      tokensIn: 105,
      tokensOut: 10,
    });
  });

  it("desk-spend-every-end-per-runtime: a Claude turn a restart cut keeps what its transcript says it spent since it started", async () => {
    const row = await readCutSpend(
      runtime().readSpentSince ?? ((): undefined => undefined),
      (ref, after) =>
        Bun.write(
          join(CLAUDE_HOME, "projects", "-made-up", `${ref}.jsonl`),
          [-MIN, MIN, 2 * MIN]
            .map((ms, i) => answerLine(after, ms, `msg_${i}`))
            .join("")
        )
    );
    expect(row).toStrictEqual({ outcome: "cut", tokensIn: 100, tokensOut: 14 });
  });

  it("the shared assertion reports an end that recorded no usage", async () => {
    const row = await readRecordedSpend({ ok: false, why: "made-up end" });
    expect(() => expectSpendRecorded(row)).toThrow("with no usage on its row");
  });
});
