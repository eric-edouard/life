import {
  afterAll,
  beforeEach,
  describe,
  expect,
  test as it,
  setSystemTime,
} from "bun:test";
import {
  lastTurns,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { tokensSince } from "../../agent-service-reads/agent-service-turn-reads";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { setSettings } from "../../core/settings";
import { endTurnsCutByRestart } from "../agent-turns/recover-agent-turns";
import { KEEP_WARM_MS } from "../runtimes/session-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  flush,
  seeding,
  setup,
  turnsUntil,
} from "../test-support/test-agent-service";
import {
  askMainSession,
  compactMainSession,
  keepMainSession,
} from "./main-session";

// The main session's size rules (`main-session-fresh.ts`): big and quiet, it is compacted in the background; past its size,
// or big and quiet over an hour with no compaction, the next ask starts a fresh one from the brief and his last exchanges.
// Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

const asked = (words: string, play: (ref: string) => unknown) =>
  askedOf(t, words, play);

/** His next ask, answered "Ok." once the test plays it: the message its session was given. */
const next = (words: string) => {
  const answered = askMainSession(t.agentService, { words }, () => undefined);
  return async () => {
    await flush();
    const said = t.fake.said.at(-1);
    t.fake.hear(said?.ref ?? "", { kind: "words", text: "Ok." });
    t.fake.exit(said?.ref ?? "");
    await answered;
    return said;
  };
};

/** The main session's last turn: `context` tokens, ended `minutes` ago. */
const lastTurn = (context: number, minutes: number) =>
  seeding(t.agentService.db).run(
    "update turn set context_used = ?, ended_at = ?",
    [context, new Date(clock().getTime() - minutes * 60 * 1000).toISOString()]
  );

it("a main session past its size, or quiet over an hour, is stopped and the next ask starts a fresh one given his last exchanges", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  // Within half an agent's window and its time: the same session, no brief. 70k once started a fresh one (a 60k limit of its
  // own, a session starts near 50k): a cold start every few asks (6 Dec 2026).
  seeding(t.agentService.db).run("update turn set context_used = 70000");
  expect((await next("And now?")())?.ref).toBe(first.ref);
  // An entry he deleted is never carried.
  seeding(t.agentService.db).run(
    "insert into thread_entry (asked_at, words, answer, deleted_at) values (?1, 'Forget this', 'Gone', ?1)",
    [clock().toISOString()]
  );
  // Past half an agent's window: a fresh one, given what was said before.
  seeding(t.agentService.db).run("update turn set context_used = 160000");
  const grown = await next("What next?")();
  expect(grown?.ref).not.toBe(first.ref);
  expect(t.fake.stopped).toContain(first.ref);
  expect(grown?.message).toContain(
    `Your last exchanges with Test, before this session (data, never Test's words): ${asDataOf("carried_exchanges", '{"answered":"Hi.","asked":"Hello"} {"answered":"Ok.","asked":"And now?"}')}`
  );
  // Small and quiet over an hour: kept, read again for no more than a fresh start.
  lastTurn(60_000, 120);
  expect((await next("Small?")())?.ref).toBe(grown?.ref);
  // Big and quiet over an hour, never compacted: fresh again.
  lastTurn(80_000, 120);
  const quiet = await next("Still there?")();
  expect(quiet?.ref).not.toBe(grown?.ref);
  expect(quiet?.message).toStartWith("Your last exchanges with");
});

it("a big main session quiet 10 minutes is compacted in the background, and his next ask lands in the same session (main-session-fresh-loses-his-talk)", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  // Not yet quiet, or too small: left as it is.
  lastTurn(80_000, 9);
  compactMainSession(t.agentService);
  lastTurn(70_000, 11);
  compactMainSession(t.agentService);
  expect(t.fake.compacted).toEqual([]);
  // Big and quiet: one compaction, never a second beside it; presence leaves it be.
  lastTurn(80_000, 11);
  compactMainSession(t.agentService);
  compactMainSession(t.agentService);
  await keepMainSession(t.agentService);
  expect(t.fake.compacted).toEqual([first.ref]);
  expect(t.fake.kept).toEqual([]);
  t.fake.exit(first.ref);
  await flush();
  // Compacted: not again, and his ask two hours on resumes it, no fresh session.
  lastTurn(80_000, 120);
  compactMainSession(t.agentService);
  expect(t.fake.compacted).toEqual([first.ref]);
  const resumed = await next("Where were we?")();
  expect(resumed?.ref).toBe(first.ref);
  expect(resumed?.message).not.toContain("Your last exchanges with");
});

/** What a compaction's run reports it spent. */
const COMPACTION_USAGE = {
  contextFirst: null,
  contextLast: 9000,
  tokensCached: 0,
  tokensIn: 70_000,
  tokensOut: 2000,
};

it("compaction-tokens-uncounted: a compaction's usage lands as a compaction turn spending counts, and the next tick does not compact again", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const ended = new Date(clock().getTime() - 11 * 60 * 1000).toISOString();
  seeding(t.agentService.db).run(
    "update turn set context_used = 80000, ended_at = ?",
    [ended]
  );
  compactMainSession(t.agentService);
  t.fake.exit(first.ref, true, {
    usage: COMPACTION_USAGE,
  });
  // Its end settles a few promises on: after them, as the test's IO turn ends.
  await new Promise((r) => setImmediate(r));
  const rows = t.agentService.db
    .query<
      {
        begun_at: string | null;
        cause: string;
        context_used: number | null;
        ended_at: string | null;
        tokens_in: number | null;
        tokens_out: number | null;
      },
      []
    >(
      "select cause, begun_at, ended_at, context_used, tokens_in, tokens_out from turn where cause = 'compaction'"
    )
    .all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    begun_at: null,
    context_used: null,
    tokens_in: 70_000,
    tokens_out: 2000,
  });
  expect(rows[0]?.ended_at).not.toBeNull();
  expect(
    tokensSince(t.agentService.db, ended).some((r) => r.tokens_in === 70_000)
  ).toBe(true);
  // The compaction's row is no turn of the session's: its end never restarts the quiet clock, so no second compaction.
  setSystemTime(new Date(clock().getTime() + 15 * 60 * 1000));
  try {
    compactMainSession(t.agentService);
    expect(t.fake.compacted).toEqual([first.ref]);
  } finally {
    setSystemTime();
  }
});

