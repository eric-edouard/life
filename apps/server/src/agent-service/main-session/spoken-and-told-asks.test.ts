import {
  afterEach,
  describe,
  expect,
  onTestFinished,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import * as serviceReads from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import {
  agentInRole,
  standingAgents,
} from "../../agent-service-reads/assignment-reads";
import { openTakerOf } from "../../agent-service-reads/forwarded-ask-reads";
import { askTimingOf } from "../../agent-service-reads/thread-activity-reads";
import { liveActivityRowsOf } from "../../agent-service-reads/thread-history-reads";
import { threadPushIdOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import * as reporting from "../../core/developer-reporting";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import * as lifeLog from "../../core/log";
import { setSettings } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { ask, asksFor, readAskForRef } from "../../host/acts/asks";
import * as heyLifeRequestEndModule from "../../host/status/hey-life-request-end";
import { spokenProblemsOf } from "../../host/status/spoken-health";
import { confirmRefusedWake } from "../../host/watcher/spoken-ask/wake/confirmed-wake";
import { hear } from "../../host/watcher/spoken-ask/wake/hear-wake-words";
import { readFetch } from "../../memory/lookups/words";
import { LEDGER } from "../../memory/store/memory-paths";
import { localTime } from "../../memory/time/zone-store";
import * as push from "../../phone-push/voice-server-push";
import {
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import * as profile from "../../voice-server/teach-owner-voice";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { turnRef } from "../../voice-server/voice-turns";
import {
  CUT_BY_RESTART,
  SPOKEN_CANCELLED,
  SPOKEN_NO_REQUEST,
  VOICE_REFUSAL,
  WAKE_ALREADY_ASKED,
} from "../../wire/main-session-wire";
import { tickIfOn } from "../agent-service-cycle";
import { readWorkerBrief } from "../assignments/role-agents";
import { PrePromptCancelled } from "../contracts/contract";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import {
  readSpokenAndForwardedOwnerAsksCursor,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-event-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import {
  asgOf,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import {
  askLife,
  cancelMainSessionWake,
  isAsking,
  stopMainSession,
} from "./main-session";
import { COULD_NOT_START, STOPPED } from "./main-turn-end";
import {
  MARKED_WAKE_ENDS,
  NOT_SURE,
  receiveSpokenAndForwardedOwnerAsks,
} from "./spoken-and-told-ask-intake";
import { readSpokenEvidence } from "./spoken-evidence";
import {
  answerEntry,
  askEntryOf,
  endEntryWith,
  isRequestClosed,
  openEntry,
  tappedEntryHolding,
  wakeEntryOf,
} from "./thread-entries";
import { startThreadPushRetries } from "./thread-pushes";

// His spoken asks ("hey Life") from the ledger: each one ask of the main session, which always ends with something he
// sees (his decisions of 27 Nov 2026: "The main session", "Yes, always reply"); his words the main session told one
// agent, to that agent. Made-up words.

afterEach(() => setSettings({ agentService: null }));

let n = 0;

/** A current check, independent of which voices older recordings contain. */
const ownerProfile = (
  state: Awaited<ReturnType<typeof profile.readOwnerVoiceState>>["state"]
) => {
  const spy = spyOn(profile, "readOwnerVoiceState").mockResolvedValue({
    state,
  });
  return { spy, [Symbol.dispose]: () => spy.mockRestore() };
};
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
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const lines = existsSync(LEDGER)
    ? readFileSync(LEDGER, "utf-8").split("\n").length - 1
    : 0;
  saveSpokenAndForwardedOwnerAsksCursor(s.agentService.db, {
    line: lines,
    waiting: [],
  });
  const receive = () => receiveSpokenAndForwardedOwnerAsks(s.agentService);
  /** Waits until the main session was given `count` messages; the last one's session. */
  const toldMain = async (count: number) => {
    for (let i = 0; i < 40 && s.fake.said.length < count; i += 1) {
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
          id: number;
          reactions: string;
          words: string;
        },
        [string]
      >(
        "select id, words, answer, error, answered_at, reactions from thread_entry where ask_key = ?"
      )
      .get(id);
  return { entryOf, receive, s, toldMain };
}

/** The wake a live activity's state is of, none for a typed ask's. */
const wakeOf = ({ ask: named }: push.LiveActivityUpdate) =>
  "wakeStart" in named ? named.wakeStart : undefined;

/** No push leaves while it stands. */
const quietPushes = () => {
  const spies = [
    spyOn(push, "notifyPhone").mockResolvedValue(true),
    spyOn(push, "notifyLiveActivity").mockResolvedValue(true),
  ];
  return {
    [Symbol.dispose]: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
  };
};

/** Lets the ask's end settle (its answer written after the run ends). */
const settle = async () => {
  for (let i = 0; i < 10; i += 1) {
    await flush();
  }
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
    expect(standingAgents(d.s.agentService.db)).toEqual([]);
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

test("a marked wake the hearing ended (not his voice, no request, words not written down) runs no turn: its entry holds no words and ends with its line, and only lost words notify him", async () => {
  const d = agentServiceOf();
  using _heard = ownerProfile("ready");
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    const ids = (
      ["notYou", "voiceUnknown", "noRequest", "wordsFailed"] as const
    ).map((why, i) => {
      n += 1;
      return [
        why,
        ask(
          { at: new Date().toISOString(), quote: "", ref: `wake:job-mw${n}` },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "none",
            markedWakeEnd: why,
            // One wake each: seconds apart.
            wakeStart: new Date(Date.now() - i * 5000).toISOString(),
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
    // Regression case: false-wake-notifies (25 Dec 2026): table talk and a TV each rang as a failure.
    const lost = d.entryOf(ids[3]?.[1] ?? "")?.id ?? -1;
    expect(pushes.mock.calls.map(([p]) => p)).toEqual([
      { kind: "thread.failed", pushId: threadPushIdOf(lost) },
    ]);
    // Each one's Live Activity ends with the same line (hey-life-final-pushed).
    expect(
      heyLife.mock.calls.map(([state]) =>
        "entryEnded" in state.phase ? state.phase.entryEnded.line : null
      )
    ).toEqual(ids.map(([why]) => MARKED_WAKE_ENDS[why]));
    expect(reports).toHaveBeenCalledTimes(3);
    expect(new Set(reports.mock.calls.map(([, event]) => event))).toEqual(
      new Set([
        "wake_no_request",
        "wake_transcript_failed",
        "wake_voice_unverified",
      ])
    );
  } finally {
    reports.mockRestore();
    pushes.mockRestore();
    heyLife.mockRestore();
  }
});

test("cancelling while a voice profile check is pending suppresses the refusal", async () => {
  const d = agentServiceOf();
  const wakeStart = new Date(clock().getTime() - 5000).toISOString();
  n += 1;
  const id = ask(
    { at: wakeStart, quote: "", ref: `wake:job-cancel${n}` },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "none",
      markedWakeEnd: "voiceUnknown",
      wakeStart,
    },
    "watch",
    "marked wake ended: voiceUnknown"
  ).id;
  using check = ownerProfile("needed");
  check.spy.mockImplementationOnce(async () => {
    await cancelMainSessionWake(
      d.s.agentService,
      wakeStart,
      clock().toISOString()
    );
    return { state: "needed" };
  });
  const logged = spyOn(lifeLog, "log");
  try {
    await d.receive();
    await d.receive();
    expect(
      logged.mock.calls.filter(
        ([name, data]) => name === "spoken.dropped" && data?.askId === id
      )
    ).toHaveLength(1);
  } finally {
    logged.mockRestore();
  }
  expect(check.spy).toHaveBeenCalledTimes(1);
  expect(d.entryOf(id)).toBeNull();
  expect(d.s.fake.said).toEqual([]);
});

test("a silent marked-wake end is final: a later ask on one of its turns never overtakes it or runs a turn", async () => {
  const d = agentServiceOf();
  using check = ownerProfile("ready");
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    n += 1;
    const beforeTurn = `job-late${n}:0@2026-10-19T10:00:10.000Z`;
    const end = (job: string, refs: string[]) =>
      ask(
        { at: new Date().toISOString(), quote: "", ref: `wake:${job}` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: refs,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      ).id;
    // Silent end recorded, then a late real ask arrives for one of its turns before intake.
    const endedBefore = end(`job-late${n}`, [beforeTurn]);
    const lateAskBefore = ask(
      {
        at: new Date().toISOString(),
        quote: "Hey Life, do it",
        ref: beforeTurn,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_${n}`,
        turns: [0],
      },
      "watch",
      "heard its wake"
    ).id;
    // Silent end already shown, then a late real ask arrives for one of its turns afterwards.
    const afterTurn = `job-shown${n}:0@2026-10-19T10:00:10.000Z`;
    const endedAfter = end(`job-shown${n}`, [afterTurn]);
    await d.receive();
    await settle();
    expect(d.entryOf(endedBefore)?.error).toBe(MARKED_WAKE_ENDS.voiceUnknown);
    expect(d.entryOf(lateAskBefore)).toBeNull();
    expect(d.entryOf(endedAfter)?.error).toBe(MARKED_WAKE_ENDS.voiceUnknown);

    const lateAskAfter = ask(
      {
        at: new Date().toISOString(),
        quote: "Hey Life, run it",
        ref: afterTurn,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_${n}b`,
        turns: [0],
      },
      "watch",
      "heard its wake"
    ).id;
    await d.receive();
    await settle();
    await d.receive();
    await settle();
    expect(check.spy).toHaveBeenCalledTimes(1);
    expect(check.spy).toHaveBeenCalledWith(1);
    expect(d.entryOf(lateAskAfter)).toBeNull();
    expect(d.entryOf(endedBefore)?.error).toBe(MARKED_WAKE_ENDS.voiceUnknown);
    expect(d.entryOf(endedAfter)?.error).toBe(MARKED_WAKE_ENDS.voiceUnknown);
    expect(d.s.fake.said).toEqual([]);
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).not.toContain(lateAskBefore);
    expect(
      readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
    ).not.toContain(lateAskAfter);
    // Neither end notifies him, and neither late re-credit ask opens an entry.
    expect(pushes).not.toHaveBeenCalled();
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

// The phone keeps a "Hey Life" ask while his computer is out of reach, and the pendant's recording of it comes on its own.
describe("a Hey Life whose phone copy and recording both arrive 3 hours late runs once", () => {
  const said = () => {
    const wakeStart = new Date(clock().getTime() - 3 * HOUR).toISOString();
    const spokenEnd = new Date(Date.parse(wakeStart) + 4000).toISOString();
    n += 1;
    const recording = () =>
      ask(
        { at: wakeStart, quote: "hey Life, book a table", ref: `job${n}:0@x` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: `conv_late${n}`,
          rootWakeStart: wakeStart,
          turns: [0],
          wakeStart,
        },
        "watch",
        "heard its wake"
      ).id;
    const phoneCopy = {
      key: `late-phone-${n}`,
      speechStart: wakeStart,
      wakeStart,
      words: "hey Life, book a table",
      wroteAt: spokenEnd,
    };
    return { phoneCopy, recording, spokenEnd, wakeStart };
  };

  test("the phone's copy first", async () => {
    using _ = quietPushes();
    const d = agentServiceOf();
    const { phoneCopy, recording } = said();
    void askLife(d.s.agentService, phoneCopy, () => undefined);
    await d.toldMain(1);
    const id = recording();
    await d.receive();
    await settle();
    expect(d.s.fake.said).toHaveLength(1);
    expect(d.entryOf(id)).toBeNull();
  });

  test("the recording first", async () => {
    using _ = quietPushes();
    const d = agentServiceOf();
    const { phoneCopy, recording } = said();
    const id = recording();
    await d.receive();
    await d.toldMain(1);
    expect(
      await askLife(d.s.agentService, phoneCopy, () => undefined)
    ).toMatchObject({
      code: "wake_already_asked",
      entry: d.entryOf(id)?.id,
    });
    expect(d.s.fake.said).toHaveLength(1);
  });

  test("stopped on the phone before either arrived, neither runs", async () => {
    using _ = quietPushes();
    const d = agentServiceOf();
    const { phoneCopy, recording, spokenEnd, wakeStart } = said();
    await cancelMainSessionWake(d.s.agentService, wakeStart, spokenEnd);
    recording();
    await d.receive();
    await askLife(d.s.agentService, phoneCopy, () => undefined);
    await settle();
    expect(d.s.fake.said).toHaveLength(0);
  });

  test("stopped while Life still decides whether it was a request, it never starts", async () => {
    using _ = quietPushes();
    const d = agentServiceOf();
    const { phoneCopy } = said();
    const asked = askLife(d.s.agentService, phoneCopy, () => undefined);
    await stopMainSession(d.s.agentService, phoneCopy.key);
    expect(await asked).toEqual({ kind: "error", what: STOPPED });
    await settle();
    expect(d.s.fake.said).toHaveLength(0);
  });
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
      .map((e): [string, string, unknown] => [
        e.assignment_id,
        e.event_id,
        z.object({ by: z.unknown() }).parse(JSON.parse(e.payload)).by,
      ]);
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
  const worker = standingAgents(d.s.agentService.db).at(0);
  expect(worker?.role).toBeNull();
  expect(agentOf(d.s.agentService.db, worker?.id ?? "")?.brief).toBe(
    readWorkerBrief()
  );
  const on = asgOf(d.s.agentService, worker?.id ?? "");
  expect(events()).toEqual([
    [on, kept, { to, why: "told" }],
    [on, late, { to, why: "told" }],
  ]);
  // Words told to it in a later tick join the same worker, never a second one.
  const later = told("bring the test papers too");
  await d.receive();
  expect(events().at(-1)).toEqual([on, later, { to, why: "told" }]);
  expect(standingAgents(d.s.agentService.db)).toHaveLength(1);
  // Words told to two other ended assignments go to two workers, never one shared one.
  const others = [await d.s.waiting(), await d.s.waiting()].map((agent) => {
    const ended = asgOf(d.s.agentService, agent);
    closeOpenAssignment(d.s.agentService.db, ended, { outcome: "done" });
    return ended;
  });
  const apart = others.map(
    (ended, i) =>
      ask(
        {
          at: new Date().toISOString(),
          quote: `unrelated test work ${i}`,
          ref: `tell-life:unrelated ${i}`,
        },
        { agent: AGENT_SERVICE_ID, to: ended },
        "connector",
        "his words through Tell Life to one agent"
      ).id
  );
  await d.receive();
  const takers = events().flatMap(([place, id]) =>
    apart.includes(id) ? [place] : []
  );
  expect(new Set([on, ...takers]).size).toBe(3);
  // A taker moved to a matter since, either way a move is kept, takes no more of them: they start another worker.
  const { db } = d.s.agentService;
  seeding(db).run("update assignment set matter_id = ? where id = ?", [
    "matter_00000000a001",
    takers[0] ?? "",
  ]);
  seeding(db).run("insert into cursor (name, value) values (?, ?)", [
    `subject:${takers[1]}`,
    "{}",
  ]);
  expect(others.map((ended) => openTakerOf(db, ended))).toEqual([
    undefined,
    undefined,
  ]);
  // In requests-only mode, one opened before the period takes none either.
  expect(openTakerOf(db, to)).toBe(on);
  expect(openTakerOf(db, to, "2999-01-01T00:00:00.000Z")).toBeUndefined();
  expect(
    readSpokenAndForwardedOwnerAsksCursor(d.s.agentService.db).waiting
  ).toEqual([]);
  // No thread entry: the main session wrote his.
  expect(d.entryOf(kept)).toBeNull();
});

test("toldPlaceOf does not route a closed matter assignment's words into another matter's open assignment on the same agent", async () => {
  const d = agentServiceOf();
  d.s.agentService.runtimes.claude = d.s.fake.runtime;
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const agentId = await d.s.waiting();
  const to = asgOf(d.s.agentService, agentId);
  // Assign closed assignment `to` to matter A, then open a new assignment on the same agent for matter B.
  seeding(d.s.agentService.db).run(
    "update assignment set matter_id = ?, closed_at = ? where id = ?",
    ["matter_00000000a001", new Date().toISOString(), to]
  );
  const otherMatterAsg = "asg_other_matter";
  seeding(d.s.agentService.db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, wait_events, wait_is_default) values (?, ?, ?, 'owner', ?, '[]', 0)",
    [otherMatterAsg, agentId, new Date().toISOString(), "matter_00000000b002"]
  );
  const toldId = ask(
    {
      at: new Date().toISOString(),
      quote: "follow up on matter A",
      ref: "tell-life:matter-a",
    },
    { agent: AGENT_SERVICE_ID, to },
    "connector",
    "his words through Tell Life to one agent"
  ).id;
  await d.receive();
  const routed = d.s.agentService.db
    .query<{ assignment_id: string }, [string]>(
      `select assignment_id from event where name = '${ASK_TOLD}' and event_id = ?`
    )
    .all(toldId)
    .map((r) => r.assignment_id);
  expect(routed).toHaveLength(1);
  expect(routed[0]).not.toBe(otherMatterAsg);
});

test("typed phone settings are never set on spoken words", async () => {
  const d = agentServiceOf();
  const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  try {
    spoken("show my screen on my phone");
    await d.receive();
    const ref = await d.toldMain(1);
    const main = agentInRole(d.s.agentService.db, "main")?.id ?? "";
    expect(
      await callAgentToolOf(d.s, main, "change_setting", {
        changes: [{ key: "host.screenOnPhone", value: true }],
        said: "show my screen on my phone",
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
  for (let i = 0; i < 200; i++) {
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
        why.includes("the agent service keeps 200 agents active at most")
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

const pressAsk = (ref: string, after: Record<string, unknown>, now: number) =>
  ask(
    { at: new Date(now).toISOString(), quote: "", ref },
    { agent: AGENT_SERVICE_ID, trigger: "press", ...after },
    "watch",
    ref,
    now
  ).id;

describe("press-only failure asks reach spoken intake without conversation or to", (): void => {
  test("delayed-empty-press: silence, ambiguous timing and unavailable speech all reach the session", async (): Promise<void> => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const now = clock().getTime();
    try {
      const delay = 180_000;
      const pressedAt = now - delay;
      const silentId = pressAsk(
        "press:p-silent",
        { confidence: "none", noFreshSpeech: true },
        pressedAt
      );
      const ambigId = pressAsk(
        "press:p-ambig",
        { ambiguousTiming: true, confidence: "low", noFreshSpeech: true },
        now
      );
      const unavailId = pressAsk(
        "press:p-unavail",
        { confidence: "low", transcriptUnavailable: true },
        now
      );
      await d.receive();
      const ref = await d.toldMain(1);
      await settle();
      expect(d.s.fake.said[0]?.message).toContain(
        new Date(pressedAt).toISOString()
      );
      expect(d.s.fake.steered).toHaveLength(2);
      d.s.fake.hear(ref, { kind: "words", text: "Your meeting is at noon." });
      d.s.fake.exit(ref, true);
      await settle();
      await d.receive();
      for (const id of [silentId, ambigId, unavailId]) {
        expect(d.entryOf(id)).toMatchObject({ words: "", error: null });
        expect(d.entryOf(id)?.answered_at).toBeString();
      }
      expect(d.s.fake.said).toHaveLength(1);
    } finally {
      pushes.mockRestore();
    }
  });
});

const FIVE_SECONDS_MS = 5000;
const ONE_SECOND_MS = 1000;
const FIVE_MINUTES = 5;
const TEN_MINUTES = 10;
const EXPECTED_THREE_PUSHES = 3;

const pushIdFromCall = (
  call: { kind: string; pushId?: string } | undefined
): string | undefined => call?.pushId;

describe("spoken-ask answered replacement and retry", (): void => {
  test("answered spoken ask reuses heard pushId and retries failed push with backoff", async (): Promise<void> => {
    const d = agentServiceOf();
    const start: Date = clock();
    let isOutcomeAccepted = false;
    const pushes = spyOn(push, "notifyPhone").mockImplementation(
      (p): Promise<boolean> =>
        Promise.resolve(p.kind === "thread.heard" ? true : isOutcomeAccepted)
    );
    try {
      spoken("check my train");
      await d.receive();
      const answeredRef: string = await d.toldMain(1);
      d.s.fake.hear(answeredRef, { kind: "words", text: "Leaves at 18:42." });
      d.s.fake.exit(answeredRef, true);
      await settle();

      const answeredCalls = pushes.mock.calls.map(([p]) => p);
      expect(answeredCalls.map((p): string => p.kind)).toStrictEqual([
        "thread.heard",
        "thread.answered",
      ]);
      expect(pushIdFromCall(answeredCalls[1])).toBe(
        pushIdFromCall(answeredCalls[0])
      );

      // Immediate next tick (5 s later) respects backoff: does not hammer the relay.
      setSystemTime(new Date(start.getTime() + FIVE_SECONDS_MS));
      await d.receive();
      await settle();
      expect(pushes).toHaveBeenCalledTimes(2);

      // After 1 minute, retry fires and delivers once accepted, then stops.
      isOutcomeAccepted = true;
      setSystemTime(new Date(clock().getTime() + MIN + ONE_SECOND_MS));
      await d.receive();
      await settle();
      expect(pushes).toHaveBeenCalledTimes(EXPECTED_THREE_PUSHES);
      expect(pushes.mock.calls[2]?.[0]).toStrictEqual(answeredCalls[1]);

      setSystemTime(new Date(clock().getTime() + FIVE_MINUTES * MIN));
      await d.receive();
      await settle();
      expect(pushes).toHaveBeenCalledTimes(EXPECTED_THREE_PUSHES);
    } finally {
      pushes.mockRestore();
      setSystemTime();
    }
  });
});

describe("spoken-ask failed replacement and retry", (): void => {
  test("failed spoken ask reuses heard pushId, retries while fresh, and drops after a day", async (): Promise<void> => {
    const d = agentServiceOf();
    let isOutcomeAccepted = false;
    const pushes = spyOn(push, "notifyPhone").mockImplementation(
      (p): Promise<boolean> =>
        Promise.resolve(p.kind === "thread.heard" ? true : isOutcomeAccepted)
    );
    try {
      const failedAt: Date = new Date(clock().getTime() + TEN_MINUTES * MIN);
      setSystemTime(failedAt);
      const failedId: string = spoken("do something that fails");
      await d.receive();
      const failedRef: string = await d.toldMain(1);
      d.s.fake.exit(failedRef, false);
      await settle();
      expect(d.entryOf(failedId)?.error).toBeTruthy();

      const failedCalls = pushes.mock.calls.map(([p]) => p);
      expect(failedCalls.map((p): string => p.kind)).toStrictEqual([
        "thread.heard",
        "thread.failed",
      ]);
      expect(pushIdFromCall(failedCalls[1])).toBe(
        pushIdFromCall(failedCalls[0])
      );

      // Retries after 1 min, fails again, then expires after 24h without pushing stale errors.
      setSystemTime(new Date(clock().getTime() + MIN + ONE_SECOND_MS));
      await d.receive();
      await settle();
      expect(pushes).toHaveBeenCalledTimes(EXPECTED_THREE_PUSHES);

      isOutcomeAccepted = true;
      setSystemTime(new Date(failedAt.getTime() + DAY + MIN));
      await d.receive();
      await settle();
      expect(pushes).toHaveBeenCalledTimes(EXPECTED_THREE_PUSHES);
    } finally {
      pushes.mockRestore();
      setSystemTime();
    }
  });
});

/** A relay that takes receipts, refuses outcomes until `accept`, and holds the outcome sent after `holdNext` until `release`. */
const slowRelay = (): {
  accept: () => void;
  holdNext: () => void;
  outcomes: () => string[];
  release: () => void;
  restore: () => void;
} => {
  const held = Promise.withResolvers<boolean>();
  let isHolding = false;
  let isAccepting = false;
  const pushes = spyOn(push, "notifyPhone").mockImplementation(
    (p): Promise<boolean> => {
      if (isHolding && p.kind === "thread.answered") {
        isHolding = false;
        return held.promise;
      }
      return Promise.resolve(p.kind === "thread.heard" || isAccepting);
    }
  );
  return {
    accept: (): void => {
      isAccepting = true;
    },
    holdNext: (): void => {
      isHolding = true;
    },
    outcomes: (): string[] =>
      pushes.mock.calls.flatMap(([p]): string[] =>
        p.kind === "thread.answered" ? [p.pushId] : []
      ),
    release: (): void => held.resolve(true),
    restore: (): void => pushes.mockRestore(),
  };
};

/** He says `request`; the main session answers them as its `askNumber`th ask. */
const askAndAnswer = async (
  d: ReturnType<typeof agentServiceOf>,
  askNumber: number,
  request: string
): Promise<void> => {
  spoken(request);
  await d.receive();
  const ref: string = await d.toldMain(askNumber);
  d.s.fake.hear(ref, { kind: "words", text: `Answer ${askNumber}.` });
  d.s.fake.exit(ref, true);
  await settle();
};

const passRetryDelay = (): void => {
  setSystemTime(new Date(clock().getTime() + MIN + ONE_SECOND_MS));
};

describe("spoken-ask retry beside new asks", (): void => {
  test("a spoken answer's retry held by a slow relay delays no new ask, runs once, and keeps an outcome that fails meanwhile", async (): Promise<void> => {
    const d = agentServiceOf();
    const relay = slowRelay();
    try {
      await askAndAnswer(d, 1, "check my train");
      const first = relay.outcomes()[0] ?? "";

      // The first answer's retry hangs; a new ask is still taken, and its own answer's push fails meanwhile.
      passRetryDelay();
      relay.holdNext();
      await askAndAnswer(d, 2, "check my bus");
      const second = relay.outcomes().at(-1) ?? "";
      expect(second).not.toBe(first);
      expect(relay.outcomes()).toStrictEqual([first, first, second]);

      // Still held: another tick starts no second run.
      passRetryDelay();
      await d.receive();
      expect(relay.outcomes()).toHaveLength(EXPECTED_THREE_PUSHES);

      // The first lands; the second is still on the list and goes next.
      relay.accept();
      relay.release();
      await settle();
      await d.receive();
      await settle();
      expect(relay.outcomes()).toStrictEqual([first, first, second, second]);
    } finally {
      relay.release();
      relay.restore();
      setSystemTime();
    }
  });
});

describe("Hey Life from the voice feed to the phone relay", () => {
  function chain(greeting = "Hey") {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    const store = voiceStore();
    const at = new Date(Date.now() - 2 * HOUR).toISOString();
    n += 1;
    const job = `wake-${n}`;
    let words = `${greeting} Life, water plant ${n}`;
    let available = true;
    let isTaught = true;
    let isAnsweredWhileBusy = false;
    const isOwnStore = spyOn(
      serviceReads,
      "readAgentServiceStore"
    ).mockImplementation((read) => ({
      state: "ok",
      value: read(d.s.agentService.db),
    }));
    const server = voiceServer({
      [`/transcription-jobs/${job}/transcript`]: () =>
        available ? { turns: [{ speakerId: null, text: words }] } : null,
      "/owner-voice": () => ({ state: isAnsweredWhileBusy ? "busy" : "ready" }),
      "/owner-voice/confirm": () => {
        if (isAnsweredWhileBusy) {
          return { reason: "answered", state: "refused" };
        }
        return isTaught
          ? { reason: null, state: "added" }
          : { reason: "overlap", state: "refused" };
      },
    });
    const feed = (
      who: "owner" | "other" | null = "owner",
      elapsed = 0,
      basis: "owner" | "recognized" | null = null
    ) => {
      const turn = turnFixture(0, at, who, who, "c1", who === "owner", basis);
      apply(store, pageFixture({ turns: [{ ...turn, jobId: job }] }), at);
      return hear(store, "c1", "", Date.parse(at) + elapsed);
    };
    const ledger = () => readAskForRef(turnRef(job, 0, at));
    const entry = () => d.entryOf(ledger()?.id ?? "");
    const run = () => tickIfOn(d.s.agentService, false);
    const finish = async (text = "Watered.") => {
      const ref = await d.toldMain(1);
      expect(d.s.fake.said).toHaveLength(1);
      d.s.fake.hear(ref, { kind: "words", text });
      d.s.fake.exit(ref, true);
      await settle();
    };
    return {
      ...d,
      heyLife,
      pushes,
      openRecording(
        who: "owner" | "other" = "owner",
        basis: "owner" | null = null
      ) {
        const recording = voiceStore();
        apply(
          recording,
          pageFixture({
            turns: [
              {
                ...turnFixture(0, at, who, who, "c1", who === "owner", basis),
                jobId: job,
              },
            ],
          }),
          at
        );
        return recording;
      },
      /** Refused for its voice, its refusal in his thread. */
      async refused() {
        await feed(null, 40_000);
        await run();
        await settle();
        const id = entry()?.id ?? -1;
        pushes.mockClear();
        return id;
      },
      /** His "That was me" on refused entry `id`, the turn then `who`'s by his answer. */
      confirm(id: number, who: "owner" | "other" = "owner") {
        return confirmRefusedWake({ end: 9, entry: id, start: 1 }, () =>
          this.openRecording(who, "owner")
        );
      },
      says(text: string) {
        words = text;
      },
      teaches(value: boolean) {
        isTaught = value;
      },
      /** An earlier tap was saved and its answer lost, and the voice server can't say now that it knows his voice. */
      isAnsweredWhileBusy() {
        isAnsweredWhileBusy = true;
      },
      feed,
      ledger,
      entry,
      run,
      finish,
      at,
      job,
      words,
      online(value: boolean) {
        available = value;
      },
      [Symbol.dispose]() {
        isOwnStore.mockRestore();
        pushes.mockRestore();
        heyLife.mockRestore();
        server.close();
        store.close();
      },
    };
  }

  test("health sees the watcher's id and Apple's two acceptances separately", async () => {
    using c = chain();
    await c.feed();
    const id = c.ledger()?.id;
    const problems = async (drop?: string) => {
      const log = await lifeLog.recentEvents(8, "");
      // Each test has its own agent database. Earlier fixtures can reuse this entry number.
      const start = log.findLastIndex(
        (e) => e.kind === "spoken.wake" && e.askId === id
      );
      expect(start).toBeGreaterThanOrEqual(0);
      const events = log
        .slice(start)
        .filter(
          (e) =>
            (e.kind === "spoken.wake" && e.askId === id) ||
            (e.kind === "thread.accepted" &&
              e.entryId === c.entry()?.id &&
              e.stage !== drop &&
              Date.parse(e.at) <= Date.now())
        );
      expect(JSON.stringify(events)).not.toContain(c.words);
      return spokenProblemsOf(
        events,
        Date.now() + HOUR,
        (key) => askTimingOf(c.s.agentService.db, key),
        Number.POSITIVE_INFINITY
      );
    };
    expect(await problems()).toEqual(["entry"]);
    await c.run();
    await c.finish();
    expect(await problems()).toEqual([]);
    expect(await problems("thread.heard")).toEqual(["receipt"]);
    expect(await problems("thread.answered")).toEqual(["outcome"]);
  });

  test("replaying an owner wake after a transcript outage and a pause gives one receipt and one answer", async () => {
    using c = chain();
    c.online(false);
    await expect(c.feed()).rejects.toThrow("404");
    expect(c.ledger()).toBeUndefined();
    c.online(true);
    await c.feed();
    expect(c.ledger()?.instruction?.quote).toBe(c.words);
    setSettings({ agentService: { off: true } });
    await c.run();
    expect(c.entry()).toBeNull();
    expect(c.pushes).not.toHaveBeenCalled();
    setSettings({
      agentService: {
        off: false,
        defaultSelection: { instanceId: "pi", model: "default" },
      },
    });
    await c.run();
    await c.toldMain(1);
    expect(c.entry()?.words).toBe(c.words);
    expect(c.pushes.mock.calls.map(([p]) => p.kind)).toEqual(["thread.heard"]);
    await c.finish();
    await c.feed();
    await c.run();
    expect(c.s.fake.said).toHaveLength(1);
    expect(c.entry()?.answer).toBe("Watered.");
    const pushId = threadPushIdOf(c.entry()?.id ?? -1);
    expect(c.pushes.mock.calls).toEqual([
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.answered", pushId }],
    ]);
    expect(
      new Set(
        c.pushes.mock.calls.map(([p]) => ("pushId" in p ? p.pushId : null))
      ).size
    ).toBe(1);
  });

  // live-hay-greeting (19 Dec 2026): his greeting transcribed "Hay" with Life's name made no ask.
  test('his greeting written "Hay" reaches his thread as one ask', async () => {
    using c = chain("Hay");
    await c.feed();
    expect(c.ledger()?.after.confidence).toBe("high");
    await c.run();
    await c.finish();
    expect(c.entry()?.answer).toBe("Watered.");
  });

  test("a bystander makes no ask, turn or push", async () => {
    using c = chain();
    await c.feed("other");
    await c.run();
    expect(c.ledger()).toBeUndefined();
    expect(c.s.fake.said).toHaveLength(0);
    expect(c.pushes).not.toHaveBeenCalled();
  });

  // hey-life-guest-wake-named-later
  test("a guest named after the wake never reaches the agent", async () => {
    using c = chain();
    expect((await c.feed(null)).heard).toBe(false);
    expect(c.ledger()).toBeUndefined();
    await c.feed("other", 7000);
    await c.run();
    expect(c.ledger()).toBeUndefined();
    expect(c.s.fake.said).toHaveLength(0);
    expect(c.pushes).not.toHaveBeenCalled();
  });

  test("a late owner match runs exactly once", async () => {
    using c = chain();
    await c.feed(null);
    expect(c.ledger()).toBeUndefined();
    await c.feed("owner", 7000);
    await c.run();
    await c.finish();
    await c.feed("owner", 9000);
    await c.run();
    expect(c.s.fake.said).toHaveLength(1);
    expectOutcome(c, "Watered.");
  });

  test("only the main session sees the visible root decision and never a removed entry", async () => {
    using c = chain();
    await c.feed();
    await c.run();
    await c.finish();
    const service = c.s.agentService;
    const main = agentInRole(service.db, "main")?.id ?? "";
    const { spokenEvidence } = readsServerOf(service, main);
    expect(spokenEvidence).toBeDefined();
    expect(readsServerOf(service, "other").spokenEvidence).toBeUndefined();
    const read = () =>
      readFetch("c1", 0, 1, () => c.openRecording(), { spokenEvidence });
    expect(await read()).toContain("wake matched, answer recorded");
    expect(await read()).not.toContain("Watered.");
    expect(
      await readFetch("c1", 0, 1, () => c.openRecording(), {
        spokenEvidence: () => {
          throw new Error("ledger unavailable");
        },
      })
    ).toContain(c.words);
    expect(
      await readFetch("c1", 0, 1, () => c.openRecording(), {
        spokenEvidence,
        at: "2000-01-01T00:00:00.000Z",
      })
    ).not.toContain("wake matched");
    expect(
      spokenEvidence?.("other", [c.ledger()?.instruction?.ref ?? ""]).size
    ).toBe(0);
    seeding(service.db).run(
      "update thread_entry set deleted_at = asked_at where id = ?",
      [c.entry()?.id ?? -1]
    );
    expect(await read()).not.toContain("wake matched");
  });

  test("timeout asks for a repeat without handing over words, even after late naming", async () => {
    using c = chain();
    using _heard = ownerProfile("ready");
    await c.feed(null, 39_999);
    expect(c.ledger()).toBeUndefined();
    await c.feed(null, 40_000);
    expect(c.ledger()?.instruction?.quote).toBe("");
    await c.run();
    await settle();
    expect(c.entry()?.error).toBe(VOICE_REFUSAL.notRecognized);
    const ref = c.ledger()?.instruction?.ref ?? "";
    expect(
      readSpokenEvidence(c.s.agentService.db, "c1", [ref]).get(ref)
    ).toContain("speaker unverified");
    await c.feed("owner", 52_000);
    await c.run();
    expect(c.s.fake.said).toHaveLength(0);
    expect(c.pushes).toHaveBeenCalledTimes(1);
  });

  // confirmed-wake-runs-its-request (30 Dec 2026): "That was me" taught the voice and left the request unanswered.
  test('his "That was me" on a refusal runs its request once, whatever is tapped again', async () => {
    using c = chain();
    using _heard = ownerProfile("ready");
    const refusal = await c.refused();
    expect(c.s.fake.said).toHaveLength(0);
    expect(await c.confirm(refusal)).toEqual({ reason: null, state: "added" });
    await c.run();
    await c.finish();
    expect(c.entry()?.id).not.toBe(refusal);
    expect(c.entry()?.words).toBe(c.words);
    expect(c.entry()?.answer).toBe("Watered.");
    expect(JSON.stringify(c.s.fake.said)).toContain(
      "he confirmed it was him at"
    );
    // A message it asks for waits for his Send: the tap stood in for the voice check.
    expect(
      c.s.agentService.db
        .query("select 1 from cursor where name = ?")
        .all(`thread_partly_unconfirmed:${c.entry()?.id}`)
    ).toHaveLength(1);
    // The refusal stays as it was.
    expect(
      c.s.agentService.db
        .query("select error from thread_entry where id = ?")
        .get(refusal)
    ).toEqual({ error: VOICE_REFUSAL.notRecognized });
    await c.confirm(refusal);
    await c.feed("owner", 60_000, "owner");
    await c.feed("owner", 70_000, "recognized");
    await c.run();
    await settle();
    expect(c.s.fake.said).toHaveLength(1);
  });

  test("a wake that ended silently for its voice runs once he says it was him", async () => {
    using c = chain();
    using _heard = ownerProfile("ready");
    await c.feed(null);
    const { at, job } = c;
    ask(
      { at, quote: "", ref: `wake:${job}` },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "none",
        markedWakeEnd: "voiceUnknown",
        turnRefs: [turnRef(job, 0, at)],
        wakeStart: at,
        wakeTurnRef: turnRef(job, 0, at),
      },
      "watch",
      "marked wake ended: voiceUnknown"
    );
    await c.run();
    await settle();
    const id = c.entryOf(readAskForRef(`wake:${job}`)?.id ?? "")?.id ?? -1;
    await c.confirm(id);
    await c.run();
    await c.finish();
    expect(c.entry()?.answer).toBe("Watered.");
  });

  test.each([
    ["the turn is someone else's", "other", undefined, true],
    ["the voice server refuses the clip", "owner", undefined, false],
    ["its words hold no Hey Life", "owner", "we should water it", true],
    ["its words are deleted", "owner", "", true],
    ["nothing follows Hey Life", "owner", "Hey Life.", true],
  ] as const)(
    "his confirmation runs nothing when %s",
    async (_why, who, text, teaches) => {
      using c = chain();
      using _heard = ownerProfile("ready");
      const refusal = await c.refused();
      if (text !== undefined) c.says(text);
      c.teaches(teaches);
      const answer = await c.confirm(refusal, who);
      expect(answer.state).toBe(
        who === "owner" && teaches ? "added" : "refused"
      );
      await c.run();
      await settle();
      expect(c.s.fake.said).toHaveLength(0);
      expect(c.ledger()?.after.confidence).toBe("low");
    }
  );

  test.each([
    ["owner", "added", 1],
    ["other", "refused", 0],
  ] as const)(
    "a repeated confirmation of a turn already answered as %s's is %s",
    async (who, state, said) => {
      using c = chain();
      using _heard = ownerProfile("ready");
      const refusal = await c.refused();
      c.isAnsweredWhileBusy();
      expect((await c.confirm(refusal, who)).state).toBe(state);
      await c.run();
      await settle();
      expect(c.s.fake.said).toHaveLength(said);
    }
  );

  test("only a request refused for its voice can be confirmed, never an answered or deleted one", async () => {
    using c = chain();
    using _heard = ownerProfile("ready");
    await c.feed();
    await c.run();
    await c.finish();
    await expect(c.confirm(c.entry()?.id ?? -1)).rejects.toThrow(
      "refused for its voice"
    );
    await expect(c.confirm(999_999)).rejects.toThrow("refused for its voice");
    using later = chain();
    const refusal = await later.refused();
    seeding(later.s.agentService.db).run(
      "update thread_entry set deleted_at = asked_at where id = ?",
      [refusal]
    );
    await expect(later.confirm(refusal)).rejects.toThrow(
      "refused for its voice"
    );
  });

  test.each(["busy", "unavailable", "unread", "retry", "down"] as const)(
    "a voice check returning %s gives no advice to record a profile and never runs the ask",
    async (state) => {
      using c = chain();
      using _profile = ownerProfile(state);
      await c.feed(null, 40_000);
      await c.run();
      await settle();
      expect(c.entry()?.error).toBe(VOICE_REFUSAL.unchecked);
      expect(c.entry()?.words).toBe("");
      expect(c.s.fake.said).toEqual([]);
    }
  );

  // case fresh-install-voice-not-set-up (21 Dec 2026): a new tester skipped voice setup, and every "Hey Life" ended
  // with "couldn't verify your voice, repeat", which repeating can never fix. The gate holds; the line names the way out.
  test("with a missing voice profile, an unverified wake still runs nothing and says to set his voice up", async () => {
    using c = chain();
    using _heard = ownerProfile("needed");
    const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
      () => undefined
    );
    try {
      await c.feed(null, 40_000);
      await c.run();
      await settle();
      expect(c.entry()?.error).toBe(VOICE_REFUSAL.notSetUp);
      expect(c.entry()?.words).toBe("");
      expect(c.entry()?.answer).toBeNull();
      expect(reports.mock.calls.map(([, event]) => event)).toEqual([
        "wake_voice_not_set_up",
      ]);
    } finally {
      reports.mockRestore();
    }
  });

  test("with a missing voice profile, a marked wake of an unknown voice says to set his voice up", async () => {
    const d = agentServiceOf();
    using _heard = ownerProfile("needed");
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    try {
      n += 1;
      const id = ask(
        { at: new Date().toISOString(), quote: "", ref: `wake:job-fresh${n}` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          wakeStart: new Date().toISOString(),
        },
        "watch",
        "marked wake ended: voiceUnknown"
      ).id;
      await d.receive();
      await settle();
      expect(d.entryOf(id)).toMatchObject({
        error: VOICE_REFUSAL.notSetUp,
        words: "",
      });
      // Teaching his voice is his to do, so this one notifies.
      expect(pushes).toHaveBeenCalledTimes(1);
      expect(d.s.fake.said).toEqual([]);
    } finally {
      pushes.mockRestore();
    }
  });

  function expectOutcome(c: ReturnType<typeof chain>, answer: string) {
    const entry = c.entry();
    expect(entry?.answer).toBe(answer);
    const pushId = threadPushIdOf(entry?.id ?? -1);
    expect(
      c.pushes.mock.calls.filter(([p]) => "pushId" in p && p.pushId === pushId)
    ).toEqual([
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.answered", pushId }],
    ]);
  }

  test("a failed receipt retries once on the same id and never holds back the answer indefinitely", async () => {
    using c = chain();
    c.pushes.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await c.feed();
    await c.run();
    await c.finish();
    const pushId = threadPushIdOf(c.entry()?.id ?? -1);
    expect(c.pushes.mock.calls).toEqual([
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.answered", pushId }],
    ]);
  });

  test("an answer that settled while the receipt was in flight supersedes its retry", async () => {
    using c = chain();
    const receipt = Promise.withResolvers<boolean>();
    c.pushes.mockImplementationOnce(() => receipt.promise);
    await c.feed();
    await c.run();
    await c.finish();
    await c.receive();
    expect(c.pushes.mock.calls).toHaveLength(1);
    const reopened = openAgentServiceStore(c.s.path);
    try {
      expect(readUnsentThreadPushes(reopened)).toMatchObject([
        { entryId: c.entry()?.id, kind: "thread.answered", attempts: 0 },
      ]);
    } finally {
      reopened.close();
    }
    receipt.resolve(false);
    await settle();
    const entry = c.entry();
    expect(entry?.answer).toBe("Watered.");
    const pushId = threadPushIdOf(entry?.id ?? -1);
    expect(
      c.pushes.mock.calls.filter(([p]) => "pushId" in p && p.pushId === pushId)
    ).toEqual([
      [{ kind: "thread.heard", pushId }],
      [{ kind: "thread.answered", pushId }],
    ]);
  });

  test("a reaction alone leaves a readable spoken outcome", async () => {
    using c = chain();
    await c.feed();
    await c.run();
    await c.finish("👍");
    expect(c.entry()?.reactions).toContain("👍");
    expectOutcome(c, "Life replied with 👍.");
  });

  test("a wake steered into a running turn holds the answer that follows it", async () => {
    using c = chain();
    spoken();
    await c.run();
    await c.toldMain(1);
    await c.feed();
    await c.run();
    await c.finish();
    expect(c.s.fake.steered).toHaveLength(1);
    expectOutcome(c, "Watered.");
  });

  test("a wake-marked ask skips the duplicate server thread.heard push and delivers the answer directly", async () => {
    using c = chain();
    n += 1;
    const asked = ask(
      {
        at: new Date().toISOString(),
        quote: "hey Life, do you hear me?",
        ref: `job${n}:0@x`,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_${n}`,
        turns: [0],
        wakeStart: "2026-10-19T10:00:00.000Z",
      },
      "watch",
      "heard its wake"
    );
    await c.run();
    await c.toldMain(1);
    expect(c.pushes.mock.calls).toEqual([]);
    await c.finish();
    expect(c.pushes.mock.calls).toHaveLength(1);
    z.object({
      kind: z.literal("thread.answered"),
      pushId: z.string().regex(/^[0-9a-f]{16}$/),
    }).parse(c.pushes.mock.calls[0]?.[0]);
    // Its Live Activity: "Life is answering" with his words once the entry is in, then the answer's first line.
    const entry = c.entryOf(asked.id)?.id ?? 0;
    const said = {
      ask: { wakeStart: "2026-10-19T10:00:00.000Z" },
      asked: "hey Life, do you hear me?",
      isNews: true,
    };
    expect(c.heyLife.mock.calls.map(([state]) => state)).toMatchObject([
      { ...said, isEnd: false, phase: { answering: { entry } } },
      {
        ...said,
        isEnd: true,
        phase: { answered: { entry, firstLine: "Watered." } },
      },
    ]);
    // Taken: nothing more is owed to it.
    expect(liveActivityRowsOf(c.s.agentService.db, "live_activity:")).toEqual(
      []
    );
  });

  test("hey-life-final-pushed: a marked wake's Live Activity is owed its final state, posted again by the tick until the voice server takes it", async () => {
    using c = chain();
    n += 1;
    ask(
      {
        at: new Date().toISOString(),
        quote: "hey Life, what time is it",
        ref: `job${n}:0@x`,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_${n}`,
        turns: [0],
        wakeStart: "2026-10-19T10:00:00.000Z",
      },
      "watch",
      "heard its wake"
    );
    c.heyLife.mockResolvedValue(false);
    await c.run();
    await c.finish("Ten.");
    const { db } = c.s.agentService;
    // His alert went on its own; the activity's end is still owed, and goes a while later.
    expect(readUnsentThreadPushes(db)).toEqual([]);
    expect(liveActivityRowsOf(db, "live_activity:")).toHaveLength(1);
    c.heyLife.mockClear();
    c.heyLife.mockResolvedValue(true);
    await postLiveActivities(db);
    expect(c.heyLife.mock.calls).toEqual([]);
    setSystemTime(new Date(Date.now() + 31_000));
    try {
      await postLiveActivities(db);
    } finally {
      setSystemTime();
    }
    expect(
      c.heyLife.mock.calls.map(([state]) => Object.keys(state.phase))
    ).toEqual([["answered"]]);
    expect(liveActivityRowsOf(db, "live_activity:")).toEqual([]);
    expect(c.pushes.mock.calls.map(([p]) => p.kind)).toEqual([
      "thread.answered",
    ]);
  });
});

describe("hey-life-send-tap: his tap sends a wake's live words once", () => {
  const TAP_KEY = "8d3c1f2a-0b4e-4c5d-9e6f-7a8b9c0d1e2f";
  /** A pendant ask said `saidAgoMs` before now: of wake `wakeStart`, or with no matched wake mark (`null`). */
  const pendantAsk = (
    words: string,
    saidAgoMs: number,
    wakeStart: string | null,
    extra: Record<string, unknown> = {}
  ) => {
    n += 1;
    return ask(
      {
        at: new Date(Date.now() - saidAgoMs).toISOString(),
        quote: `hey Life, ${words}`,
        ref: `job-tap${n}:0@x`,
      },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_tap${n}`,
        turns: [0],
        ...(wakeStart === null ? {} : { wakeStart }),
        ...extra,
      },
      "watch",
      "heard its wake"
    ).id;
  };
  /** His tap 10 s after a wake: answered at once. Its entry, the wake's start, and the push spies. */
  const tapped = async (wakeAgoMs = 10_000, tappedAgoMs = 0) => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    const wakeStart = new Date(Date.now() - wakeAgoMs).toISOString();
    const answer = askLife(
      d.s.agentService,
      {
        key: TAP_KEY,
        wakeStart,
        words: "add test oat milk",
        wroteAt: new Date(Date.now() - tappedAgoMs).toISOString(),
      },
      () => undefined
    );
    const ref = await d.toldMain(1);
    d.s.fake.hear(ref, { kind: "words", text: "Added." });
    d.s.fake.exit(ref, true);
    await answer;
    await settle();
    const entry =
      d.s.agentService.db
        .query<{ id: number; wake_start: string }, [string]>(
          "select id, wake_start from thread_entry where ask_key = ?"
        )
        .get(TAP_KEY) ?? undefined;
    return {
      ...d,
      entry,
      heyLife,
      restore: () => {
        pushes.mockRestore();
        heyLife.mockRestore();
      },
      wakeStart,
    };
  };

  test("the pendant's own ask of the tapped wake (he kept talking) opens no second entry, and the Live Activity follows the tap", async () => {
    const t = await tapped();
    try {
      expect(t.entry?.wake_start).toBe(t.wakeStart);
      expect(t.heyLife.mock.calls[0]?.[0]).toMatchObject({
        ask: { wakeStart: t.wakeStart },
        asked: "add test oat milk",
        phase: { answering: { entry: t.entry?.id ?? 0 } },
      });
      const later = pendantAsk(
        "add test oat milk and also bread",
        10_000,
        t.wakeStart
      );
      await t.receive();
      await settle();
      expect(t.entryOf(later)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
      // Its outcome reaches the Live Activity like a spoken ask's.
      expect(t.heyLife.mock.calls.some(([s]) => "answered" in s.phase)).toBe(
        true
      );
      expect(
        readSpokenAndForwardedOwnerAsksCursor(t.s.agentService.db).waiting
      ).not.toContain(later);
    } finally {
      t.restore();
    }
  });

  test("the pendant's ask of the tapped wake holds by its wake alone, even with Life's clock 10 s behind his phone's", async () => {
    // His phone stamped the wake 2 s and the tap 10 s ahead of Life's clock: the span (wake to the tap, never after
    // Life got it) closes before the wake starts, so only the same wake can hold it.
    const t = await tapped(-2000, -10_000);
    try {
      const later = pendantAsk(
        "add test oat milk and bread",
        -3000,
        t.wakeStart
      );
      await t.receive();
      await settle();
      expect(t.entryOf(later)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  test("an ask of a second wake in the same phone ask, and one with no wake mark, said before the tap, open nothing", async () => {
    const t = await tapped();
    try {
      const second = pendantAsk(
        "text test person I'm late",
        5000,
        new Date(Date.now() - 5000).toISOString()
      );
      const unmarked = pendantAsk("and buy test bread", 4000, null);
      await t.receive();
      await settle();
      expect(t.entryOf(second)).toBeNull();
      expect(t.entryOf(unmarked)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  test("a different ask said after the tap, and a press inside the tapped span, still run", async () => {
    const t = await tapped();
    try {
      const after = pendantAsk("water test plants", -2000, null);
      const press = pendantAsk("note test idea", 5000, null, {
        trigger: "press",
      });
      await t.receive();
      await t.toldMain(2);
      expect(t.entryOf(after)?.id).toBeNumber();
      expect(t.entryOf(press)?.id).toBeNumber();
    } finally {
      t.restore();
    }
  });

  test("a marked wake's end of the tapped wake shows nothing, and a deleted tap still holds its wake", async () => {
    const t = await tapped();
    try {
      blankThreadEntries(
        t.s.agentService.db,
        [t.entry?.id ?? 0],
        [],
        new Date().toISOString()
      );
      n += 1;
      const end = ask(
        { at: t.wakeStart, quote: "", ref: `wake:job-tapend${n}` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "noRequest",
          wakeStart: t.wakeStart,
        },
        "watch",
        "marked wake ended: noRequest"
      ).id;
      const spoken = pendantAsk("add test oat milk", 9000, t.wakeStart);
      await t.receive();
      await settle();
      expect(t.entryOf(end)).toBeNull();
      expect(t.entryOf(spoken)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  test("a second tap of the same wake asks nothing again", async () => {
    const t = await tapped();
    try {
      const again = await askLife(
        t.s.agentService,
        {
          key: "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d",
          wakeStart: t.wakeStart,
          words: "add test oat milk",
        },
        () => undefined
      );
      expect(again).toMatchObject({
        entry: t.entry?.id,
        code: "wake_already_asked",
        kind: "error",
        what: WAKE_ALREADY_ASKED,
      });
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  test("a tap that reached Life late holds only what he said up to his tap: a new ask in between still runs", async () => {
    // He tapped offline 50 s ago on a wake 60 s ago; Life got the tap just now.
    const t = await tapped(60_000, 50_000);
    try {
      const between = pendantAsk("water test plants", 30_000, null);
      const before = pendantAsk("add test oat milk", 55_000, null);
      await t.receive();
      await t.toldMain(2);
      expect(t.entryOf(between)?.id).toBeNumber();
      expect(t.entryOf(before)).toBeNull();
    } finally {
      t.restore();
    }
  });

  test("hey-life-auto-send: words his phone sent at his speech end run once, and what he says after a pause comes as a continuation", async () => {
    // His speech ended 3 s ago (the ask's `wroteAt`); his phone sent its live words once the last hearing was in.
    const t = await tapped(10_000, 3000);
    try {
      expect(t.s.fake.said[0]?.message).toContain(
        "what he says after them comes as words of their own"
      );
      // The pendant's ask of the same wake (up to his speech end) opens nothing: the words already ran.
      const spoken = pendantAsk("add test oat milk", 10_000, t.wakeStart);
      // He paused, then spoke on 1 s ago, before Life even had the sent words: his words of their own.
      const more = pendantAsk("and test bread", 1000, null, {
        trigger: "continuation",
      });
      await t.receive();
      await t.toldMain(2);
      expect(t.entryOf(spoken)).toBeNull();
      expect(t.entryOf(more)?.id).toBeNumber();
    } finally {
      t.restore();
    }
  });

  test("hey-life-auto-send: one span heard across his speech end asks only the turns he said after the send, as a continuation", async () => {
    // Both recordings were written down before one hearing: a single span from the wake to his later words.
    const t = await tapped(10_000, 3000);
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    try {
      const across = pendantAsk(
        "add test oat milk and test bread",
        10_000,
        t.wakeStart,
        {
          turnsSaid: [
            { at: ago(10_000), quote: "hey Life, add test oat milk" },
            { at: ago(1000), quote: "and test bread" },
          ],
          turns: [0, 1],
        }
      );
      // A span all said before the send stays dropped.
      const before = pendantAsk("add test oat milk please", 9000, t.wakeStart, {
        turnsSaid: [
          { at: ago(9000), quote: "hey Life, add test oat milk" },
          { at: ago(5000), quote: "please" },
        ],
        turns: [0, 1],
      });
      await t.receive();
      await t.toldMain(2);
      const acrossEntry = t.entryOf(across);
      expect(acrossEntry?.id).toBeNumber();
      expect(acrossEntry?.words).toBe("and test bread");
      expect(t.entryOf(before)).toBeNull();
      const prompt = t.s.fake.said[1]?.message ?? "";
      const speechLine = prompt
        .split("\n")
        .find((line) => line.startsWith("Speech captured from"));
      expect(speechLine).toContain("and test bread");
      expect(speechLine).not.toContain("add test oat milk");
    } finally {
      t.restore();
    }
  });

  test("a turn he said after his request closed is never asked, even when the hearing already joined it to his ask", async () => {
    const t = await tapped(10_000, 3000);
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const recording = openStore();
    try {
      // The close came late: the hearing had already made one span of both turns.
      apply(
        recording,
        pageFixture({
          jobs: [
            {
              id: "job-closed",
              wakeRange: {
                closed: true,
                end: ago(9000),
                speechEnd: ago(3000),
                start: ago(10_000),
              },
            },
          ],
        }),
        ago(0)
      );
      const across = pendantAsk(
        "add test oat milk are you coming to dinner",
        10_000,
        t.wakeStart,
        {
          turnsSaid: [
            { at: ago(10_000), quote: "hey Life, add test oat milk" },
            { at: ago(1000), quote: "are you coming to dinner" },
          ],
          turns: [0, 1],
        }
      );
      await t.receive();
      await settle();
      expect(t.entryOf(across)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      voiceDbOf(recording).run(
        "delete from transcription_jobs where id = 'job-closed'"
      );
      recording.close();
      t.restore();
    }
  });

  test("a request his phone says closed keeps that mark, also when its recording was asked first", async () => {
    const t = await tapped();
    const { db } = t.s.agentService;
    try {
      const send = (key: string, wakeStart: string) =>
        askLife(
          t.s.agentService,
          { closed: true, key, wakeStart, words: "tell Kit yes" },
          () => undefined
        );
      const id = t.entry?.id ?? 0;
      expect(isRequestClosed(db, id)).toBe(false);
      expect(await send("closed-late", t.wakeStart)).toMatchObject({
        code: "wake_already_asked",
        entry: id,
      });
      expect(isRequestClosed(db, id)).toBe(true);
    } finally {
      t.restore();
    }
  });

  test("a recording's own ask reads its request's close from the voice store", () => {
    const d = agentServiceOf();
    const recording = openStore();
    try {
      const wake = new Date(Date.now() - 10_000).toISOString();
      const id = openEntry(d.s.agentService.db, {
        key: pendantAsk("tell Kit yes", 10_000, wake),
        words: "tell Kit yes",
      });
      const mark = (closed: number) =>
        voiceDbOf(recording).run(
          "insert or replace into transcription_jobs (id, wake_start_at, wake_end_at, wake_speech_end_at, wake_closed) values ('job-its-close', ?, ?, ?, ?)",
          [wake, wake, wake, closed]
        );
      mark(0);
      expect(isRequestClosed(d.s.agentService.db, id)).toBe(false);
      mark(1);
      expect(isRequestClosed(d.s.agentService.db, id)).toBe(true);
    } finally {
      voiceDbOf(recording).run(
        "delete from transcription_jobs where id = 'job-its-close'"
      );
      recording.close();
    }
  });

  test("talk just before the tapped wake (its first turn starts earlier) still belongs to the tap", async () => {
    const t = await tapped();
    try {
      const pretalk = pendantAsk("so, add test oat milk", 15_000, t.wakeStart);
      await t.receive();
      await settle();
      expect(t.entryOf(pretalk)).toBeNull();
      expect(t.s.fake.said).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  for (const [what, mark] of [
    ["with no wake mark", () => null],
    [
      "matched to another wake of the same ask",
      () => new Date(Date.now() - 12_000).toISOString(),
    ],
  ] as const) {
    test(`a tap after a pendant ask of its span landed (${what}) asks nothing again`, async () => {
      const d = agentServiceOf();
      const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
      const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
      try {
        const wakeStart = new Date(Date.now() - 20_000).toISOString();
        const spokenId = pendantAsk("water test plants", 12_000, mark());
        await d.receive();
        await d.toldMain(1);
        const answer = await askLife(
          d.s.agentService,
          {
            key: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f",
            wakeStart,
            words: "water test plants",
            wroteAt: new Date().toISOString(),
          },
          () => undefined
        );
        expect(answer).toMatchObject({
          code: "wake_already_asked",
          entry: d.entryOf(spokenId)?.id,
        });
        expect(d.s.fake.said).toHaveLength(1);
      } finally {
        pushes.mockRestore();
        heyLife.mockRestore();
      }
    });
  }

  test("a tap after the spoken ask of its wake already landed asks nothing again", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 20_000).toISOString();
      const spokenId = pendantAsk("water test plants", 20_000, wakeStart);
      await d.receive();
      await d.toldMain(1);
      const answer = await askLife(
        d.s.agentService,
        {
          key: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
          wakeStart,
          words: "water test plants",
        },
        () => undefined
      );
      expect(answer).toMatchObject({
        entry: d.entryOf(spokenId)?.id,
        code: "wake_already_asked",
        kind: "error",
        what: WAKE_ALREADY_ASKED,
      });
      expect(d.s.fake.said).toHaveLength(1);
      expect(
        d.s.agentService.db
          .query("select 1 from thread_entry where wake_start is not null")
          .all()
      ).toEqual([]);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("rootWakeStart stays distinct from wake ownership on dedup, notification, and stale Live Activity suppression", async () => {
    const t = await tapped(10_000, 6_000);
    try {
      const entry1 = t.entry?.id ?? 0;
      t.heyLife.mockClear();
      // A verified continuation spoken AFTER the tap carries rootWakeStart (NOT wakeStart):
      // it must NOT be dropped by sentByTapOf, must run once, and must update the root wake's Live Activity.
      n += 1;
      const contId = ask(
        {
          at: new Date(Date.now() - 2_000).toISOString(),
          quote: "also check the hotel",
          ref: `job-cont-dedup${n}:0@x`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: `conv_cont_dedup${n}`,
          rootWakeStart: t.wakeStart,
          trigger: "continuation",
          turns: [0],
        },
        "watch",
        "continued its wake"
      ).id;
      await t.receive();
      const ref2 = await t.toldMain(2);
      const entry2 = t.entryOf(contId)?.id ?? 0;
      expect(entry2).toBeGreaterThan(entry1);
      // Root wake Live Activity receives the newer continuation's answering state.
      expect(
        t.heyLife.mock.calls.some(
          ([s]) =>
            wakeOf(s) === t.wakeStart &&
            "answering" in s.phase &&
            s.phase.answering.entry === entry2
        )
      ).toBe(true);
      // An older entry never takes the activity back from the newer continuation, nor ends it.
      t.heyLife.mockClear();
      trackLiveActivity(
        t.s.agentService.db,
        { wakeStart: t.wakeStart, words: "" },
        entry1
      );
      await postLiveActivities(t.s.agentService.db);
      expect(t.heyLife.mock.calls).toEqual([]);
      // Finish continuation cleanly.
      t.s.fake.hear(ref2, { kind: "words", text: "Hotel confirmed." });
      t.s.fake.exit(ref2, true);
      await settle();
      expect(
        t.heyLife.mock.calls.some(
          ([s]) =>
            wakeOf(s) === t.wakeStart &&
            "answered" in s.phase &&
            s.phase.answered.entry === entry2
        )
      ).toBe(true);
    } finally {
      t.restore();
    }
  });

  test("wakeEntryOf ignores rootWakeStart on a continuation spoken outside the tapped span", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 20_000).toISOString();
      const tapEnd = new Date(Date.now() - 18_000).toISOString();
      // A continuation spoken AFTER tapEnd carries rootWakeStart = wakeStart (no wakeStart ownership).
      n += 1;
      ask(
        {
          at: new Date(Date.now() - 10_000).toISOString(),
          quote: "also check the hotel",
          ref: `job-cont-own${n}:0@x`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: `conv_cont_own${n}`,
          rootWakeStart: wakeStart,
          trigger: "continuation",
          turns: [0],
        },
        "watch",
        "continued its wake"
      );
      await d.receive();
      await d.toldMain(1);
      // Because the continuation does NOT own wakeStart and was spoken after tapEnd, wakeEntryOf must NOT claim wakeStart.
      expect(
        wakeEntryOf(d.s.agentService.db, wakeStart, tapEnd)
      ).toBeUndefined();
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("tapped/verified send preserves pre-greeting speechStart independently of wakeStart through fresh read", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeMs = Date.now() - 10_000;
      const wakeStart = new Date(wakeMs).toISOString();
      const preGreeting = new Date(wakeMs - 500).toISOString();
      const tapEnd = new Date(wakeMs + 2200).toISOString();
      const pending = askLife(
        d.s.agentService,
        {
          key: `tap-pregreeting-${(n += 1)}`,
          speechStart: preGreeting,
          wakeStart,
          words: "Hey Life, check my flight",
          wroteAt: tapEnd,
        },
        () => undefined
      );
      const ref = await d.toldMain(1);
      d.s.fake.hear(ref, { kind: "words", text: "Flight at 9." });
      d.s.fake.exit(ref, true);
      const answer = await pending;
      await settle();
      expect(answer.kind).toBe("reply");
      const entryId = answer.kind === "reply" ? answer.entry : -1;
      const row = d.s.agentService.db
        .query<{ value: string }, [string]>(
          "select value from cursor where name = ?"
        )
        .get(`thread_speech_start:${entryId}`);
      expect(row?.value).toBe(preGreeting);
      // Wake ownership stays strictly on wakeStart, independent of pre-greeting speechStart.
      expect(wakeEntryOf(d.s.agentService.db, wakeStart, tapEnd)).toBe(entryId);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("wakeEntryOf ignores wordless markedWakeEnd refusals so an owner Send tap on kept preview words still runs", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeMs = Date.now() - 25_000;
      const wakeStart = new Date(wakeMs).toISOString();
      const tapEnd = new Date(wakeMs + 3_000).toISOString();
      n += 1;
      const refusal = ask(
        { at: wakeStart, quote: "", ref: `wake:job-mwe-${n}` },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "noRequest",
          turnRefs: [`job-mwe-${n}:0@${wakeStart}`],
          wakeStart,
        },
        "watch",
        "marked wake ended: noRequest",
        wakeMs + 16_000,
        { arrived: new Date(wakeMs + 16_000).toISOString(), ended: tapEnd }
      );
      await receiveSpokenAndForwardedOwnerAsks(d.s.agentService);
      await settle();
      expect(askEntryOf(d.s.agentService.db, refusal.id)?.error).toBeTruthy();

      // A wordless markedWakeEnd refusal never ran a request, so wakeEntryOf must not block the owner's Send tap.
      expect(
        wakeEntryOf(d.s.agentService.db, wakeStart, tapEnd)
      ).toBeUndefined();

      const pending = askLife(
        d.s.agentService,
        {
          key: `tap-after-mwe-${n}`,
          speechStart: wakeStart,
          wakeStart,
          words: "Hey Life, start a call",
          wroteAt: tapEnd,
        },
        () => undefined
      );
      const ref = await d.toldMain(1);
      d.s.fake.hear(ref, { kind: "words", text: "Starting a call now." });
      d.s.fake.exit(ref, true);
      const answer = await pending;
      expect(answer.kind).toBe("reply");
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("cancelMainSessionWake blocks both racing verified sends and later batch uploads (including post-cancel turns) without showing a thread row", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 10_000).toISOString();
      const cancelAt = new Date(Date.now() - 8_000).toISOString();
      const laterTurnAt = new Date(Date.now() - 6_000).toISOString();

      await cancelMainSessionWake(d.s.agentService, wakeStart, cancelAt);

      // Hidden from the visible thread (tombstone is deleted).
      const visible = d.s.agentService.db
        .query<{ id: number }, []>(
          "select id from thread_entry where deleted_at is null"
        )
        .all();
      expect(visible).toHaveLength(0);

      // A racing fast-verified send for the same wake is rejected as already handled.
      const racing = await askLife(
        d.s.agentService,
        {
          key: "racing-cancel-key",
          wakeStart,
          words: "Hey Life cancel me",
          wroteAt: cancelAt,
        },
        () => {}
      );
      expect(racing).toMatchObject({
        code: "wake_already_asked",
        kind: "error",
      });

      // A later batch upload for the same wake — even with a turn spoken after cancelAt — is dropped.
      n += 1;
      ask(
        {
          at: wakeStart,
          quote: "Hey Life cancel me. And more words",
          ref: `cancel-batch-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-cancel",
          turns: [0, 1],
          turnsSaid: [
            { at: wakeStart, quote: "Hey Life cancel me." },
            { at: laterTurnAt, quote: "And more words" },
          ],
          wakeStart,
        },
        "watch",
        "heard its wake"
      );
      await d.receive();
      const visibleAfter = d.s.agentService.db
        .query<{ id: number }, []>(
          "select id from thread_entry where deleted_at is null"
        )
        .all();
      expect(visibleAfter).toHaveLength(0);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("cancelMainSessionWake after a racing verified send still blocks laterWordsOf on batch upload", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 10_000).toISOString();
      const sentAt = new Date(Date.now() - 9_000).toISOString();
      const cancelAt = new Date(Date.now() - 8_000).toISOString();
      const laterTurnAt = new Date(Date.now() - 6_000).toISOString();

      // Racing verified send lands first.
      const pending = askLife(
        d.s.agentService,
        {
          key: "racing-first-key",
          wakeStart,
          words: "Hey Life do something",
          wroteAt: sentAt,
        },
        () => {}
      );
      await settle();

      // Owner taps Cancel right after: stops the turn and records cancellation.
      await cancelMainSessionWake(d.s.agentService, wakeStart, cancelAt);
      await pending;

      // Batch upload arrives with a post-cancel turn in the same span: must NOT run laterWordsOf as a continuation.
      const beforeCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      n += 1;
      ask(
        {
          at: wakeStart,
          quote: "Hey Life do something. And more words",
          ref: `cancel-race-batch-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-cancel-race",
          turns: [0, 1],
          turnsSaid: [
            { at: wakeStart, quote: "Hey Life do something." },
            { at: laterTurnAt, quote: "And more words" },
          ],
          wakeStart,
        },
        "watch",
        "heard its wake"
      );
      await d.receive();
      const afterCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      expect(afterCount).toBe(beforeCount);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("a late Stop covers only the first wake when both recordings arrive afterward", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wake1 = new Date(Date.now() - 120_000).toISOString();
      const sentAt1 = new Date(Date.now() - 118_000).toISOString();
      const wake2 = new Date(Date.now() - 30_000).toISOString();

      // Stop reaches Life after wake 2, carrying the original audio end even on an offline retry.
      await cancelMainSessionWake(d.s.agentService, wake1, sentAt1);

      // His first recording arrives after Stop too. Only the second may start a turn.
      n += 1;
      ask(
        {
          at: wake1,
          quote: "Hey Life check the weather",
          ref: `first-wake-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-first-wake",
          turns: [0],
          wakeStart: wake1,
        },
        "watch",
        "heard its wake"
      );
      // A second distinct wake 90 s later (before reconnect) must still run cleanly.
      n += 1;
      ask(
        {
          at: wake2,
          quote: "Hey Life what time is it",
          ref: `second-wake-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-second-wake",
          turns: [0],
          wakeStart: wake2,
        },
        "watch",
        "heard its wake"
      );
      await d.receive();
      await flush();
      const visible = d.s.agentService.db
        .query<{ words: string }, []>(
          "select words from thread_entry where deleted_at is null"
        )
        .all();
      expect(visible.map((r) => r.words)).toEqual(["Hey Life what time is it"]);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("a follow-up stamped with its root wake and its own speechStart deduplicates the later batch continuation", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 20_000).toISOString();
      const wakeEnd = new Date(Date.now() - 18_000).toISOString();
      const contStart = new Date(Date.now() - 14_000).toISOString();
      const contEnd = new Date(Date.now() - 12_000).toISOString();

      // Root wake lands via fast verify.
      const p1 = askLife(
        d.s.agentService,
        {
          key: "fast-root-key",
          wakeStart,
          words: "Hey Life check my",
          wroteAt: wakeEnd,
        },
        () => {}
      );
      await settle();

      // Continuation lands via fast verify using its own [contStart, contEnd] bounds.
      const p2 = askLife(
        d.s.agentService,
        {
          key: "fast-cont-key",
          speechStart: contStart,
          wakeStart,
          words: "calendar please",
          wroteAt: contEnd,
        },
        () => {}
      );
      const ref = await d.toldMain(1);
      d.s.fake.hear(ref, { kind: "words", text: "Checked your calendar." });
      d.s.fake.exit(ref, true);
      await Promise.all([p1, p2]);

      const beforeCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      expect(beforeCount).toBe(2);

      // Host batch continuation arrives later for the same interval: deduplicated cleanly!
      n += 1;
      ask(
        {
          at: contStart,
          quote: "calendar please",
          ref: `batch-cont-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-fast-cont",
          rootWakeStart: wakeStart,
          trigger: "continuation",
          turns: [1],
        },
        "watch",
        "continued its wake"
      );
      await d.receive();
      const afterCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      expect(afterCount).toBe(beforeCount);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("combined batch span holding both root wake and fast-verified continuation skips the already-sent continuation turn", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const wakeStart = new Date(Date.now() - 25_000).toISOString();
      const wakeEnd = new Date(Date.now() - 23_000).toISOString();
      const contStart = new Date(Date.now() - 19_000).toISOString();
      const contEnd = new Date(Date.now() - 17_000).toISOString();

      // Root wake lands via fast verify.
      const p1 = askLife(
        d.s.agentService,
        {
          key: "fast-root-combined",
          wakeStart,
          words: "Hey Life check my",
          wroteAt: wakeEnd,
        },
        () => {}
      );
      await settle();

      // Continuation also lands via fast verify with its own [contStart, contEnd] bounds.
      const p2 = askLife(
        d.s.agentService,
        {
          key: "fast-cont-combined",
          speechStart: contStart,
          wakeStart,
          words: "calendar please",
          wroteAt: contEnd,
        },
        () => {}
      );
      const ref = await d.toldMain(1);
      d.s.fake.hear(ref, { kind: "words", text: "Checked." });
      d.s.fake.exit(ref, true);
      await Promise.all([p1, p2]);

      const beforeCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      expect(beforeCount).toBe(2);

      // One combined batch span arrives containing both the root turn and the already-sent continuation turn.
      n += 1;
      ask(
        {
          at: wakeStart,
          quote: "Hey Life check my calendar please",
          ref: `batch-combined-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-combined",
          trigger: "wake",
          turns: [0, 1],
          turnsSaid: [
            { at: wakeStart, quote: "Hey Life check my" },
            { at: contStart, quote: "calendar please" },
          ],
          wakeStart,
        },
        "watch",
        "combined span"
      );
      await d.receive();
      const afterCount = d.s.agentService.db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is null"
        )
        .get()?.c;
      expect(afterCount).toBe(beforeCount);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  // A follow-up is an entry whose speech starts more than WAKE_TOLERANCE_MS after its wake: he spoke on after the
  // first send, with no second "Hey Life".
  const followUpCase = () => {
    const d = agentServiceOf();
    const wakeMs = Date.now() - 30_000;
    const at = (s: number) => new Date(wakeMs + s * 1000).toISOString();
    const send = (key: string, words: string, from: number, to: number) =>
      askLife(
        d.s.agentService,
        {
          key,
          speechStart: at(from),
          wakeStart: at(0),
          words,
          wroteAt: at(to),
        },
        () => {}
      );
    const live = () =>
      d.s.agentService.db
        .query<{ id: number; words: string }, []>(
          "select id, words from thread_entry where deleted_at is null order by id"
        )
        .all();
    return { at, d, live, send };
  };
  const pushesOff = () => {
    const phone = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    onTestFinished(() => {
      phone.mockRestore();
      heyLife.mockRestore();
    });
    return heyLife;
  };

  test("a follow-up of a wake already sent opens its own entry, once however often it is sent again", async () => {
    const heyLife = pushesOff();
    const { at, d, live, send } = followUpCase();
    void send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    void send("follow", "and move the dentist", 8, 10);
    await settle();
    expect(live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
      "and move the dentist",
    ]);
    // Both states go to the one wake's Live Activity.
    expect(heyLife.mock.calls.map(([state]) => wakeOf(state))).toEqual([
      at(0),
      at(0),
    ]);
    const { db } = d.s.agentService;
    const [first, second] = live();
    // A cancel names the wake alone: it finds the first send. A follow-up is found by its own start.
    expect(wakeEntryOf(db, at(0), at(12))).toBe(first?.id);
    expect(wakeEntryOf(db, at(0), at(10), at(8))).toBe(second?.id);
    expect(wakeEntryOf(db, at(0), at(16), at(14))).toBeUndefined();
    const again = await send("follow-again", "and move the dentist", 8, 10);
    expect(again).toMatchObject({ code: "wake_already_asked" });
    expect(live()).toHaveLength(2);
  });

  test("a first send whose audio starts up to the wake tolerance late is no follow-up", async () => {
    pushesOff();
    const { live, send } = followUpCase();
    void send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    expect(await send("tap", "check my calendar", 1, 3)).toMatchObject({
      code: "wake_already_asked",
    });
    expect(live()).toHaveLength(1);
  });

  test("what he said between two sends is not taken as sent", async () => {
    pushesOff();
    const { at, d, live, send } = followUpCase();
    void send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    void send("follow", "and move the dentist", 12, 14);
    await settle();
    const { db } = d.s.agentService;
    const [first, second] = live();
    expect(tappedEntryHolding(db, { saidAt: at(2) })?.id).toBe(first?.id);
    expect(tappedEntryHolding(db, { saidAt: at(13) })?.id).toBe(second?.id);
    expect(tappedEntryHolding(db, { saidAt: at(7) })).toBeUndefined();
    expect(
      tappedEntryHolding(db, { saidAt: at(0), wakeStart: at(0) })?.id
    ).toBe(first?.id);
  });

  /**
   * The recording of the wake lands with two turns, `first` from the wake and `second` from 8 s, his last word `ended`
   * seconds after the wake: Life asks the part no send took. `firstEnd`: when the first turn ended, as the voice store
   * has it; null when the store does not have the turn.
   */
  const landRecording = async (
    c: ReturnType<typeof followUpCase>,
    ended: number,
    {
      first = "Hey Life check my calendar",
      firstEnd = 3.2,
      second = "and text Marc yes",
    }: { first?: string; firstEnd?: number | null; second?: string } = {}
  ) => {
    n += 1;
    const jobId = `job-both${n}`;
    if (firstEnd !== null) {
      const store = openStore();
      apply(
        store,
        pageFixture({
          turns: [
            {
              ...turnFixture(0, c.at(0), null, null, `conv_both${n}`),
              endAt: c.at(firstEnd),
              jobId,
            },
          ],
        })
      );
      store.close();
    }
    ask(
      { at: c.at(0), quote: `${first} ${second}`, ref: `${jobId}:0@x` },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_both${n}`,
        turns: [0, 1],
        turnsSaid: [
          { at: c.at(0), quote: first },
          { at: c.at(8), quote: second },
        ],
        wakeStart: c.at(0),
      },
      "watch",
      "heard its wake",
      Date.now(),
      { arrived: c.at(ended), ended: c.at(ended) }
    );
    await c.d.receive();
    await settle();
  };

  test("a follow-up that lands after the recording that holds it asks nothing again", async () => {
    pushesOff();
    const c = followUpCase();
    void c.send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    await landRecording(c, 10);
    const both = ["Hey Life check my calendar", "and text Marc yes"];
    expect(c.live().map((e) => e.words)).toEqual(both);
    // His phone's audio runs from the end of the first send to the quiet after his last word.
    for (const [from, to] of [
      [8, 10],
      [5, 12],
    ] as const) {
      expect(
        await c.send(`late-${from}`, "and text Marc yes", from, to)
      ).toMatchObject({ code: "wake_already_asked" });
    }
    expect(c.live().map((e) => e.words)).toEqual(both);
  });

  for (const [what, firstEnd] of [
    ["he spoke on past his tap", 6],
    ["he spoke on less than a second past it", 3.9],
    ["the voice store does not have that turn", null],
  ] as const) {
    test(`a follow-up is asked when the recording may have dropped its first words: ${what}`, async () => {
      pushesOff();
      const c = followUpCase();
      // He taps at 3 s and goes on with no pause: the recording's first turn holds both sides of the tap.
      void c.send("root", "Hey Life call Marc", 0, 3);
      await settle();
      await landRecording(c, 10, {
        first: "Hey Life call Marc but only after six",
        firstEnd,
        second: "and tell him why",
      });
      const late = "but only after six and tell him why";
      void c.send("late", late, 3, 12);
      await settle();
      expect(c.live().map((e) => e.words)).toEqual([
        "Hey Life call Marc",
        "and tell him why",
        late,
      ]);
    });
  }

  test("a recording that landed before any send holds the follow-up, however long its turns", async () => {
    pushesOff();
    const c = followUpCase();
    await landRecording(c, 10, { firstEnd: 6 });
    expect(await c.send("root", "Hey Life check my", 0, 3)).toMatchObject({
      code: "wake_already_asked",
    });
    expect(
      await c.send("late", "calendar and text Marc yes", 3, 12)
    ).toMatchObject({ code: "wake_already_asked" });
    expect(c.live()).toHaveLength(1);
  });

  test("a follow-up said after the recording's end is still asked", async () => {
    pushesOff();
    const c = followUpCase();
    void c.send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    await landRecording(c, 10);
    void c.send("next", "and call the bakery", 12, 16);
    await settle();
    expect(c.live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
      "and text Marc yes",
      "and call the bakery",
    ]);
  });

  test("a follow-up said before a later recording of its wake is still asked", async () => {
    pushesOff();
    const c = followUpCase();
    void c.send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    n += 1;
    ask(
      { at: c.at(18), quote: "and call the bakery", ref: `job-later${n}:0@x` },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_later${n}`,
        rootWakeStart: c.at(0),
        trigger: "continuation",
        turns: [0],
      },
      "watch",
      "continued its wake",
      Date.now(),
      { arrived: c.at(20), ended: c.at(20) }
    );
    await c.d.receive();
    await settle();
    void c.send("late", "and text Marc yes", 8, 10);
    await settle();
    expect(c.live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
      "and call the bakery",
      "and text Marc yes",
    ]);
  });

  test("a wake he cancelled refuses its racing follow-up", async () => {
    pushesOff();
    const { at, d, live, send } = followUpCase();
    await cancelMainSessionWake(d.s.agentService, at(0), at(5));
    expect(await send("follow", "and move the dentist", 8, 10)).toMatchObject({
      code: "wake_already_asked",
    });
    expect(live()).toHaveLength(0);
  });

  test("cancelling after the first send ran also refuses a racing follow-up", async () => {
    pushesOff();
    const { at, d, live, send } = followUpCase();
    void send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    await cancelMainSessionWake(d.s.agentService, at(0), at(9));
    expect(await send("follow", "and move the dentist", 8, 10)).toMatchObject({
      code: "wake_already_asked",
    });
    expect(live().map((e) => e.words)).toEqual(["Hey Life check my calendar"]);
  });

  // His × on what is still listening after a send (22 Dec 2026): only the rest goes, from the end of what he sent.
  test("dropping the rest leaves the request the recording already took running, and its words unasked", async () => {
    pushesOff();
    const c = followUpCase();
    const { db } = c.d.s.agentService;
    // The recording lands and is asked while his phone still listens; his tap is told so.
    await landRecording(c, 4, { second: "" });
    const [asked] = c.live();
    const refused = await c.send("tap", "Hey Life check my calendar", 0, 5);
    expect(refused).toMatchObject({
      code: "wake_already_asked",
      entry: asked?.id,
    });
    await cancelMainSessionWake(c.d.s.agentService, c.at(0), c.at(12), c.at(5));
    // The Live Activity stays on the request that runs.
    expect(
      liveActivityRowsOf(db, "live_activity:").map((r) => r.value)
    ).toContain(
      JSON.stringify({ ask: { wakeStart: c.at(0) }, entry: asked?.id })
    );
    const running = await c.d.toldMain(1);
    // The next recording holds words from before his ×: they are not asked.
    n += 1;
    ask(
      { at: c.at(8), quote: "uh never mind", ref: `job-rest${n}:0@x` },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "high",
        conversation: `conv_rest${n}`,
        rootWakeStart: c.at(0),
        trigger: "continuation",
        turns: [0],
      },
      "watch",
      "continued its wake",
      Date.now(),
      { arrived: c.at(13), ended: c.at(10) }
    );
    await c.d.receive();
    await settle();
    expect(c.live().map((e) => e.id)).toEqual([asked?.id ?? 0]);
    // His request still gets its answer.
    c.d.s.fake.hear(running, { kind: "words", text: "Your calendar is free." });
    c.d.s.fake.exit(running, true);
    await settle();
    expect(
      db
        .query<{ answer: string | null }, [number]>(
          "select answer from thread_entry where id = ?"
        )
        .get(asked?.id ?? 0)?.answer
    ).toBe("Your calendar is free.");
  });

  test("a recording that starts inside what he sent is asked without the words he dropped", async () => {
    pushesOff();
    const c = followUpCase();
    await landRecording(c, 4, { second: "" });
    // The recording took the wake first, so no entry holds his send of 0 to 9 s.
    expect(
      await c.send("tap", "Hey Life check my calendar and text Marc", 0, 9)
    ).toMatchObject({ code: "wake_already_asked" });
    await cancelMainSessionWake(c.d.s.agentService, c.at(0), c.at(14), c.at(9));
    const landNext = async (turns: [number, string][], wake?: number) => {
      n += 1;
      ask(
        {
          at: c.at(turns[0]?.[0] ?? 0),
          quote: turns.map(([, quote]) => quote).join(" "),
          ref: `job-next${n}:0@x`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: `conv_next${n}`,
          ...(wake === undefined
            ? { rootWakeStart: c.at(0), trigger: "continuation" }
            : { wakeStart: c.at(wake) }),
          turns: turns.map((_, i) => i),
          turnsSaid: turns.map(([at, quote]) => ({ at: c.at(at), quote })),
        },
        "watch",
        "continued its wake",
        Date.now(),
        { arrived: c.at(16), ended: c.at(15) }
      );
      await c.d.receive();
      await settle();
    };
    await landNext([
      [6, "and text Marc"],
      [11, "no, forget the bakery"],
    ]);
    expect(c.live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar ",
      "and text Marc",
    ]);
    // What he said after his × is his again.
    await landNext([
      [7, "and the notary"],
      [10, "or the florist"],
      [14.5, "and my mother"],
    ]);
    expect(c.live().at(-1)?.words).toBe("and the notary and my mother");
    // A new "Hey Life" keeps the turn it is in, begun before his ×.
    await landNext(
      [
        [13, "right, Hey Life"],
        [16, "book the train"],
      ],
      15
    );
    expect(c.live().at(-1)?.words).toBe("right, Hey Life book the train");
  });

  test("dropping the rest after a send refuses its late follow-up and its recording, not a later one", async () => {
    pushesOff();
    const c = followUpCase();
    const { db } = c.d.s.agentService;
    const tombstones = () =>
      db
        .query<{ c: number }, []>(
          "select count(*) as c from thread_entry where deleted_at is not null"
        )
        .get()?.c;
    void c.send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    // Sent again after a lost reply, as his phone does on reconnect: one mark.
    for (let i = 0; i < 2; i += 1) {
      await cancelMainSessionWake(
        c.d.s.agentService,
        c.at(0),
        c.at(12),
        c.at(3)
      );
    }
    expect(tombstones()).toBe(1);
    for (const from of [3, 8]) {
      expect(
        await c.send(`late-${from}`, "and text Marc yes", from, 11)
      ).toMatchObject({ code: "wake_already_asked" });
    }
    await landRecording(c, 10);
    expect(c.live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
    ]);
    void c.send("next", "and call the bakery", 14, 16);
    await settle();
    expect(c.live()).toHaveLength(2);
  });

  test("the rest dropped offline reaches Life before the send it followed, which still runs", async () => {
    pushesOff();
    const c = followUpCase();
    // He sent within the wake's own second: the mark must still never read as the wake cancelled.
    await cancelMainSessionWake(
      c.d.s.agentService,
      c.at(0),
      c.at(12),
      c.at(0.8)
    );
    void c.send("root", "Hey Life check my calendar", 0, 0.8);
    await settle();
    await landRecording(c, 10);
    expect(c.live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
    ]);
  });

  test("dropping the rest never stops a follow-up he already sent", async () => {
    pushesOff();
    const c = followUpCase();
    void c.send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    void c.send("follow", "and move the dentist", 8, 10);
    await settle();
    await cancelMainSessionWake(c.d.s.agentService, c.at(0), c.at(14), c.at(8));
    await settle();
    expect(c.live()).toHaveLength(2);
    expect(isAsking(c.d.s.agentService, "follow")).toBe(true);
  });

  test("a deleted follow-up stays a follow-up: it never reads as the wake cancelled", async () => {
    pushesOff();
    const { at, d, live, send } = followUpCase();
    void send("root", "Hey Life check my calendar", 0, 3);
    await settle();
    void send("follow", "and move the dentist", 8, 10);
    await settle();
    const { db } = d.s.agentService;
    const [first, second] = live();
    blankThreadEntries(db, [second?.id ?? 0], [], at(11));
    expect(
      tappedEntryHolding(db, { saidAt: at(0), wakeStart: at(0) })
    ).toMatchObject({ id: first?.id, isCancelled: false });
    expect(tappedEntryHolding(db, { saidAt: at(9) })).toMatchObject({
      id: second?.id,
      isCancelled: true,
    });
    void send("next", "and call the bakery", 14, 16);
    await settle();
    expect(live().map((e) => e.words)).toEqual([
      "Hey Life check my calendar",
      "and call the bakery",
    ]);
  });

  // 29 Dec 2026: his × on a false alarm, tapped as he said the next "Hey Life", dropped that ask too.
  test("a × drops the asks his phone knew of, never the Hey Life he was still saying", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const base = Date.now() - 120_000;
      const at = (s: number) => new Date(base + s * 1000).toISOString();
      await cancelMainSessionWake(d.s.agentService, at(0), at(80));
      const said = (
        quote: string,
        start: number,
        wake: number,
        next?: string
      ) => {
        n += 1;
        ask(
          { at: at(start), quote, ref: `cross-${n}` },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "high",
            conversation: "conv-cross",
            turns: [n],
            wakeStart: at(wake),
            ...(next !== undefined && {
              turnsSaid: [
                { at: at(start), quote },
                { at: at(start + 4), quote: next },
              ],
            }),
          },
          "watch",
          "heard its wake",
          undefined,
          { arrived: at(start + 8), ended: at(start + 6) }
        );
      };
      said("Hey Life, the one he closed", 70, 70);
      said("Hey Life, water the plants", 79, 79.4, "and feed the cat");
      await d.receive();
      await flush();
      expect(d.s.fake.said).toHaveLength(1);
      expect(JSON.stringify(d.s.fake.said)).toContain("water the plants");
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("continuation of a cancelled wake (rootWakeStart) and pre-wake-start turns without wakeStart are both dropped", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    try {
      const base = Date.now() - 60_000;
      const at = (s: number) => new Date(base + s * 1000).toISOString();
      await cancelMainSessionWake(d.s.agentService, at(0), at(5));

      // 1) A diarized turn that began 2 s before wakeStart with no matched wakeStart mark overlaps [0, 5] via timing.ended.
      n += 1;
      ask(
        {
          at: at(-2),
          quote: "Also um hey life ignore this cancelled one",
          ref: `pre-wake-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-pre-wake",
          turns: [0],
        },
        "watch",
        "heard its wake",
        undefined,
        { arrived: at(8), ended: at(4) }
      );

      // 2) A continuation of the cancelled wake carries rootWakeStart and starts after cancelAt.
      n += 1;
      ask(
        {
          at: at(8),
          quote: "and another sentence after cancelling",
          ref: `cont-after-cancel-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-pre-wake",
          rootWakeStart: at(0),
          trigger: "continuation",
          turns: [1],
        },
        "watch",
        "continued its wake",
        undefined,
        { arrived: at(12), ended: at(11) }
      );

      await d.receive();
      await flush();
      expect(d.s.fake.said).toHaveLength(0);
      const visible = d.s.agentService.db
        .query<{ id: number }, []>(
          "select id from thread_entry where deleted_at is null"
        )
        .all();
      expect(visible).toHaveLength(0);
    } finally {
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("fast intent screening dismisses spoken-cancelled and no-request wakes quietly on both batch and live paths without running a turn", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    const screen = spyOn(heyLifeRequestEndModule, "readHeyLifeRequestEnd");
    try {
      const base = Date.now() - 60_000;
      const at = (s: number) => new Date(base + s * 1000).toISOString();

      // 1) Batch spoken cancel writes a visible quiet wake_dismissed entry with wake_start and blocks continuations.
      screen.mockResolvedValueOnce({ intent: "cancelled", last: null });
      n += 1;
      const batchCancelId = ask(
        {
          at: at(0),
          quote: "Hey Life use fast mode, actually skip that never mind",
          ref: `batch-cancel-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-batch-cancel",
          turns: [0],
          wakeStart: at(0),
        },
        "watch",
        "heard its wake",
        undefined,
        { arrived: at(7), ended: at(6) }
      );
      await d.receive();
      await flush();
      expect(d.s.fake.said).toHaveLength(0);
      expect(pushes).not.toHaveBeenCalled();
      expect(d.entryOf(batchCancelId.id)).toMatchObject({
        error: SPOKEN_CANCELLED,
        words: "",
      });
      // Continuation of that dismissed batch wake is dropped too.
      n += 1;
      ask(
        {
          at: at(9),
          quote: "extra words after cancelled wake",
          ref: `batch-cancel-cont-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-batch-cancel",
          rootWakeStart: at(0),
          trigger: "continuation",
          turns: [1],
        },
        "watch",
        "continued its wake",
        undefined,
        { arrived: at(12), ended: at(11) }
      );
      await d.receive();
      await flush();
      expect(d.s.fake.said).toHaveLength(0);

      // 2) Live verified wake with no_request returns wake_dismissed both on initial call and on key retry.
      screen.mockResolvedValueOnce({ intent: "no_request", last: null });
      const liveKey = "live-no-request-key";
      const liveAnswer = await askLife(
        d.s.agentService,
        {
          key: liveKey,
          speechStart: at(20),
          wakeStart: at(20),
          words: "like hey life stuff wouldn't work anymore",
          wroteAt: at(24),
        },
        () => undefined
      );
      expect(liveAnswer).toMatchObject({
        code: "wake_dismissed",
        kind: "error",
        what: SPOKEN_NO_REQUEST,
      });
      // Retrying the same key replays wake_dismissed instead of "this key asked other words".
      const retried = await askLife(
        d.s.agentService,
        {
          key: liveKey,
          speechStart: at(20),
          wakeStart: at(20),
          words: "like hey life stuff wouldn't work anymore",
          wroteAt: at(24),
        },
        () => undefined
      );
      expect(retried).toEqual(liveAnswer);
      expect(d.s.fake.said).toHaveLength(0);

      // 3) Live spoken_cancelled cancelMainSessionWake creates a visible quiet entry and blocks batch pickup.
      await cancelMainSessionWake(
        d.s.agentService,
        at(40),
        at(44),
        undefined,
        "spoken_cancelled"
      );
      const spokenRow = d.s.agentService.db
        .query<{ error: string; kind: string; words: string }, [string]>(
          "select error, kind, words from thread_entry where wake_start = ? and deleted_at is null"
        )
        .get(at(40));
      expect(spokenRow).toEqual({
        error: SPOKEN_CANCELLED,
        kind: "wake_dismissed",
        words: "",
      });
      n += 1;
      ask(
        {
          at: at(40),
          quote: "Hey Life set a timer, oh cancel that",
          ref: `spoken-cancel-batch-${n}`,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv-spoken-cancel",
          turns: [0],
          wakeStart: at(40),
        },
        "watch",
        "heard its wake"
      );
      await d.receive();
      await flush();
      expect(d.s.fake.said).toHaveLength(0);
    } finally {
      screen.mockRestore();
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("manual cancel landing while live intent screening is in flight blocks opening a turn even when screening says request", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    const gate = Promise.withResolvers<{ intent: "request"; last: number }>();
    const screen = spyOn(
      heyLifeRequestEndModule,
      "readHeyLifeRequestEnd"
    ).mockReturnValueOnce(gate.promise);
    try {
      const base = Date.now() - 30_000;
      const at = (s: number) => new Date(base + s * 1000).toISOString();
      const pendingAsk = askLife(
        d.s.agentService,
        {
          key: "racing-live-key",
          speechStart: at(0),
          wakeStart: at(0),
          words: "Hey Life check my schedule",
          wroteAt: at(3),
        },
        () => undefined
      );
      // Owner taps cancel while screening is still in flight.
      await cancelMainSessionWake(d.s.agentService, at(0), at(4));
      gate.resolve({ intent: "request", last: 1 });
      const answer = await pendingAsk;
      expect(answer).toMatchObject({
        code: "wake_already_asked",
        kind: "error",
      });
      expect(d.s.fake.said).toHaveLength(0);
    } finally {
      screen.mockRestore();
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });

  test("explicit manual Send tap (byTap: true) and already-closed wakes (closed: true) skip readHeyLifeRequestEnd while auto-sends still screen", async () => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const heyLife = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
    const screen = spyOn(
      heyLifeRequestEndModule,
      "readHeyLifeRequestEnd"
    ).mockResolvedValue({ intent: "no_request", last: null });
    try {
      const base = Date.now() - 45_000;
      const at = (s: number) => new Date(base + s * 1000).toISOString();
      // 1) Explicit manual Send tap (`byTap: true`) skips screening and runs directly.
      const tappedPending = askLife(
        d.s.agentService,
        {
          byTap: true,
          key: "manual-send-tap-key",
          speechStart: at(0),
          wakeStart: at(0),
          words: "Hey Life check my calendar",
          wroteAt: at(3),
        },
        () => undefined
      );
      const tapRef = await d.toldMain(1);
      d.s.fake.hear(tapRef, { kind: "words", text: "Checked." });
      d.s.fake.exit(tapRef, true);
      expect((await tappedPending).kind).toBe("reply");
      expect(screen).not.toHaveBeenCalled();

      // 2) Already-closed wake (`closed: true`) skips redundant screening too.
      const closedPending = askLife(
        d.s.agentService,
        {
          closed: true,
          key: "closed-wake-key",
          speechStart: at(10),
          wakeStart: at(10),
          words: "Hey Life remind me at noon",
          wroteAt: at(13),
        },
        () => undefined
      );
      const closedRef = await d.toldMain(2);
      d.s.fake.hear(closedRef, { kind: "words", text: "Reminded." });
      d.s.fake.exit(closedRef, true);
      expect((await closedPending).kind).toBe("reply");
      expect(screen).not.toHaveBeenCalled();

      // 3) Unclosed auto-send without byTap STILL runs readHeyLifeRequestEnd and respects dismissal.
      const autoRes = await askLife(
        d.s.agentService,
        {
          key: "auto-send-screened-key",
          speechStart: at(20),
          wakeStart: at(20),
          words: "Hey Life random background talk",
          wroteAt: at(23),
        },
        () => undefined
      );
      expect(autoRes).toMatchObject({ code: "wake_dismissed", kind: "error" });
      expect(screen).toHaveBeenCalledTimes(1);
    } finally {
      screen.mockRestore();
      pushes.mockRestore();
      heyLife.mockRestore();
    }
  });
});
