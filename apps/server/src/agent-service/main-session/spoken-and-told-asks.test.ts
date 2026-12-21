import { afterEach, expect, spyOn, test } from "bun:test";

import {
  agentInRole,
  agentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import * as lifeLog from "../../core/log";
import { setSettings } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { ask, asksFor } from "../../host/owner-requests/asks";
import { localTime } from "../../memory/time/zone-store";
import * as push from "../../sources/voice-server/voice-server-push";
import { CUT_BY_RESTART } from "../../wire/main-session-wire";
import { defaultWorkerOf, readWorkerBrief } from "../assignments/role-agents";
import { PrePromptCancelled } from "../runtimes/contract";
import {
  closeOpenAssignment,
  openAgentServiceStore,
  readSpokenAndForwardedOwnerAsksCursor,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import {
  nextSpokenSeq,
  settleSpokenAsks as settle,
  spokenAgentServiceOf as agentServiceOf,
} from "../test-support/spoken-asks-harness";
import {
  asgOf,
  callAgentToolOf,
  seeding,
} from "../test-support/test-agent-service";
import { askLife } from "./main-session";
import { COULD_NOT_START } from "./main-turn-end";
import { MARKED_WAKE_ENDS, NOT_SURE } from "./spoken-and-told-ask-intake";
import { answerEntry, endEntryWith, openEntry } from "./thread-entries";
import { startThreadPushRetries, threadPushIdOf } from "./thread-pushes";

afterEach(() => setSettings({ agentService: null }));

let n = 0;
/** His spoken ask, recorded now as the hearing records it. */
const spoken = (
  words = "add test milk to my list",
  confidence = "high",
  at = new Date().toISOString()
) => {
  n = nextSpokenSeq();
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

test("a restart immediately after commit delivers both outcomes exactly once", async () => {
  const { s } = agentServiceOf();
  const { db } = s.agentService;
  const answer = openEntry(db, { key: spoken(), words: "One" });
  const failure = openEntry(db, { key: spoken(), words: "Two" });
  expect(() =>
    db.transaction(() => {
      answerEntry(db, answer, { text: "Rollback", refs: [] });
      throw new Error("rollback");
    })()
  ).toThrow("rollback");
  expect(readUnsentThreadPushes(db)).toEqual([]);
  answerEntry(db, answer, { text: "Done", refs: [] });
  endEntryWith(db, failure, "Interrupted", true);
  const reopened = openAgentServiceStore(s.path);
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    startThreadPushRetries(reopened);
    await settle();
    expect(pushes.mock.calls).toEqual([
      [{ kind: "thread.answered", pushId: threadPushIdOf(answer) }],
      [{ kind: "thread.failed", pushId: threadPushIdOf(failure) }],
    ]);
    expect(readUnsentThreadPushes(reopened)).toEqual([]);
  } finally {
    pushes.mockRestore();
    reopened.close();
  }
});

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
      `His words, spoken to Life via always-on pendant ("hey Life", said ${localTime(clock().toISOString())}, turn 0 of conversation \`conv_${n}\`): "hey Life, add test milk to my list ${n}"`
    );
    expect(d.entryOf(id)).toMatchObject({
      answered_at: null,
      words: `hey Life, add test milk to my list ${n}`,
    });
    expect(d.entryOf(id)?.reactions).toBe("[]");
    // Never his words through Apple: the kind alone, until its answer replaces it.
    const pushId = threadPushIdOf(d.entryOf(id)?.id ?? -1);
    expect(pushes.mock.calls).toEqual([[{ kind: "thread.heard", pushId }]]);
    // A tick while it runs (and a lost cursor) asks nothing again.
    saveSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db, {
      ...readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db),
      waiting: [id],
    });
    await d.receive();
    d.s.fake.hear(ref, { kind: "thinking" });
    expect(
      d.s.agentService.db
        .query("select value from cursor where name = ?")
        .get(`thread_progress:${d.entryOf(id)?.id}`)
    ).toBeNull();
    // Grounded tool progress is recorded while running and cleared on settlement.
    d.s.fake.hear(ref, {
      args: {},
      id: "u1",
      kind: "working",
      state: "in_progress",
      title: "read_day",
    });
    const entryId = d.entryOf(id)?.id;
    expect(entryId).toBeNumber();
    const progressRow = d.s.agentService.db
      .query<{ value: string }, [string]>(
        "select value from cursor where name = ?"
      )
      .get(`thread_progress:${entryId}`);
    expect(JSON.parse(progressRow?.value ?? "{}")).toMatchObject({
      verb: "Checking",
      what: "your schedule",
    });
    d.s.fake.hear(ref, { kind: "words", text: "Added test milk." });
    d.s.fake.exit(ref, true);
    await settle();
    expect(d.entryOf(id)).toMatchObject({ answer: "Added test milk." });
    expect(
      d.s.agentService.db
        .query("select value from cursor where name = ?")
        .get(`thread_progress:${entryId}`)
    ).toBeNull();
    await d.receive();
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).toEqual([]);
    expect(d.s.fake.said).toHaveLength(1);
    // Receipt and outcome share one opaque push ID so APNs replaces "Heard" with the answer on iPhone and Watch.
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
          pushId: threadPushIdOf(d.entryOf(cut)?.id ?? -1),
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
    expect(d.entryOf(id)?.answered_at).toBeString();
    expect(d.entryOf(id)).toMatchObject({
      error: NOT_SURE,
    });
    expect(pushes).toHaveBeenCalledTimes(1);
  } finally {
    pushes.mockRestore();
  }
});

