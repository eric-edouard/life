import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  agentChangeOf,
  agentOf,
  agentWaitOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  agentInRole,
  ownAssignmentOf,
} from "../../agent-service-reads/assignment-reads";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { MOVE_REASONS } from "../../agent-service-reads/move-read";
import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import * as reporting from "../../core/developer-reporting";
import { AGENT_SERVICE_ID, OWNER_ASKER } from "../../core/life-names";
import * as lifeLog from "../../core/log";
import {
  AGENT_SERVICE_STORE,
  AGENT_SERVICE_PROMPT_SUGGESTION,
} from "../../core/paths";
import { setSettings } from "../../core/settings";
import { ask } from "../../host/acts/asks";
import { requested } from "../../host/acts/change-todo-item";
import { readLedger } from "../../memory/ledger/read-ledger";
import * as matters from "../../memory/matters/matters";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  RECIPIENT_RULE,
  TOOL_RECIPIENT_RULE,
  readAskPage,
} from "../../memory/owner-requests/owner-request-pages";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { LEDGER } from "../../memory/store/memory-paths";
import { readToldLife } from "../../memory/units/told-life";
import { readOwnerName } from "../../models/prompt-parts";
import type { AgentChange } from "../../records/registered-agent";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  presentThreadFailure,
  COULD_NOT_FINISH,
  NO_ANSWER,
  RUN_FAILURE,
} from "../../wire/main-session-wire";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { readMainBrief, rulesOf } from "../assignments/agent-packet";
import { openAssignment, register } from "../assignments/assignment-writes";
import { standingPlaceOf } from "../assignments/role-agents";
import { SessionLive } from "../contracts/contract";
import * as connections from "../contracts/not-connected";
import { applyAgentChanges } from "../moves/agent-changes";
import { NO_AGENT_CHOICE } from "../runtimes/runtime-for";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  flush,
  matterView,
  reply,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { askLife, keepMainSession } from "./main-session";
import { SETUP_INTERVIEW } from "./main-session-prompt";
import { DRAFT_ASK } from "./main-session-screen";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";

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

test("fresh-install-no-choice: with nothing picked, his ask answers that he picks one in Settings › AI usage, and no agent starts", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    setSettings({ agentService: {} });
    expect(await keepMainSession(t.agentService)).toBe(NO_AGENT_CHOICE);
    expect(t.fake.interactiveChecks).toBe(0);
    expect(
      await askLife(
        t.agentService,
        { key: "k", words: "Hello?" },
        () => undefined
      )
    ).toMatchObject({
      kind: "error",
      action: "open_agents_settings",
      what: "Choose an AI account for Ask Life.",
    });
    expect(
      presentThreadFailure(
        threadEntriesAskedIn(t.agentService.db, "", "9999")[0]?.error,
        { timeZoneOf: () => "UTC" }
      )
    ).toMatchObject({
      action: "open_agents_settings",
      canContinue: false,
      isBlocked: false,
    });
    expect(main()).toBeNull();
    expect(t.fake.said).toEqual([]);
    expect(reports).not.toHaveBeenCalled();
  } finally {
    reports.mockRestore();
  }
});
test("a first hey on the ChatGPT setup choice starts on Codex without a manual model pick", async () => {
  t.agentService.runtimes = { codex: t.fake.runtime };
  setSettings({ agentService: { setupProvider: "codex" } });
  const { answer } = await asked("hey", (ref) =>
    t.fake.hear(ref, { kind: "words", text: "Hello." })
  );
  expect(main()?.runtime).toBe("codex");
  expect(answer as unknown).toEqual(reply("Hello."));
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

/** A turn that calls registered agent tool `name` with `args`, then answers "**On it**.". */
const simulateAgentToolServer =
  (name: string, args: Record<string, unknown>) => async (r: string) => {
    await callRegisteredAgentTool(main()?.id ?? "", name, args);
    t.fake.hear(r, { kind: "words", text: "**On it**." });
  };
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
  expect(answer as unknown).toEqual(reply("In the drawer, by your notes."));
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
  if (!a) {
    throw new Error("no main session");
  }
  expect(a).toMatchObject({ role: "main", session: ref, status: "active" });
  expect(t.fake.said[0]?.rules).toBe(rulesOf(a, true));
  expect(t.fake.said[0]?.message).toContain(
    'His words, through Ask Life: "Where is my passport?"'
  );
  await flush();
  expect(turnsOf(a.id) as unknown).toEqual([
    {
      cause: "main_ask",
      ended_at: expect.any(String) as unknown,
      outcome: "replied",
    },
  ]);
  expect(
    t.agentService.db.query("select tokens_out, cost_usd from turn").get()
  ).toEqual({
    cost_usd: 0.002,
    tokens_out: 3,
  });
});

