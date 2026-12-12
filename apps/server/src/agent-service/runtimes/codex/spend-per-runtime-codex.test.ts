import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { iso, MIN } from "../../../core/clock";
import { CODEX_HOME } from "../../../models/runtime-auth";
import { runtimeFakeProgram } from "../../test-support/runtime-fakes";
import {
  expectSpendRecorded,
  readCutSpend,
  readRecordedSpend,
} from "../../test-support/spend-checks";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import type { Agent, RunEnd, Runtime } from "../contract";
import { agentToolConnectionOf } from "../session-tool-credentials";
import { codexAppRuntime } from "./codex-app-runtime";

// desk-spend-every-end-per-runtime, Codex: a completed, failed, cancelled and stopped turn of the Codex runtime (over a
// made-up `codex app-server`) and one a restart cut (its rollout read) each record what it spent on the turn's row, each
// turn's tokens counted once though Codex reports the thread's running totals.

const agent: Agent = {
  agentToolConnection: agentToolConnectionOf("agt_0123456789ab"),
  effort: "low",
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: "gpt-5.4",
  title: "Agent: Test",
};

/** The model's silence past which the runtime stops a turn itself (`stoppedEndOf`). */
const SILENT_WITHIN_MS = 300;

/**
 * A made-up `codex app-server`: each turn spends 100 in and 10 out on the thread's total, then ends by its prompt's mark:
 * `[fail]`, `[hang]` (until interrupted), else completed. A `[late helper]` turn spends nothing of its own and hangs; its
 * interrupt writes the turn's end, then its helper's totals, then the reply.
 */
const FAKE_CODEX = runtimeFakeProgram(`
let input = 0;
let output = 0;
let turns = 0;
let active = null;
let buffer = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const end = (t, status, error = null) => send({ method: "turn/completed", params: { threadId: t.threadId, turn: { error, id: t.turnId, status } } });
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") send({ id: msg.id, result: {} });
    else if (msg.method === "thread/start") send({ id: msg.id, result: { thread: { id: "thr_1" } } });
    else if (msg.method === "thread/unsubscribe") send({ id: msg.id, result: {} });
    else if (msg.method === "turn/start") {
      turns += 1;
      const t = { threadId: msg.params.threadId, turnId: "turn_" + turns };
      const text = msg.params.input?.[0]?.text ?? "";
      send({ id: msg.id, result: { turn: { id: t.turnId, status: "inProgress" } } });
      send({ method: "item/agentMessage/delta", params: { delta: "working", itemId: "i1", ...t } });
      const isLate = text.includes("[late helper]");
      if (!isLate) {
        input += 100;
        output += 10;
        send({ method: "thread/tokenUsage/updated", params: { ...t, tokenUsage: { last: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, total: { cachedInputTokens: 0, inputTokens: input, outputTokens: output, totalTokens: input + output } } } });
      }
      if (text.includes("[helper]")) {
        // A subagent: its own thread, announced by the spawning item, spends on its own total.
        send({ method: "item/started", params: { ...t, item: { id: "c1", receiverThreadIds: ["thr_helper"], type: "collabAgentToolCall" } } });
        send({ method: "thread/tokenUsage/updated", params: { threadId: "thr_helper", turnId: "h1", tokenUsage: { total: { cachedInputTokens: 0, inputTokens: 1000, outputTokens: 100, totalTokens: 1100 } } } });
      }
      if (isLate) active = { ...t, isLate };
      else if (text.includes("[hang]")) active = t;
      else if (text.includes("[fail]")) end(t, "failed", { message: "provider down" });
      else end(t, "completed");
    } else if (msg.method === "turn/interrupt") {
      if (active) end(active, "interrupted");
      if (active?.isLate) {
        // A subagent still spending once its parent's turn ended: heard between turns.
        send({ method: "thread/tokenUsage/updated", params: { threadId: "thr_helper", turnId: "h2", tokenUsage: { total: { cachedInputTokens: 0, inputTokens: 5000, outputTokens: 500, totalTokens: 5500 } } } });
      }
      active = null;
      // Last: the client's cancel waits for it, so it has heard every line above.
      send({ id: msg.id, result: {} });
    }
  }
});
`);

const runtime = (silentWithin = SILENT_WITHIN_MS): Runtime =>
  codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, MIN, {
    readProgram: (): string => FAKE_CODEX,
    silentWithin,
  });