test("a marked wake the hearing ended (not his voice, no request, words not written down) runs no turn: its entry holds no words and ends with its line, pushed once", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const heyLife = spyOn(push, "notifyHeyLife").mockResolvedValue(true);
  try {
    const ids = (
      ["notYou", "voiceUnknown", "noRequest", "wordsFailed"] as const
    ).map((why) => {
      n += 1;
      return [
        why,
        ask(
          { at: new Date().toISOString(), quote: "", ref: `wake:job-mw${n}` },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "none",
            markedWakeEnd: why,
            wakeStart: new Date().toISOString(),
          },
          "watch",
          `marked wake ended: ${why}`
        ).id,
      ] as const;
    });
    await d.receive();
    await settle();
    await d.receive();
    await settle();
    expect(d.s.fake.said).toEqual([]);
    for (const [why, id] of ids) {
      expect(d.entryOf(id)).toMatchObject({
        error: MARKED_WAKE_ENDS[why],
        words: "",
      });
      expect(d.entryOf(id)?.answered_at).toBeString();
    }
    expect(pushes.mock.calls.map(([p]) => p.kind)).toEqual([
      "thread.failed",
      "thread.failed",
      "thread.failed",
      "thread.failed",
    ]);
    // Each one's Live Activity ends with the same line (hey-life-final-pushed).
    expect(
      heyLife.mock.calls.map(([state]) =>
        "entryEnded" in state.phase ? state.phase.entryEnded.line : null
      )
    ).toEqual(ids.map(([why]) => MARKED_WAKE_ENDS[why]));
  } finally {
    pushes.mockRestore();
    heyLife.mockRestore();
  }
});

test("a marked wake's end that a real ask of its turns overtook before intake shows nothing; one already shown stays beside the answer", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    n += 1;
    const turn = `job-late${n}:0@2026-10-19T10:00:10.000Z`;
    const end = (job: string, refs: string[]) =>
      ask(
        { at: new Date().toISOString(), quote: "", ref: `wake:${job}` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "noRequest",
          turnRefs: refs,
        },
        "watch",
        "marked wake ended: noRequest"
      ).id;
    // Re-credited before intake: the real ask came first.
    const overtaken = end(`job-late${n}`, [turn]);
    ask(
      { at: new Date().toISOString(), quote: "", ref: turn },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "low",
        conversation: `conv_${n}`,
        turns: [0],
      },
      "watch",
      "speaker not identified"
    );
    // Shown, then re-credited: its later real ask still runs and the end stays.
    const shownTurn = `job-shown${n}:0@2026-10-19T10:00:10.000Z`;
    const shown = end(`job-shown${n}`, [shownTurn]);
    await d.receive();
    await settle();
    expect(d.entryOf(overtaken)).toBeNull();
    expect(d.entryOf(shown)?.error).toBe(MARKED_WAKE_ENDS.noRequest);
    ask(
      { at: new Date().toISOString(), quote: "", ref: shownTurn },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "low",
        conversation: `conv_${n}b`,
        turns: [0],
      },
      "watch",
      "speaker not identified"
    );
    await d.receive();
    await settle();
    await d.receive();
    await settle();
    expect(d.entryOf(overtaken)).toBeNull();
    expect(d.entryOf(shown)?.error).toBe(MARKED_WAKE_ENDS.noRequest);
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).not.toContain(overtaken);
    // The two real (low-confidence) asks end with NOT_SURE, the shown end with its own line: three pushes, none for the overtaken end.
    expect(pushes.mock.calls.map(([p]) => p.kind)).toEqual([
      "thread.failed",
      "thread.failed",
      "thread.failed",
    ]);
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
    expect(
      pushes.mock.calls.filter(([p]) => p.kind === "thread.answered")
    ).toHaveLength(ids.length);
    await d.receive();
    expect(ids.map((id) => d.entryOf(id)?.error ?? null)).not.toContain(
      CUT_BY_RESTART
    );
  } finally {
    pushes.mockRestore();
  }
});