test("his next words go to the same session without its brief, with his screen's refs, keeping the session when only its profile copy is stale, nothing stopped; the clock never wakes it", async () => {
  // Everything connected: nothing is said before his own words.
  using _connected = spyOn(connections, "notConnected").mockReturnValue([]);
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
    {
      screen: { open: "matter:mat_x", tab: "messaging" },
      words: "And this one?",
    },
    (l) => {
      lines.push(l);
    }
  );
  await flush();
  const currentMain = main();
  if (!currentMain) {
    throw new Error("no main session");
  }
  const { message, ...sent } = t.fake.said[1] ?? {};
  expect(message).toMatch(
    /^On his screen as he asked \([^\n]*\):\n<life-data[^\n]*>\n?\{"open":"matter:mat_x","tab":"messaging"\}\n?<\/life-data>\nNow \d{4}-\d\d-\d\d \d\d:\d\d\.\nHis words, through Ask Life: "And this one\?"$/u
  );
  expect(sent).toEqual({ ref: first.ref, rules: rulesOf(currentMain, true) });
  t.fake.hear(first.ref, { kind: "words", text: "It waits on Ana." });
  t.fake.exit(first.ref);
  expect((await next) as unknown).toEqual(reply("It waits on Ana."));
  expect(agentInRole(t.agentService.db, "main")?.id).toBe(main()?.id);
  expect(t.fake.stopped).toEqual([]);
  expect(main()).toMatchObject({ brief: readMainBrief(), session: first.ref });
});

test("a chat page's draft ask says what that page can show; no other ask does", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const screens = [
    { open: "chat:whatsapp|1@s.whatsapp.net", tab: DRAFT_ASK },
    { open: "chat:whatsapp|1@s.whatsapp.net", tab: "thread" },
    { tab: DRAFT_ASK },
  ];
  const sayDone = (r: string) =>
    t.fake.hear(r, { kind: "words", text: "Done." });
  for (const [i, screen] of screens.entries()) {
    await askedOf(t, { screen, words: "Draft a reply" }, sayDone);
    expect(
      t.fake.said[i + 1]?.message.includes("Asked from the chat open on Test's")
    ).toBe(i === 0);
  }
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
  expect(interview).toContain('{"tab":"setup interview"}');
  expect(interview).toContain(
    "\nSetup interview: Test's answer to Life's setup question."
  );
  t.fake.hear(first.ref, { kind: "words", text: "Lisbon, then." });
  t.fake.exit(first.ref);
  expect((await next) as unknown).toEqual(reply("Lisbon, then."));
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
  expect((await other) as unknown).toEqual(reply("It waits on Ana."));
});

test("an ask its session would not take keeps no retry key: the retry asks again; the main session holds no wait", async () => {
  await asked("Hello", (r) => t.fake.hear(r, { kind: "words", text: "Hi." }));
  const talk = t.fake.runtime.talk.bind(t.fake.runtime);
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
  expect((await again) as unknown).toEqual(reply("Hi again."));
  const a = main();
  const s = a && currentAssignmentOf(t.agentService.db, a.id);
  expect(a && s && agentWaitOf(a, s)).toBeNull();
});

