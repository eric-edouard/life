import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";

import {
  agentChangeOf,
  agentInRole,
  agentOf,
  agentWaitOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { MOVE_REASONS } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import * as lifeLog from "../../core/log";
import { setSettings } from "../../core/settings";
import { requested } from "../../host/acts/change-todo-item";
import { ask } from "../../host/owner-requests/asks";
import type { AgentChange } from "../../records/registered-agent";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  NO_ANSWER,
  RUN_FAILURE,
} from "../../wire/main-session-wire";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { readMainBrief } from "../assignments/agent-packet";
import { standingPlaceOf } from "../assignments/role-agents";
import { applyAgentChanges } from "../moves/agent-changes";
import { SessionLive } from "../runtimes/contract";
import { NO_AGENT_CHOICE } from "../runtimes/runtime-for";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  flush,
  reply,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { askLife, keepMainSession } from "./main-session";
import { SETUP_INTERVIEW } from "./main-session-prompt";

// The main session (Ask Life, slice 1): registered on his first words, one agent service turn per ask on a session the runtime
// keeps, its lines heard as they come, its answer the words after its last tool call; one ask at a time, a retry under
// its key asks once, never woken by the clock, every registered agent tool refused on its turn. Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
});
afterAll(() => setSettings({ agentService: null }));

const main = () => agentInRole(t.agentService.db, "main");

test("fresh-install-no-choice: with nothing picked, his ask answers that he picks one in Settings › Agents, and no agent starts", async () => {
  setSettings({ agentService: {} });
  expect(await keepMainSession(t.agentService)).toBe(NO_AGENT_CHOICE);
  expect(t.fake.interactiveChecks).toBe(0);
  expect(
    await askLife(
      t.agentService,
      { key: "k", words: "Hello?" },
      () => undefined
    )
  ).toMatchObject({ kind: "error", what: NO_AGENT_CHOICE });
  expect(main()).toBeNull();
  expect(t.fake.said).toEqual([]);
});
test("a first hey on the ChatGPT setup choice starts on Codex without a manual model pick", async () => {
  t.agentService.runtimes = { codex: t.fake.runtime };
  setSettings({ agentService: { setupProvider: "codex" } });
  const { answer } = await asked("hey", (ref) =>
    t.fake.hear(ref, { kind: "words", text: "Hello." })
  );
  expect(main()?.runtime).toBe("codex");
  expect(answer).toEqual(reply("Hello."));
});

const turnsOf = (id: string) =>
  t.agentService.db
    .query<
      { cause: string; ended_at: string | null; outcome: string },
      [string]
    >(
      "select cause, outcome, ended_at from turn where agent_id = ? order by id"
    )
    .all(id);

const asked = (words: string, play: (ref: string) => unknown, key?: string) =>
  askedOf(t, words, play, key);

test("his first words register the main session and start its session holding its brief as its rules, his words its message; the answer is its text after its last tool call; the turn ends replied with its tokens and its billed cost", async () => {
  const { answer, lines, ref } = await asked("Where is my passport?", (r) => {
    t.fake.hear(r, { kind: "words", text: "Let me look." });
    t.fake.hear(r, {
      id: "c1",
      kind: "working",
      state: "pending",
      title: "fetch",
    });
    t.fake.hear(r, { kind: "words", text: "In the drawer, " });
    t.fake.hear(r, { kind: "words", text: "by your notes." });
  });
  expect(answer).toEqual(reply("In the drawer, by your notes."));
  expect(lines.map((l) => l.kind)).toEqual([
    "status",
    "thinking",
    "words",
    "step",
    "words",
    "words",
  ]);
  expect(lines[3]).toEqual({
    kind: "step",
    verb: "Opening",
    what: "the original source",
  });
  const a = main();
  expect(a).toMatchObject({ role: "main", session: ref, status: "active" });
  expect(t.fake.said[0]?.rules).toBe(readMainBrief());
  expect(t.fake.said[0]?.message).toContain(
    'His words, through Ask Life: "Where is my passport?"'
  );
  await flush();
  expect(turnsOf(a?.id ?? "")).toEqual([
    { cause: "main_ask", ended_at: expect.any(String), outcome: "replied" },
  ]);
  expect(
    t.agentService.db.query("select tokens_out, cost_usd from turn").get()
  ).toEqual({
    cost_usd: 0.002,
    tokens_out: 3,
  });
});