/** A made-up `token_count` line of a rollout, `ms` after `after`: the thread's total then. */
const countLine = (
  after: string,
  { input, ms }: { input: number; ms: number }
): string =>
  `{"type":"event_msg","timestamp":"${iso(Date.parse(after) + ms)}","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":${input},"cached_input_tokens":0,"output_tokens":${input / 10}}}}}\n`;

/** A completed, a failed, a cancelled and a stopped Codex turn, one after the other on one thread: their ends. */
const codexEnds = async (): Promise<RunEnd[]> => {
  const rt = runtime();
  const first = await rt.start(agent, "Go");
  const sent = async (prompt: string): Promise<RunEnd> =>
    await (await rt.send(agent, first.ref, prompt)).ended;
  const ends = [await first.ended, await sent("[fail]")];
  const hung = await rt.send(agent, first.ref, "[hang]");
  await hung.begun;
  await rt.cancel(first.ref);
  ends.push(await hung.ended, await sent("[hang] quiet"));
  await rt.stop(first.ref);
  return ends;
};

describe("the codex runtime's spend per turn", () => {
  it(
    "desk-spend-every-end-per-runtime: Codex's completed, failed, cancelled and stopped turns record their usage, each turn's once",
    async () => {
      const ends = await codexEnds();
      expect(ends.map((e) => e.why)).toStrictEqual([
        undefined,
        "provider down",
        "cancelled",
        "the model said nothing for 0.3 s",
      ]);
      // The thread's total grew by 100 in and 10 out each turn: each turn counts its own.
      expect(
        ends.map((e) => ({ in: e.usage?.tokensIn, out: e.usage?.tokensOut }))
      ).toStrictEqual(ends.map(() => ({ in: 100, out: 10 })));
      const rows = await Promise.all(ends.map(readRecordedSpend));
      for (const row of rows) {
        expectSpendRecorded(row);
      }
    },
    TEST_RUNTIME_TIMEOUT_MS
  );

  it("desk-spend-every-end-per-runtime: a Codex turn a restart cut keeps what its rollout says it spent since it started", async () => {
    const row = await readCutSpend(
      runtime().readSpentSince ?? ((): undefined => undefined),
      (ref, after) =>
        Bun.write(
          join(
            CODEX_HOME,
            "sessions",
            "2026",
            "11",
            "18",
            `rollout-2026-11-18T09-00-00-${ref}.jsonl`
          ),
          [
            countLine(after, { input: 500, ms: -MIN }),
            countLine(after, { input: 700, ms: MIN }),
            countLine(after, { input: 900, ms: 2 * MIN }),
          ].join("")
        )
    );
    expect(row).toStrictEqual({ outcome: "cut", tokensIn: 400, tokensOut: 40 });
  });
});

/** A turn's own thread spends 100 in and 10 out; its subagent's thread 1,000 in and 100 out (`FAKE_CODEX`). */
const WITH_HELPER = { in: 1100, out: 110 };

describe("codex-subagent-tokens-count", () => {
  it(
    "a Codex turn's usage counts the tokens its subagent's thread spent",
    async () => {
      const rt = runtime();
      const first = await rt.start(agent, "Go");
      await first.ended;
      const end = await (await rt.send(agent, first.ref, "[helper]")).ended;
      await rt.stop(first.ref);
      expect({
        in: end.usage?.tokensIn,
        out: end.usage?.tokensOut,
      }).toStrictEqual(WITH_HELPER);
    },
    TEST_RUNTIME_TIMEOUT_MS
  );

  it(
    "a subagent's totals heard between turns never become its parent thread's total",
    async () => {
      // Never the silent-model stop: only the cancel below may end the hung turn.
      const rt = runtime(MIN);
      const first = await rt.start(agent, "Go");
      await first.ended;
      const late = await rt.send(agent, first.ref, "[helper] [late helper]");
      await late.begun;
      await rt.cancel(first.ref);
      await late.ended;
      const next = await (await rt.send(agent, first.ref, "Next")).ended;
      await rt.stop(first.ref);
      expect({
        in: next.usage?.tokensIn,
        out: next.usage?.tokensOut,
      }).toStrictEqual({ in: 100, out: 10 });
    },
    TEST_RUNTIME_TIMEOUT_MS
  );
});