test("diagnostic failures keep a safe Continue outcome under the original key, including cancellation without Stop", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    for (const [failure, providerFailure] of [
      ["provider", "usage_limit"],
      ["provider", "transport_error"],
      ["provider", "permission_error"],
      ["provider", "validation_error"],
      ["provider", undefined],
      ["host", undefined],
      ["stream", undefined],
      [undefined, undefined],
    ] as const) {
      const ask = {
        key: providerFailure ?? failure ?? "cancel",
        words: "Check my recording settings",
      };
      const run = askLife(t.agentService, ask, () => undefined);
      await flush();
      const count = t.fake.said.length;
      t.fake.exit(t.fake.said.at(-1)?.ref ?? "", false, {
        failure,
        providerFailure,
        why: failure ? "private detail" : "cancelled",
      });
      const answer = await run;
      expect(answer).toMatchObject({
        kind: "error",
        code: "interrupted",
        what: failure
          ? RUN_FAILURE[providerFailure ?? failure]
          : COULD_NOT_FINISH,
      });
      expect(await askLife(t.agentService, ask, () => undefined)).toEqual(
        answer
      );
      expect(t.fake.said.length).toBe(count);
    }
    expect(reports.mock.calls.map(([, event]) => event)).toEqual([
      "provider_other_limit_unknown",
      "provider_other_failed",
      "provider_other_failed",
      "provider_other_failed",
      "provider_other_failed",

      "ask_host_stopped",
      "ask_stream_lost",
      "ask_interrupted",
    ]);
  } finally {
    reports.mockRestore();
  }
});