test("his next words go to the same session without its brief, with his screen's refs, keeping the session when only its profile copy is stale, nothing stopped; the clock never wakes it", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  await wakeDue(t.agentService);
  expect(t.fake.said).toHaveLength(1);
  // A stale profile copy cannot tell us which rules a running session received.
  seeding(t.agentService.db).run(
    "update agent set brief = 'old' where role = 'main'"
  );
  const lines: MainSessionLine[] = [];
  const next = askLife(
    t.agentService,
    { screen: { open: "matter:mat_x", tab: "inbox" }, words: "And this one?" },
    (l) => lines.push(l)
  );
  await flush();
  expect(t.fake.said[1]).toEqual({
    message:
      'His words, through Ask Life: "And this one?"\nOn his screen (refs; `fetch` opens one): {"open":"matter:mat_x","tab":"inbox"}\nHanded work takes about: booking 10 min, lookup 60 s, other 3 min, redraft 30 s, reply 60 s, research 5 min.',
    ref: first.ref,
    rules: readMainBrief(),
  });
  t.fake.hear(first.ref, { kind: "words", text: "It waits on Ana." });
  t.fake.exit(first.ref);
  expect(await next).toEqual(reply("It waits on Ana."));
  expect(agentInRole(t.agentService.db, "main")?.id).toBe(main()?.id);
  expect(t.fake.stopped).toEqual([]);
  expect(main()).toMatchObject({ brief: readMainBrief(), session: first.ref });
});

test("the setup interview's line comes after his screen only while his phone's tab is the setup interview", async () => {
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const next = askLife(
    t.agentService,
    {
      screen: { tab: SETUP_INTERVIEW },
      words: "I am moving to Lisbon in March",
    },
    () => undefined
  );
  await flush();
  const interview = t.fake.said[1]?.message ?? "";
  expect(interview).toContain(
    'On his screen (refs; `fetch` opens one): {"tab":"setup interview"}'
  );
  expect(interview).toContain(
    "\nSetup interview: Test's answer to Life's setup question."
  );
  t.fake.hear(first.ref, { kind: "words", text: "Lisbon, then." });
  t.fake.exit(first.ref);
  expect(await next).toEqual(reply("Lisbon, then."));
  // Any other tab: his words and the agent service's timings alone.
  const other = askLife(
    t.agentService,
    { screen: { tab: "thread" }, words: "And this one?" },
    () => undefined
  );
  await flush();
  expect(t.fake.said[2]?.message).not.toContain("Setup interview:");
  t.fake.hear(first.ref, { kind: "words", text: "It waits on Ana." });
  t.fake.exit(first.ref);
  expect(await other).toEqual(reply("It waits on Ana."));
});

test("an ask its session would not take keeps no retry key: the retry asks again; the main session holds no wait", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const { talk } = t.fake.runtime;
  t.fake.runtime.talk = () =>
    Promise.reject(new SessionLive("session is running"));
  expect(
    await askLife(t.agentService, { key: "k", words: "Again" }, () => undefined)
  ).toMatchObject({
    kind: "error",
    what: "Life's main session is busy or closed: send your words again.",
  });
  t.fake.runtime.talk = talk;
  const again = askLife(
    t.agentService,
    { key: "k", words: "Again" },
    () => undefined
  );
  await flush();
  const ref = t.fake.said.at(-1)?.ref ?? "";
  expect(t.fake.said.at(-1)?.message).toContain('"Again"');
  t.fake.hear(ref, { kind: "words", text: "Hi again." });
  t.fake.exit(ref);
  expect(await again).toEqual(reply("Hi again."));
  const a = main();
  const s = a && currentAssignmentOf(t.agentService.db, a.id);
  expect(a && s && agentWaitOf(a, s)).toBeNull();
});

test("diagnostic failures keep a safe Continue outcome under the original key, including cancellation without Stop", async () => {
  for (const failure of ["provider", "host", "stream", undefined] as const) {
    const ask = {
      key: failure ?? "cancel",
      words: "Check my recording settings",
    };
    const run = askLife(t.agentService, ask, () => undefined);
    await flush();
    const count = t.fake.said.length;
    t.fake.exit(t.fake.said.at(-1)?.ref ?? "", false, {
      failure,
      why: failure ? "private detail" : "cancelled",
    });
    const answer = await run;
    expect(answer).toMatchObject({
      kind: "error",
      code: "interrupted",
      what: failure ? RUN_FAILURE[failure] : COULD_NOT_FINISH,
    });
    expect(await askLife(t.agentService, ask, () => undefined)).toEqual(answer);
    expect(t.fake.said.length).toBe(count);
  }
});