// The owner's decision of 19 Dec 2026: a spoken ask runs however old, told when it was said.
test("a spoken ask from hours ago runs, its prompt naming when it was said", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    const at = new Date(clock().getTime() - 2 * HOUR).toISOString();
    spoken("add the test invoices", "high", at);
    await d.receive();
    await settle();
    expect(JSON.stringify(d.s.fake.said)).toContain(`said ${localTime(at)}`);
  } finally {
    pushes.mockRestore();
  }
});

// life#1103: his words told to an agent that then ended waited for good; they go to a worker, registered with no role
// on the worker brief while none is active.
test("his words told to one agent go there; its agent ended, to a worker the agent service registers, with no role", async () => {
  const d = agentServiceOf();
  d.s.agentService.runtimes.claude = d.s.fake.runtime;
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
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

test("typed phone settings are never set on spoken words", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    spoken("use Mac dictation");
    await d.receive();
    const ref = await d.toldMain(1);
    const main = agentInRole(d.s.agentService.db, "main")?.id ?? "";
    expect(
      await callAgentToolOf(d.s, main, "change_setting", {
        changes: [{ key: "phone.dictation", value: "host" }],
        said: "use Mac dictation",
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
  // Life's own reason: a full agent service registers no main session.
  const { db } = d.s.agentService;
  for (let i = 0; i < 50; i++) {
    seeding(db).run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'Test brief', 'fake', '/tmp', 'active', ?)",
      [
        `agt_${(0xf_00 + i).toString(16).padStart(12, "0")}`,
        clock().toISOString(),
      ]
    );
  }
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const logged = spyOn(lifeLog, "log");
  try {
    const id = spoken();
    await d.receive();
    await settle();
    expect(d.entryOf(id)?.answered_at).toBeString();
    expect(d.entryOf(id)).toMatchObject({
      error: COULD_NOT_START,
    });
    expect(pushes.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: "thread.failed",
    });
    // A typed ask the same: his line, the entry left open for a retry under its key.
    const typed = await askLife(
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
      kind === "agent-service.turn" && fields?.what === "main.failed"
        ? [String(fields.why)]
        : []
    );
    expect(reasons).toHaveLength(2);
    expect(
      reasons.every((why) =>
        why.includes("the agent service keeps 50 agents active at most")
      )
    ).toBe(true);
  } finally {
    pushes.mockRestore();
    logged.mockRestore();
  }
});

test("plain-failure-line: a refusal of Life's own before the prompt is never shown as his Stop", async () => {
  const d = agentServiceOf();
  const talk = spyOn(d.s.fake.runtime, "talk").mockRejectedValue(
    new PrePromptCancelled("made-up instance is not installed")
  );
  const logged = spyOn(lifeLog, "log");
  try {
    const typed = await askLife(
      d.s.agentService,
      { key: "typed-refused-1", words: "add test eggs" },
      () => undefined
    );
    expect(typed).toMatchObject({ kind: "error", what: COULD_NOT_START });
    expect(
      logged.mock.calls.some(
        ([kind, fields]) =>
          kind === "agent-service.turn" &&
          fields?.what === "main.failed" &&
          String(fields.why).includes("not installed")
      )
    ).toBe(true);
  } finally {
    talk.mockRestore();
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
    expect(d.entryOf(id)?.answered_at).toBeString();
    expect(d.entryOf(id)).toMatchObject({
      error: COULD_NOT_START,
    });
    expect(
      logged.mock.calls.some(
        ([kind, fields]) =>
          kind === "agent-service.turn" &&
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

test("deleted-while-running: a spoken ask he deletes while its turn runs leaves waiting, gets no outcome push and never a second turn", async () => {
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
    ).toHaveLength(0);
  } finally {
    pushes.mockRestore();
  }
});