test("structured usage_limit failures keep fixed diagnostic and Continue identity without leaking private text", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    const resetAt = new Date(clock().getTime() + 2 * 3_600_000).toISOString();
    const ask = { key: "limit-verified", words: "Remember to call Sam" };
    const run = askLife(t.agentService, ask, () => undefined);
    await flush();
    const ref = t.fake.said.at(-1)?.ref ?? "";
    await callRegisteredAgentTool(main()?.id ?? "", "change_directory_entry", {
      action: "add",
      kind: "area",
      name: "Travel",
      said: ask.words,
    });
    t.fake.exit(ref, false, {
      failure: "provider",
      providerFailure: "usage_limit",
      providerUsage: {
        limit: {
          kind: "session",
          resetsAt: resetAt,
          windowDurationMins: 300,
        },
        provider: "Codex",
      },
      why: "private-account@example.com exceeded quota",
    });
    const answer = await run;
    expect(answer).toMatchObject({
      code: "blocked",
      kind: "error",
    });
    expect(answer.kind === "error" ? answer.what : "").toContain(
      "Codex reached its 5-hour limit until"
    );
    expect(answer.kind === "error" ? answer.what : "").not.toContain(
      "private-account@example.com"
    );
    expect(reports.mock.calls.map(([, event]) => event)).toEqual([
      "provider_codex_plan_limit",
    ]);

    // Continue preserves fixed identity, confirmed receipts, and clean ended wording (no raw JSON).
    const entry = answer.kind === "error" ? answer.entry : undefined;
    const resumed = askLife(
      t.agentService,
      { continues: entry, key: "limit-continue", words: "Continue" },
      () => undefined
    );
    await flush();
    const nextMessage = t.fake.said.at(-1)?.message ?? "";
    expect(nextMessage).toContain("interrupted_asks");
    expect(nextMessage).toContain('Added area \\"Travel\\"');
    expect(nextMessage).toContain("Codex reached its 5-hour limit until");
    expect(nextMessage).not.toContain('\\"failure\\":\\"usage_limit\\"');
    const nextRef = t.fake.said.at(-1)?.ref ?? "";
    t.fake.hear(nextRef, { kind: "words", text: "Travel was already added." });
    t.fake.exit(nextRef);
    expect(await resumed).toMatchObject({
      acts: [],
      kind: "reply",
      text: "Travel was already added.",
    });

    // Unknown throttle without verified window names provider without claiming plan exhaustion.
    const throttleRun = askLife(
      t.agentService,
      { key: "limit-throttle", words: "Check flights" },
      () => undefined
    );
    await flush();
    t.fake.exit(t.fake.said.at(-1)?.ref ?? "", false, {
      failure: "provider",
      providerFailure: "usage_limit",
      providerUsage: { provider: "Claude" },
      usedBackup: true,
      why: "secret-org-id rate limit",
    });
    const throttleAnswer = await throttleRun;
    expect(throttleAnswer).toMatchObject({
      code: "interrupted",
      kind: "error",
      what: "Claude limited this request. Wait a moment, then continue, or check AI accounts on your computer.",
    });
    expect(reports.mock.calls.map(([, event]) => event)).toEqual([
      "provider_codex_plan_limit",
      "provider_claude_backup_limit_unknown",
    ]);
  } finally {
    reports.mockRestore();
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

/** A made-up card. */
const card = (question: string) => ({
  context: "A made-up reason to ask.",
  deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  question,
  title: "a test",
});

const callRegisteredAgentTool = (id: string, name: string, args: unknown) =>
  callAgentToolOf(t, id, name, args);

test("presence registers nothing; a turn launching is never ended by the lost turns' sweep; a key with other words is refused", async () => {
  expect(await keepMainSession(t.agentService)).toBeUndefined();
  expect(t.fake.interactiveChecks).toBe(1);
  expect(main()).toBeFalsy();
  const first = await asked("Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  // The sweep runs while the next ask reads its session's state, after its turn is written.
  const session = t.fake.runtime.session.bind(t.fake.runtime);
  t.fake.runtime.session = async (ref) => {
    await endLostTurns(t.agentService);
    return await session(ref);
  };
  const next = askLife(
    t.agentService,
    { key: "k2", words: "Again" },
    () => undefined
  );
  await flush();
  t.fake.runtime.session = session;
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
  expect((await next) as unknown).toEqual(reply("Again, hi."));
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
  // Raw provider/host block text never reaches the owner verbatim; classified fixed line and action do.
  expect(answer).toMatchObject({
    action: "open_ai_accounts",
    kind: "error",
    what: "Claude isn't available on your computer now.",
  });
  expect(JSON.stringify(answer)).not.toContain("Test: claude can't run");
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

test("on his words the main session acts through its agent tool server: each act's `said` must be his words of this ask; it tells an agent, stops one, asks a card as his; never on itself; no other agent has its acts", async () => {
  // The connector's waits read the agent service's own store (`readAgentServiceStore`): this test's agent service is it.
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(LEDGER, { force: true });
  t.agentService.db = openAgentServiceStore();
  const other = register(t.agentService, {
    brief: "Test brief",
    folder: t.dir,
    runtime: "pi",
  });
  const own =
    ownAssignmentOf(t.agentService.db, other) ??
    openAssignment(t.agentService, other, { openedBy: "owner" });
  const words =
    "Tell the test agent to book the dentist, then stop it. Ask me about Friday. The names keep coming out wrong.";
  const results: Record<string, string> = {};
  // Another asker's card, which his word may close (case parity-close-expired-cards).
  const { id: stale } = await submitOwnerRequest("planner", card("Stale?"));
  // The agent service's tick, as often as the event loop turns, until the ask is answered.
  const asking = new AbortController();
  const ticking = (async (): Promise<void> => {
    while (!asking.signal.aborted) {
      await applyAgentChanges(t.agentService);
      await flush();
    }
  })();
  let answered: unknown;
  try {
    ({ answer: answered } = await asked(words, async (r) => {
      const id = main()?.id ?? "";
      // All in one millisecond (the clock stands still): each act's ask is its own.
      const act = async (name: string, args: unknown) => {
        results[name] = await callRegisteredAgentTool(id, name, args);
      };
      results.notHis = await callRegisteredAgentTool(
        id,
        "forward_owner_ask_to_agent",
        {
          agent: other,
          said: "Buy a boat for Ana",
        }
      );
      await act("forward_owner_ask_to_agent", {
        agent: other,
        said: "book the dentist",
      });
      results.self = await callRegisteredAgentTool(
        id,
        "change_registered_agent",
        {
          action: "stop",
          agent: id,
          said: "then stop it",
        }
      );
      await act("change_registered_agent", {
        action: "stop",
        agent: other,
        said: "then stop it",
      });
      results.noSaid = await callRegisteredAgentTool(
        id,
        "submit_request_for_owner",
        card("Friday?")
      );
      await act("submit_request_for_owner", {
        ...card("Friday?"),
        said: "Ask me about Friday",
      });
      results.withdraw = await callRegisteredAgentTool(
        id,
        "submit_request_for_owner",
        {
          said: "Ask me about Friday",
          why: "He asked to close it",
          withdraw: stale,
        }
      );
      t.fake.hear(r, { kind: "words", text: "**Done**." });
    }));
  } finally {
    asking.abort();
    await ticking;
  }
  expect(results.notHis).toContain("Not done");
  expect(results.self).toContain("never changes itself");
  expect(results.noSaid).not.toContain("Not done");
  expect(results.withdraw).not.toContain("Not done");
  expect(agentQuestionsNow().find((d) => d.id === stale)?.state).toBe(
    "withdrawn"
  );
  expect(results.change_registered_agent).toContain('\\"state\\":\\"done\\"');
  expect(agentOf(t.agentService.db, other)?.status).toBe("stopped");
  // His words reach the agent through the spoken-ask intake, as he said them, on its own assignment, never by meaning.
  const told = readLedger().findLast((a) => a.after.to === own);
  expect(told?.instruction?.quote).toBe("book the dentist");
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  expect(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "")
  ).toMatchObject({
    at: told?.instruction?.at ?? "",
    words: "book the dentist",
  });
  // Regression case `told-ask-carries-screen`: his "it" was what his screen showed, which the agent never saw.
  const screen = { open: "unit_test_mail", title: "A made-up valuation mail" };
  const entry = Number(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "").entry
  );
  seeding(t.agentService.db).run(
    "update thread_entry set screen = ? where id = ?",
    [JSON.stringify(screen), entry]
  );
  seeding(t.agentService.db).run(
    "update thread_entry set screen = ? where id != ?",
    [JSON.stringify({ open: "unit_other" }), entry]
  );
  expect(
    readForwardedOwnerAsk(t.agentService, { id: own }, told?.id ?? "")
  ).toMatchObject({
    screen,
  });
  // The card is his own (`owner`): his answer wakes no agent.
  expect(agentQuestionsNow().find((d) => d.question === "Friday?")?.asker).toBe(
    OWNER_ASKER
  );
  // Its answer carries its acts, from what each act wrote, with its words.
  expect(answered).toEqual(
    reply("**Done**.", {
      acts: [
        { agent: "Test brief", kind: "agent", told: "book the dentist" },
        { agent: "Test brief", kind: "agent", told: "then stop it" },
        {
          kind: "requestForOwner",
          requestForOwner: expect.any(String) as unknown,
        },
        {
          kind: "requestForOwner",
          requestForOwner: expect.any(String) as unknown,
        },
      ],
    })
  );
  // No other agent has its acts: a worker is refused them.
  expect(
    await callRegisteredAgentTool(other, "forward_owner_ask_to_agent", {
      agent: other,
      said: "x",
    })
  ).toContain("Tool forward_owner_ask_to_agent not found");
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
}, 30_000);

test("an answer carries its turn's acts: an agent told (handed work, Life's eyes on his words), a card asked as his, a matter marked", async () => {
  const other = register(t.agentService, {
    brief: "Test dentist agent",
    folder: t.dir,
    runtime: "pi",
  });
  if ((ownAssignmentOf(t.agentService.db, other) ?? "") === "") {
    openAssignment(t.agentService, other, { openedBy: "owner" });
  }
  const told = await asked(
    "Tell the dentist agent to move my appointment",
    simulateAgentToolServer("forward_owner_ask_to_agent", {
      agent: other,
      said: "move my appointment",
    })
  );
  expect(told.answer as unknown).toEqual(
    reply("**On it**.", {
      acts: [
        {
          agent: "Test dentist agent",
          kind: "agent",
          told: "move my appointment",
        },
      ],
    })
  );
  expect(told.lines).toContainEqual({ kind: "reaction", with: "👀" });
  expect(t.agentService.db.query("select kind from handed_work").all()).toEqual(
    [{ kind: "other" }]
  );
  const carded = await asked(
    "Ask me later about the dentist bill",
    simulateAgentToolServer("submit_request_for_owner", {
      ...card("The dentist bill?"),
      said: "Ask me later about the dentist bill",
    })
  );
  expect(carded.answer as unknown).toEqual(
    reply("**On it**.", {
      acts: [
        {
          kind: "requestForOwner",
          requestForOwner:
            agentQuestionsNow().find((d) => d.question === "The dentist bill?")
              ?.id ?? "",
        },
      ],
    })
  );
  // life#1103: a matter marked by his word answers `done` with its matter.
  const matter = {
    ...matterView("matter_aaaaaaaaaaaa", []),
    name: "Mend the test boiler",
    steps: [
      {
        at: "2026-11-10T10:00:00.000Z",
        day: "2026-11-10",
        kind: "promise" as const,
        quote: "it",
        ref: "obs_000000000001",
        text: "it",
      },
    ],
  };
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([matter]);
  try {
    const marked = await asked(
      "Mark the boiler as done",
      simulateAgentToolServer("correct_memory", {
        correction: {
          kind: "outdated",
          matter: matter.id,
        },
        said: "Mark the boiler as done",
      })
    );
    expect(marked.answer as unknown).toEqual(
      reply("**On it**.", {
        acts: [
          {
            kind: "done",
            matter: matter.id,
            ref: matter.id,
            what: "Closed a matter as done",
          },
        ],
      })
    );
  } finally {
    book.mockRestore();
  }
});

// life#1103: an agent holding several matters gets his words on the one he means.
test("`forward_owner_ask_to_agent` on an assignment the agent holds open puts his words there; one it does not hold is refused", async () => {
  const other = register(t.agentService, {
    brief: "Test agent of two matters",
    folder: t.dir,
    runtime: "pi",
  });
  openAssignment(t.agentService, other, {
    matter: "obs_test_one",
    openedBy: "owner",
  });
  const second = openAssignment(t.agentService, other, {
    matter: "obs_test_two",
    openedBy: "owner",
  });
  const results: string[] = [];
  await asked(
    "Tell it to call the second test garage, and call the first test garage",
    async (r) => {
      const id = main()?.id ?? "";
      results.push(
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the second test garage",
          to: second,
        }),
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the second test garage",
          to: "asg_not_its_own",
        }),
        // life#1146: the same words to its own assignment, named or not, are told once.
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the first test garage",
          to: ownAssignmentOf(t.agentService.db, other),
        }),
        await callRegisteredAgentTool(id, "forward_owner_ask_to_agent", {
          agent: other,
          said: "call the first test garage",
        })
      );
      t.fake.hear(r, { kind: "words", text: "**On it**." });
    }
  );
  expect(results[0]).toContain(`\\"assignment\\":\\"${second}\\"`);
  expect(
    readLedger().find((a) => a.after.to === second)?.instruction?.quote
  ).toBe("call the second test garage");
  expect(results[1]).toContain("is not an open assignment of");
  expect(
    readLedger().filter(
      (a) => a.instruction?.quote === "call the first test garage"
    )
  ).toHaveLength(1);
});