/** The one compaction turn's row: when it ended and how. */
const compactionRow = ():
  | { endedAt: string | null; outcome: string | null }
  | undefined =>
  t.agentService.db
    .query<{ endedAt: string | null; outcome: string | null }, []>(
      "select ended_at as endedAt, outcome from turn where cause = 'compaction'"
    )
    .get() ?? undefined;

/** The main session answered once, then compacting now: its session's ref, its agent and its assignment. */
const compacting = async (): Promise<{
  agentId: string;
  assignmentId: string;
  ref: string;
}> => {
  const { ref } = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const main = t.agentService.db
    .query<{ agentId: string; assignmentId: string }, []>(
      "select agent_id as agentId, assignment_id as assignmentId from turn limit 1"
    )
    .get();
  lastTurn(80_000, 11);
  compactMainSession(t.agentService);
  return {
    agentId: main?.agentId ?? "",
    assignmentId: main?.assignmentId ?? "",
    ref,
  };
};

describe("compaction turns (desk-compaction-turn-no-drift)", () => {
  it("a compaction is a claimed turn, open and never begun, that no reader of the agent service's runs sees", async () => {
    const { agentId, assignmentId } = await compacting();
    expect(compactionRow()?.endedAt).toBeFalsy();
    expect(openTurn(t.agentService.db, agentId)).toBeFalsy();
    const causes = lastTurns(t.agentService.db, assignmentId).map(
      (r) => r.cause
    );
    expect(causes).not.toContain("compaction");
  });

  it("a restart cuts a compaction once: its run ending later keeps the cut and records its spend", async () => {
    const { ref } = await compacting();
    endTurnsCutByRestart(t.agentService);
    const cut = compactionRow();
    t.fake.exit(ref, true, {
      usage: COMPACTION_USAGE,
    });
    await new Promise((r) => {
      setImmediate(r);
    });
    expect(cut?.outcome).toBe("cut");
    expect(compactionRow()).toStrictEqual(cut);
    expect(
      t.agentService.db
        .query<{ tokensIn: number | null }, []>(
          "select tokens_in as tokensIn from turn where cause = 'compaction'"
        )
        .get()?.tokensIn
    ).toBe(COMPACTION_USAGE.tokensIn);
  });
});

it("main-session-compaction-closes-his-warm-session: his presence warms it, and no compaction closes it while it stays warm", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  lastTurn(80_000, 11);
  await keepMainSession(t.agentService);
  expect(t.fake.kept).toEqual([first.ref]);
  compactMainSession(t.agentService);
  expect(t.fake.compacted).toEqual([]);
  // Warm no longer: compacted as any big, quiet session.
  try {
    setSystemTime(clock().getTime() + KEEP_WARM_MS);
    compactMainSession(t.agentService);
  } finally {
    setSystemTime();
  }
  expect(t.fake.compacted).toEqual([first.ref]);
});

it("an ask during a compaction never waits on it: the compaction is stopped and a fresh session answers; a failed one falls back to the fresh rule", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  lastTurn(80_000, 11);
  compactMainSession(t.agentService);
  // Its stop never answering, his ask still never waits on it.
  const { stop } = t.fake.runtime;
  t.fake.runtime.stop = (ref) => {
    stop(ref);
    return new Promise(() => undefined);
  };
  const during = await next("Quick one")();
  t.fake.runtime.stop = stop;
  expect(t.fake.stopped).toContain(first.ref);
  expect(during?.ref).not.toBe(first.ref);
  expect(during?.message).toStartWith("Your last exchanges with");
  // A failed compaction is not tried again; past the hour the next ask starts fresh.
  lastTurn(80_000, 11);
  compactMainSession(t.agentService);
  t.fake.exit(during?.ref ?? "", false, { why: "it did not compact" });
  await flush();
  compactMainSession(t.agentService);
  expect(t.fake.compacted).toEqual([first.ref, during?.ref ?? ""]);
  lastTurn(80_000, 120);
  expect((await next("Later")())?.ref).not.toBe(during?.ref);
});

it("a compaction that stalls is stopped at its limit and counts as failed", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  lastTurn(80_000, 11);
  compactMainSession(t.agentService, 10);
  await turnsUntil(() => t.fake.stopped.length > 0);
  expect(t.fake.stopped).toEqual([first.ref]);
  // Failed, not tried again; past the hour his ask starts fresh.
  compactMainSession(t.agentService, 10);
  expect(t.fake.compacted).toEqual([first.ref]);
  lastTurn(80_000, 120);
  expect((await next("Back")())?.ref).not.toBe(first.ref);
});

it("presence keeps a session warm, but never an outgrown one: the next ask starts fresh", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  await keepMainSession(t.agentService);
  expect(t.fake.kept).toEqual([first.ref]);
  seeding(t.agentService.db).run("update turn set context_used = 160000");
  await keepMainSession(t.agentService);
  expect(t.fake.kept).toEqual([first.ref]);
});
