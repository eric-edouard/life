import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { PUSH_ID } from "@life/push-relay/push";
import {
  agentInRole,
  agentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as lifeLog from "../../core/log";
import { setSettings } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { ask, asksFor } from "../../host/owner-requests/asks";
import { LEDGER } from "../../memory/store/memory-paths";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as push from "../../sources/voice-server/voice-server-push";
import { defaultWorkerOf, readWorkerBrief } from "../assignments/role-agents";
import {
  closeOpenAssignment,
  readSpokenAndForwardedOwnerAsksCursor,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import {
  asgOf,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import {
  askMainSession,
  COULD_NOT_START,
  CUT_BY_RESTART,
} from "./main-session";
import {
  NOT_SURE,
  receiveSpokenAndForwardedOwnerAsks,
  TOO_OLD,
} from "./spoken-and-told-ask-intake";

// His spoken asks ("hey Life") from the ledger: each one ask of the main session, which always ends with something he
// sees (his decisions of 27 Nov 2026: "The main session", "Yes, always reply"); his words the main session told one
// agent, to that agent. Made-up words.

afterEach(() => setSettings({ desk: null }));

let n = 0;
/** His spoken ask, recorded now as the hearing records it. */
const spoken = (
  words = "add test milk to my list",
  confidence = "high",
  at = new Date().toISOString()
) => {
  n += 1;
  return ask(
    {
      at,
      quote: `hey Life, ${words} ${n}`,
      ref: `job${n}:0@x`,
    },
    {
      agent: AGENT_SERVICE_ID,
      confidence,
      conversation: `conv_${n}`,
      turns: [0],
    },
    "watch",
    "heard its wake"
  ).id;
};

/** An agent service whose spoken-ask cursor starts past the ledger as it is (other tests' asks), the main session on the fake runtime. */
function agentServiceOf() {
  const s = setup();
  s.agentService.runtimes = { pi: s.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const lines = existsSync(LEDGER)
    ? readFileSync(LEDGER, "utf8").split("\n").length - 1
    : 0;
  saveSpokenAndForwardedOwnerAsksCursor(s.agentService.db, {
    line: lines,
    waiting: [],
  });
  const receive = () => receiveSpokenAndForwardedOwnerAsks(s.agentService);
  /** Waits until the main session was given `count` messages; the last one's session. */
  const toldMain = async (count: number) => {
    for (let i = 0; i < 40 && s.fake.said.length < count; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: a poll
      await flush();
    }
    return s.fake.said.at(-1)?.ref ?? "";
  };
  const entryOf = (id: string) =>
    s.agentService.db
      .query<
        {
          answer: string | null;
          answered_at: string | null;
          error: string | null;
          reactions: string;
          words: string;
        },
        [string]
      >(
        "select words, answer, error, answered_at, reactions from thread_entry where ask_key = ?"
      )
      .get(id);
  return { entryOf, receive, s, toldMain };
}

/** Lets the ask's end settle (its answer written after the run ends). */
const settle = async () => {
  for (let i = 0; i < 10; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a settle
    await flush();
  }
};

test("a spoken ask is the agent service's, never pulled as a change", () => {
  const id = spoken();
  expect(
    asksFor(AGENT_SERVICE_ID, undefined, 10_000).asks.map((a) => a.id)
  ).not.toContain(id);
});

test("a spoken ask is one ask of the main session: his words in his thread with no mark on them, one push, then its answer; asked once", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const id = spoken();
    await d.receive();
    const ref = await d.toldMain(1);
    expect(d.s.fake.said.at(-1)?.message).toContain(
      `His words, spoken to Life ("hey Life", turn 0 of conversation \`conv_${n}\`): "hey Life, add test milk to my list ${n}"`
    );
    expect(d.entryOf(id)).toMatchObject({
      answered_at: null,
      words: `hey Life, add test milk to my list ${n}`,
    });
    expect(d.entryOf(id)?.reactions).toBe("[]");
    // Never his words through Apple: the kind alone, until its answer replaces it.
    const pushId = expect.stringMatching(PUSH_ID);
    expect(pushes.mock.calls).toEqual([[{ kind: "thread.heard", pushId }]]);
    // A tick while it runs (and a lost cursor) asks nothing again.
    saveSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db, {
      ...readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db),
      waiting: [id],
    });
    await d.receive();
    d.s.fake.hear(ref, { kind: "words", text: "Added test milk." });
    d.s.fake.exit(ref, true);
    await settle();
    expect(d.entryOf(id)).toMatchObject({ answer: "Added test milk." });
    await d.receive();
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).toEqual([]);
    expect(d.s.fake.said).toHaveLength(1);
    // Its answer replaces the heard push: the same id, still no words.
    expect(pushes.mock.calls).toEqual([
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.answered", pushId }],
    ]);
    const ids = pushes.mock.calls.map(([p]) =>
      "pushId" in p ? p.pushId : null
    );
    expect(ids[1]).toBe(ids[0]);
    // No agent was woken for it.
    expect(defaultWorkerOf(d.s.agentService.db)).toBeUndefined();
  } finally {
    pushes.mockRestore();
  }
});