test("Ask Life has everything (his rulings of 22 Nov 2026): his to-do list, an appointment, what he tells Life and his directory, each only on his words of this ask, through the connector's own writers", async () => {
  const results: Record<string, string> = {};
  const since = clock();
  const prior = "Remember to use violet for project charts";
  await asked(prior, (r) => t.fake.hear(r, { kind: "words", text: "Okay." }));
  const { answer } = await asked(
    "Remember that the test boiler is fixed. Add a project Home under the area nowhere.",
    async (r) => {
      const id = main()?.id ?? "";
      const call = async (key: string, name: string, args: unknown) => {
        results[key] = await callRegisteredAgentTool(id, name, args);
      };
      await call("apt", "remove_or_restore_life_appointment", {
        action: "remove",
        appointment: "apt_0123456789ab",
        said: "Remember that the test boiler is fixed",
      });
      await call("told", "save_owner_words_to_memory", {
        said: "the test boiler is fixed",
      });
      await call("priorTurn", "save_owner_words_to_memory", {
        said: prior,
      });
      // Checked on a copy first, as the connector's: refused, nothing changed.
      await call("dir", "change_directory_entry", {
        action: "add",
        area: "nowhere",
        kind: "project",
        name: "Home",
        said: "Add a project Home under the area nowhere",
      });
      t.fake.hear(r, { kind: "words", text: "**Done**." });
    }
  );
  expect(results.apt).toContain('\\"result\\":\\"failed\\"');
  expect(results.told).toContain("Kept");
  expect(results.priorTurn).toContain("Kept");
  const saved = readToldLife(since);
  expect(saved.map((e) => e.text)).toStrictEqual([
    "the test boiler is fixed",
    prior,
  ]);
  expect(
    answer.kind === "reply" &&
      answer.acts.filter((a) => a.kind === "done" && a.savedWords !== undefined)
  ).toStrictEqual(
    saved.map((e) => ({
      kind: "done",
      ref: `msg:told-life|${e.id}`,
      savedWords: e.text,
      what: "Saved to memory",
    }))
  );
  expect(results.dir).toContain("unknown area nowhere");
  // Another agent cannot use them without his words handed to its assignment.
  const other = register(t.agentService, {
    brief: "Test brief",
    folder: t.dir,
    runtime: "pi",
  });
  if ((ownAssignmentOf(t.agentService.db, other) ?? "") === "") {
    openAssignment(t.agentService, other, { openedBy: "owner" });
  }
  expect(
    await callRegisteredAgentTool(other, "save_owner_words_to_memory", {
      said: "the test boiler is fixed",
    })
  ).toContain("this assignment holds no words of his");
});

