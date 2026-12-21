import {
  afterEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import { z } from "zod";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { askTimingOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import * as lifeLog from "../../core/log";
import { setSettings } from "../../core/settings";
import { ask, readAskForRef } from "../../host/owner-requests/asks";
import { spokenProblemsOf } from "../../host/status/spoken-health";
import { hear } from "../../host/watcher/hear-wake-words";
import { readFetch } from "../../memory/reads/words";
import { time } from "../../memory/time/zone-store";
import { apply } from "../../sources/voice-server/voice-server-feed";
import * as push from "../../sources/voice-server/voice-server-push";
import { turnRef } from "../../sources/voice-server/voice-turns";
import {
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { tickIfOn } from "../agent-service-cycle";
import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import {
  settleSpokenAsks as settle,
  spokenAgentServiceOf as agentServiceOf,
  spokenAskFixture as spoken,
} from "../test-support/spoken-asks-harness";
import { seeding } from "../test-support/test-agent-service";
import {
  AMBIGUOUS_TIMING,
  TRANSCRIPT_UNAVAILABLE,
} from "./spoken-and-told-ask-intake";
import { readSpokenEvidence } from "./spoken-evidence";
import { startThreadPushRetries, threadPushIdOf } from "./thread-pushes";

afterEach(() => setSettings({ agentService: null }));

let n = 1000;

const pressAsk = (ref: string, after: Record<string, unknown>, now: number) =>
  ask(
    { at: new Date(now).toISOString(), quote: "", ref },
    { agent: AGENT_SERVICE_ID, trigger: "press", ...after },
    "watch",
    ref,
    now
  ).id;

describe("press-only failure asks reach spoken intake without conversation or to", (): void => {
  test("delayed-empty-press: silence gets a timed answer, ambiguous and unavailable speech still fail without a model turn", async (): Promise<void> => {
    const d = agentServiceOf();
    const pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
    const now = clock().getTime();
    try {
      const delay = 180_000;
      const pressedAt = now - delay;
      const when = time(new Date(pressedAt).toISOString());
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
      expect(d.s.fake.said).toHaveLength(0);
      await d.receive();
      expect(d.entryOf(silentId)?.error).toBeNull();
      expect(d.entryOf(silentId)).toMatchObject({
        answer: `I couldn’t find a new request just before your Pendant press at ${when}.`,
        words: "",
      });
      expect(d.entryOf(ambigId)?.error).toBe(AMBIGUOUS_TIMING);
      expect(d.entryOf(unavailId)?.error).toBe(TRANSCRIPT_UNAVAILABLE);
      expect(pushes.mock.calls.map(([p]) => p.kind)).toStrictEqual([
        "thread.answered",
        "thread.failed",
        "thread.failed",
      ]);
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
    const heyLife = spyOn(push, "notifyHeyLife").mockResolvedValue(true);
    const store = voiceStore();
    const at = new Date(Date.now() - 2 * HOUR).toISOString();
    n += 1;
    const job = `wake-${n}`;
    const words = `${greeting} Life, water plant ${n}`;
    let available = true;
    const server = voiceServer({
      [`/transcription-jobs/${job}/transcript`]: () =>
        available ? { turns: [{ speakerId: null, text: words }] } : null,
    });
    const feed = (who: "owner" | "other" | null = "owner", elapsed = 0) => {
      const turn = turnFixture(0, at, who, who, "c1", who === "owner");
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
      openRecording() {
        const recording = voiceStore();
        apply(
          recording,
          pageFixture({
            turns: [
              {
                ...turnFixture(0, at, "owner", "owner", "c1", true),
                jobId: job,
              },
            ],
          }),
          at
        );
        return recording;
      },
      feed,
      ledger,
      entry,
      run,
      finish,
      words,
      online(value: boolean) {
        available = value;
      },
      [Symbol.dispose]() {
        pushes.mockRestore();
        heyLife.mockRestore();
        server.close();
        store.db.close();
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
    await c.feed(null, 39_999);
    expect(c.ledger()).toBeUndefined();
    await c.feed(null, 40_000);
    expect(c.ledger()?.instruction?.quote).toBe("");
    await c.run();
    await settle();
    expect(c.entry()?.error).toContain("verify your voice");
    const ref = c.ledger()?.instruction?.ref ?? "";
    expect(
      readSpokenEvidence(c.s.agentService.db, "c1", [ref]).get(ref)
    ).toContain("speaker unverified");
    await c.feed("owner", 52_000);
    await c.run();
    expect(c.s.fake.said).toHaveLength(0);
    expect(c.pushes).toHaveBeenCalledTimes(1);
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

  test("a wake steered into a running turn groups with the shared reply instead of writing filler text", async () => {
    using c = chain();
    spoken();
    await c.run();
    await c.toldMain(1);
    await c.feed();
    await c.run();
    await c.finish();
    expect(c.s.fake.steered).toHaveLength(1);
    expectOutcome(c, "");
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
    expect(c.heyLife.mock.calls.map(([state]) => state)).toEqual([
      {
        asked: "hey Life, do you hear me?",
        phase: { answering: { entry } },
        wakeStart: "2026-10-19T10:00:00.000Z",
      },
      {
        asked: "hey Life, do you hear me?",
        phase: { answered: { entry, firstLine: "Watered." } },
        wakeStart: "2026-10-19T10:00:00.000Z",
      },
    ]);
  });

  test("hey-life-final-pushed: a marked wake's Live Activity is owed its final state like the outcome's push, retried until the voice server takes it", async () => {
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
    // The voice server didn't take the final state: the outcome stays owed.
    expect(readUnsentThreadPushes(db)).toHaveLength(1);
    c.heyLife.mockClear();
    c.heyLife.mockResolvedValue(true);
    const [owed] = readUnsentThreadPushes(db);
    setSystemTime(new Date(Date.parse(owed?.nextAt ?? "") + 1));
    try {
      startThreadPushRetries(db);
      await settle();
    } finally {
      setSystemTime();
    }
    expect(
      c.heyLife.mock.calls.map(([state]) => Object.keys(state.phase))
    ).toEqual([["answered"]]);
    expect(readUnsentThreadPushes(db)).toEqual([]);
    // His alert went the first time: the retry never sends it again.
    expect(c.pushes.mock.calls.map(([p]) => p.kind)).toEqual([
      "thread.answered",
    ]);
  });
});