// The guard (his "Yes, always reply" of 27 Nov 2026): every spoken ask ends with a line he sees, whatever its turn did.
test("every spoken ask ends with an answer or an error in his thread: a reply, no answer, a failed run, a session that won't talk, a restart", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const ends: ((ref: string) => void)[] = [
      (ref) => {
        d.s.fake.hear(ref, { kind: "words", text: "Done." });
        d.s.fake.exit(ref, true);
      },
      (ref) => d.s.fake.exit(ref, true),
      (ref) => d.s.fake.exit(ref, false, { why: "out of quota" }),
    ];
    const ids: string[] = [];
    for (const end of ends) {
      ids.push(spoken());
      // biome-ignore lint/performance/noAwaitInLoops: one ask at a time, as the main session takes them
      await d.receive();
      end(await d.toldMain(ids.length));
      await settle();
    }
    d.s.fake.isFailing = true;
    ids.push(spoken());
    await d.receive();
    await settle();
    // A turn cut by a restart: begun, held by no process. It ends with a line and its outcome push, never asked again.
    const cut = spoken("cut");
    ids.push(cut);
    seeding(d.s.agentService.db).run(
      "insert into thread_entry (ask_key, asked_at, words, turn_id) values (?, ?, ?, 1)",
      [cut, new Date().toISOString(), `hey Life, cut ${n}`]
    );
    pushes.mockClear();
    await d.receive();
    await settle();
    expect(d.entryOf(cut)?.error).toBe(CUT_BY_RESTART);
    expect(pushes.mock.calls).toEqual([
      [
        {
          kind: "thread.failed",
          pushId: expect.stringMatching(PUSH_ID),
        },
      ],
    ]);
    for (const id of ids) {
      const e = d.entryOf(id);
      expect(e?.answered_at).toBeString();
      expect(e?.answer ?? e?.error).toBeString();
    }
    await d.receive();
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).toEqual([]);
  } finally {
    pushes.mockRestore();
  }
});

test("words heard with low confidence run no turn: they end with a line asking him to say it again", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const id = spoken("forget test Sam", "low");
    await d.receive();
    await settle();
    expect(d.s.fake.said).toEqual([]);
    expect(d.entryOf(id)).toMatchObject({
      answered_at: expect.any(String),
      error: NOT_SURE,
    });
    expect(pushes).toHaveBeenCalledTimes(1);
  } finally {
    pushes.mockRestore();
  }
});

test("spoken asks received while the first runs are each steered into it once, never a turn of their own; none is taken for cut", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const ids = Array.from({ length: 22 }, () => spoken());
    await d.receive();
    const ref = await d.toldMain(1);
    await d.receive();
    await d.receive();
    expect(d.s.fake.said).toHaveLength(1);
    d.s.fake.hear(ref, { kind: "words", text: "Done." });
    d.s.fake.exit(ref, true);
    await settle();
    expect(d.s.fake.said).toHaveLength(1);
    expect(d.s.fake.steered).toHaveLength(ids.length - 1);
    await d.receive();
    expect(ids.map((id) => d.entryOf(id)?.error ?? null)).not.toContain(
      CUT_BY_RESTART
    );
  } finally {
    pushes.mockRestore();
  }
});

test("a spoken ask from over an hour ago never starts a turn: it ends with a line", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const old = spoken(
      "add the test invoices",
      "high",
      new Date(clock().getTime() - 2 * HOUR).toISOString()
    );
    await d.receive();
    await settle();
    expect(d.s.fake.said).toEqual([]);
    expect(d.entryOf(old)).toMatchObject({
      answered_at: expect.any(String),
      error: TOO_OLD,
    });
  } finally {
    pushes.mockRestore();
  }
});

// life#1103: his words told to an agent that then ended waited for good; they go to a worker, registered with no role
// on the worker brief while none is active.
test("his words told to one agent go there; its agent ended, to a worker the agent service registers, with no role", async () => {
  const d = agentServiceOf();
  d.s.agentService.runtimes.claude = d.s.fake.runtime;
  setSettings({ desk: { defaultRuntime: "claude", runtimes: {} } });
  const events = () =>
    d.s.agentService.db
      .query<{ assignment_id: string; event_id: string; payload: string }, []>(
        `select assignment_id, event_id, payload from event where name = '${ASK_TOLD}' order by rowid`
      )
      .all()
      .map((e) => [e.assignment_id, e.event_id, JSON.parse(e.payload).by]);
  const to = asgOf(d.s.agentService, await d.s.waiting());
  const told = (quote: string) =>
    ask(
      { at: new Date().toISOString(), quote, ref: `tell-life:${quote}` },
      { agent: AGENT_SERVICE_ID, to },
      "connector",
      "his words through Tell Life to one agent"
    ).id;
  const kept = told("book the test dentist");
  await d.receive();
  expect(events()).toEqual([[to, kept, { to, why: "told" }]]);
  // Its agent ends: the unhanded ask is given back, and both it and a later one go to the new worker.
  closeOpenAssignment(d.s.agentService.db, to, { outcome: "done" });
  const late = told("move the test appointment");
  await d.receive();
  const worker = defaultWorkerOf(d.s.agentService.db);
  expect(worker?.role).toBeNull();
  expect(agentOf(d.s.agentService.db, worker?.id ?? "")?.brief).toBe(
    readWorkerBrief()
  );
  const on = asgOf(d.s.agentService, worker?.id ?? "");
  expect(events()).toEqual([
    [on, kept, { to, why: "told" }],
    [on, late, { to, why: "told" }],
  ]);
  expect(
    readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
  ).toEqual([]);
  // No thread entry: the main session wrote his.
  expect(d.entryOf(kept)).toBeNull();
});