// His direction of 27 Nov 2026: a name that fits several people is picked from context, asked only when unsure.
test("the draft page, every agent's rules and the main session's brief hold the recipient rule", () => {
  expect(readAskPage("ask/draft")).toContain(
    TOOL_RECIPIENT_RULE.replaceAll("{{owner}}", readOwnerName())
  );
  expect(readMainBrief()).toContain(RECIPIENT_RULE);
  expect(rulesOf({ brief: "", id: "agent_test", role: null }, true)).toContain(
    RECIPIENT_RULE
  );
});

describe("main brief", () => {
  test("cleanup-not-a-project: bulk work does not force a directory write or imply that recording starts execution", () => {
    const brief = readMainBrief();
    expect(brief).not.toContain("its own agent takes it");
    expect(brief).not.toContain("a change to many of");
    expect(brief).toContain("Recording a matter or project starts no work");
    expect(brief).toContain("A handoff receipt proves assignment only");
  });
});

test("a completed main-session turn writes its ephemeral prompt suggestion for the reply entry and a new ask clears it", async () => {
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  let deliverSuggestion: ((text: string) => void) | undefined;
  t.agentService.runtimes = Object.fromEntries(
    Object.entries(t.agentService.runtimes).map(([k, rt]) => [
      k,
      {
        ...rt,
        talk: (a, ref, msg, onUpdate, signal, isNew, onPromptSuggestion) => {
          deliverSuggestion = onPromptSuggestion;
          return rt.talk(a, ref, msg, onUpdate, signal, isNew);
        },
      },
    ])
  );
  const { answer } = await asked("Check my flights.", (r) => {
    t.fake.hear(r, { kind: "words", text: "Found two flights." });
  });
  expect(answer.kind).toBe("reply");
  const entryId = answer.kind === "reply" ? answer.entry : -1;
  deliverSuggestion?.("Book the morning flight");
  expect(readPromptSuggestion()).toEqual({
    entry: entryId,
    text: "Book the morning flight",
  });
  // Starting a new ask immediately clears the previous turn's ephemeral suggestion.
  await asked("Actually check hotels.", (r) => {
    expect(readPromptSuggestion()).toBeNull();
    t.fake.hear(r, { kind: "words", text: "Checking hotels." });
  });
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
});