test("a failed run answers a plain line, its raw reason only in the log, and ends its turn failed; a run with no words answers that it gave none", async () => {
  const { answer } = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "thinking" })
  );
  expect(answer).toMatchObject({
    kind: "error",
    code: "interrupted",
    what: NO_ANSWER,
  });
  const failing = askLife(t.agentService, { words: "Again" }, () => undefined);
  await flush();
  const logged = spyOn(lifeLog, "log");
  t.fake.exit(t.fake.said[1]?.ref ?? "", false, { why: "rate_limit" });
  expect(await failing).toMatchObject({
    kind: "error",
    what: COULD_NOT_FINISH,
  });
  expect(logged).toHaveBeenCalledWith("agent-service.turn", {
    ok: false,
    what: "main.failed",
    why: "rate_limit",
  });
  logged.mockRestore();
  await flush();
  expect(turnsOf(main()?.id ?? "").map((x) => x.outcome)).toEqual([
    "replied",
    "failed",
  ]);
});

test("presence registers nothing; a turn launching is never ended by the lost turns' sweep; a key with other words is refused", async () => {
  expect(await keepMainSession(t.agentService)).toBeUndefined();
  expect(t.fake.interactiveChecks).toBe(1);
  expect(main()).toBeFalsy();
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  // The sweep runs while the next ask reads its session's state, after its turn is written.
  const { state } = t.fake.runtime;
  t.fake.runtime.state = (async (ref: string) => {
    await endLostTurns(t.agentService);
    return await state(ref);
  }) as typeof state;
  const next = askLife(
    t.agentService,
    { key: "k2", words: "Again" },
    () => undefined
  );
  await flush();
  t.fake.runtime.state = state;
  expect(openTurn(t.agentService.db, main()?.id ?? "")?.ended_at).toBeNull();
  expect(
    await askLife(
      t.agentService,
      { key: "k2", words: "Other" },
      () => undefined
    )
  ).toEqual({ kind: "error", what: "Not done: this key asked other words." });
  t.fake.hear(first.ref, { kind: "words", text: "Again, hi." });
  t.fake.exit(first.ref);
  expect(await next).toEqual(reply("Again, hi."));
});

test("presence prepares a standing agent before its first thread without starting a turn", async () => {
  await standingPlaceOf(t.agentService, "main", readMainBrief());
  const before = t.fake.interactiveChecks;
  expect(await keepMainSession(t.agentService)).toBeUndefined();
  expect(t.fake.interactiveChecks).toBe(before + 1);
  expect(t.fake.said).toEqual([]);
  expect(main()?.session).toBeNull();
});

test("presence of a stopped main session, or one whose runtime can't run, says why and keeps nothing", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const id = main()?.id ?? "";
  const before = t.fake.interactiveChecks;
  // Its runtime is gone from the agent service.
  t.agentService.runtimes = {};
  expect(await keepMainSession(t.agentService)).toBe(
    MOVE_REASONS.blocked("pi")
  );
  t.agentService.runtimes = { pi: t.fake.runtime };
  seeding(t.agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [id]
  );
  expect(await keepMainSession(t.agentService)).toBe(
    "Life's main session is stopped."
  );
  expect(t.fake.interactiveChecks).toBe(before);
});

test("the main session whose runtime can't run answers why, on no other runtime, and stays on its own", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const id = main()?.id ?? "";
  const claude = fakeRuntime();
  claude.blocked = "Test: claude can't run";
  t.agentService.runtimes.claude = claude.runtime;
  seeding(t.agentService.db).run(
    "update agent set runtime = 'claude', session = null where id = ?",
    [id]
  );
  const said = t.fake.said.length;
  const answer = await askLife(
    t.agentService,
    { words: "Again" },
    () => undefined
  );
  expect(JSON.stringify(answer)).toContain("Test: claude can't run");
  expect(claude.said).toEqual([]);
  expect(t.fake.said).toHaveLength(said);
  expect(agentOf(t.agentService.db, id)?.runtime).toBe("claude");
});

test("his word never re-points the main session: it takes no other subject", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const agent = main()?.id ?? "";
  const refused = async (agentChange: AgentChange) => {
    const { id } = ask(
      requested("main-re-point", "Test: re-point", clock().toISOString()),
      { agent: AGENT_SERVICE_ID, agentChange, confidence: "high" },
      "connector",
      "asked in a chat",
      clock().getTime()
    );
    await applyAgentChanges(t.agentService);
    return agentChangeOf(t.agentService.db, id)?.error;
  };
  const error = "the main agent takes no other subject";
  expect(
    await refused({ action: "re_point", agent, steps: ["obs_00000000a101"] })
  ).toBe(error);
});