test("his phone's own settings are typed: never set on spoken words", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    spoken("switch to dark view");
    await d.receive();
    const ref = await d.toldMain(1);
    const main = agentInRole(d.s.agentService.db, "main")?.id ?? "";
    expect(
      await callAgentToolOf(d.s, main, "change_setting", {
        changes: [{ key: "phone.appearance", value: "dark" }],
        said: "switch to dark view",
      })
    ).toContain("Not done");
    d.s.fake.exit(ref, true);
    await settle();
  } finally {
    pushes.mockRestore();
  }
});

test("a paired app is never revoked on spoken words", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    spoken("revoke test chat app");
    await d.receive();
    const ref = await d.toldMain(1);
    const main = agentInRole(d.s.agentService.db, "main")?.id ?? "";
    expect(
      await callAgentToolOf(d.s, main, "revoke_paired_app", {
        client: "chat-app",
        said: "revoke test chat app",
      })
    ).toContain("only on typed words or a tap");
    d.s.fake.exit(ref, true);
    await settle();
  } finally {
    pushes.mockRestore();
  }
});

test("plain-failure-line: an ask Life fails on for a reason of its own ends with a plain line; the reason goes to the log", async () => {
  const d = agentServiceOf();
  d.s.agentService.runtimes = {};
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const logged = spyOn(lifeLog, "log");
  try {
    const id = spoken();
    await d.receive();
    await settle();
    expect(d.entryOf(id)).toMatchObject({
      answered_at: expect.any(String),
      error: COULD_NOT_START,
    });
    expect(pushes.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: "thread.failed",
    });
    // A typed ask the same: his line, the entry left open for a retry under its key.
    const typed = await askMainSession(
      d.s.agentService,
      { key: "typed-plain-1", words: "add test eggs" },
      () => undefined
    );
    expect(typed).toMatchObject({ kind: "error", what: COULD_NOT_START });
    expect(
      d.s.agentService.db
        .query<{ error: string | null }, [string]>(
          "select error from thread_entry where ask_key = ?"
        )
        .get("typed-plain-1")?.error
    ).toBe(COULD_NOT_START);
    const reasons = logged.mock.calls.flatMap(([kind, fields]) =>
      kind === "desk.turn" && fields?.what === "main.failed"
        ? [String(fields.why)]
        : []
    );
    expect(reasons).toHaveLength(2);
    expect(reasons.every((why) => why.includes("no runtime"))).toBe(true);
  } finally {
    pushes.mockRestore();
    logged.mockRestore();
  }
});

test("plain-failure-line: a launch that throws ends with the plain line; the raw reason goes only to the log", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const talk = spyOn(d.s.fake.runtime, "talk").mockRejectedValue(
    new Error("spawn pi ENOENT /made/up/path")
  );
  const logged = spyOn(lifeLog, "log");
  try {
    const id = spoken();
    await d.receive();
    await settle();
    expect(d.entryOf(id)).toMatchObject({
      answered_at: expect.any(String),
      error: COULD_NOT_START,
    });
    expect(
      logged.mock.calls.some(
        ([kind, fields]) =>
          kind === "desk.turn" &&
          fields?.what === "main.failed" &&
          String(fields.why).includes("ENOENT")
      )
    ).toBe(true);
  } finally {
    talk.mockRestore();
    pushes.mockRestore();
    logged.mockRestore();
  }
});

test("deleted-while-running: a spoken ask he deletes while its turn runs leaves waiting, gets one outcome push and never a second turn", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const id = spoken();
    await d.receive();
    const ref = await d.toldMain(1);
    // His deletion, as the agent service blanks it (`blankDeletedThreadEntries`).
    seeding(d.s.agentService.db).run(
      "update thread_entry set words = '', answer = '', deleted_at = ? where ask_key = ?",
      [new Date().toISOString(), id]
    );
    await d.receive();
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).toEqual([]);
    d.s.fake.hear(ref, { kind: "words", text: "Added test milk." });
    d.s.fake.exit(ref, true);
    await settle();
    await d.receive();
    expect(d.s.fake.said).toHaveLength(1);
    expect(
      pushes.mock.calls.map(([p]) => p.kind).filter((k) => k !== "thread.heard")
    ).toHaveLength(1);
  } finally {
    pushes.mockRestore();
  }
});
