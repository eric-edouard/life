import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import { SECOND } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { LEDGER } from "../../../../memory/store/memory-paths";
import { isSpokenOrForwardedOwnerAsk } from "../../../../records/ledger-entry";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import { apply } from "../../../../voice-server/voice-server-feed";
import { turnRef } from "../../../../voice-server/voice-turns";
import { ask, readAskForRef } from "../../../acts/asks";
import type { Pending } from "../hearing-queue";
import { hear } from "./hear-wake-words";
import { endSilentMarkedWakes } from "./marked-wake-ends";

// A wake his phone marked ("On it") that the hearing made no ask of ends as an ask with no words and its reason, once.
// Made-up people and words.

afterEach(() => rmSync(LEDGER, { force: true }));

const NONE: null = null;
let n = 0;
const T0 = Date.now() - 10 * 60 * SECOND;
const iso = (s: number) => new Date(T0 + s * SECOND).toISOString();
/** Long after every wait of the hearing. */
const LATER = T0 + 5 * 60 * SECOND;

/** One recording with a matched wake at 10 s, in `state`, holding `turns` (`who`: whose; all in one conversation). */
const marked = (
  state: string,
  turns: ("me" | "other" | "unknown")[] = [],
  wake = true
) => {
  n += 1;
  const job = `job-mw-${n}`;
  const conv = `c-mw-${n}`;
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: turns.length > 0 ? [conversation(conv)] : [],
      jobs: [
        {
          captureEnd: iso(20),
          captureStart: iso(0),
          endedOnSilence: true,
          id: job,
          state,
          wakeRange: wake ? { end: iso(11), start: iso(10) } : NONE,
        },
      ],
      turns: turns.map((who, i) => ({
        ...fed(
          i,
          iso(10 + i * 3),
          who === "other" ? "p-ana" : who === "me" ? "p-me" : NONE,
          who === "other" ? "Ana" : who === "me" ? "Me" : NONE,
          conv,
          who === "me"
        ),
        endAt: iso(12 + i * 3),
        jobId: job,
      })),
    }),
    iso(15)
  );
  return { conv, job, store };
};

const linesOf = (ref: string) => {
  const id = readAskForRef(ref)?.id;
  return id === undefined || !existsSync(LEDGER)
    ? 0
    : readFileSync(LEDGER, "utf-8")
        .split("\n")
        .filter((l) => l.includes(id)).length;
};

test("case marked-wake-words-failed: a marked recording whose words failed ends as wordsFailed: one wordless ask the intake reads, once across passes", () => {
  const { job, store } = marked("failed");
  endSilentMarkedWakes(store, new Map(), LATER);
  endSilentMarkedWakes(store, new Map(), LATER + SECOND);
  const a = readAskForRef(`wake:${job}`);
  expect(a?.after).toMatchObject({
    agent: AGENT_SERVICE_ID,
    markedWakeEnd: "wordsFailed",
    wakeStart: iso(10),
  });
  expect(a?.instruction).toMatchObject({ at: iso(10), quote: "" });
  expect(a?.timing?.ended).toBe(iso(11));
  expect(a && isSpokenOrForwardedOwnerAsk(a)).toBe(true);
  expect(linesOf(`wake:${job}`)).toBe(1);
});

test("case marked-wake-not-you: someone else's voice on a marked wake ends as notYou, and its ask holds none of their words or their name", () => {
  const { job, store } = marked("completed", ["other"]);
  endSilentMarkedWakes(store, new Map(), LATER);
  const a = readAskForRef(`wake:${job}`);
  expect(a?.after.markedWakeEnd).toBe("notYou");
  expect(a?.instruction?.quote).toBe("");
  expect(JSON.stringify(a)).not.toMatch(/Ana|p-ana|c-mw/u);
});

// Live shape of 20 Dec 2026: a guest's "Hey Life" under his phone's mark, her turns unidentified (no person, not the
// owner), no ask came of it and the bubble vanished. Synthetic replay.
test("case marked-wake-voice-unknown: unidentified voices under a mark with no ask end as voiceUnknown, once, with no words", () => {
  const { job, store } = marked("completed", ["unknown", "unknown"]);
  endSilentMarkedWakes(store, new Map(), LATER);
  endSilentMarkedWakes(store, new Map(), LATER + SECOND);
  const a = readAskForRef(`wake:${job}`);
  expect(a?.after.markedWakeEnd).toBe("voiceUnknown");
  expect(a?.instruction?.quote).toBe("");
  expect(linesOf(`wake:${job}`)).toBe(1);
});

test("the voice at the wake decides: a named other there is notYou, his own is noRequest, whoever spoke after", () => {
  const other = marked("completed", ["other", "unknown"]);
  endSilentMarkedWakes(other.store, new Map(), LATER);
  expect(readAskForRef(`wake:${other.job}`)?.after.markedWakeEnd).toBe(
    "notYou"
  );
  const his = marked("completed", ["me", "unknown"]);
  endSilentMarkedWakes(his.store, new Map(), LATER);
  expect(readAskForRef(`wake:${his.job}`)?.after.markedWakeEnd).toBe(
    "noRequest"
  );
});

test("case marked-wake-no-request: his voice on a marked wake that the hearing made no ask of ends as noRequest", () => {
  const { job, store } = marked("completed", ["me"]);
  endSilentMarkedWakes(store, new Map(), LATER);
  const a = readAskForRef(`wake:${job}`);
  expect(a?.after.markedWakeEnd).toBe("noRequest");
  expect(a?.after.turnRefs).toEqual([turnRef(job, 0, iso(10))]);
});

test("nothing ends while the recording is unsettled, its conversation is still being heard, or an ask already covers it", () => {
  const queued = marked("submitted", ["me"]);
  endSilentMarkedWakes(queued.store, new Map(), LATER);
  expect(readAskForRef(`wake:${queued.job}`)).toBeUndefined();

  const early = marked("completed", ["me"]);
  endSilentMarkedWakes(early.store, new Map(), T0 + 20 * SECOND);
  expect(readAskForRef(`wake:${early.job}`)).toBeUndefined();

  const heard = marked("completed", ["me"]);
  const pending: Pending = new Map([
    [heard.conv, { at: LATER, from: iso(10), tries: 0 }],
  ]);
  endSilentMarkedWakes(heard.store, pending, LATER);
  expect(readAskForRef(`wake:${heard.job}`)).toBeUndefined();

  const asked = marked("completed", ["me"]);
  ask(
    {
      at: iso(10),
      quote: "hey Life, water the fern",
      ref: turnRef(asked.job, 0, iso(10)),
    },
    { agent: AGENT_SERVICE_ID, confidence: "high", conversation: asked.conv },
    "watch",
    "heard its wake",
    LATER
  );
  endSilentMarkedWakes(asked.store, new Map(), LATER);
  expect(readAskForRef(`wake:${asked.job}`)).toBeUndefined();
});

test("a failed recording an ask already covers ends nothing: coverage is checked before its words failing", () => {
  const { conv, job, store } = marked("failed", ["me"]);
  ask(
    {
      at: iso(10),
      quote: "hey Life, water the fern",
      ref: turnRef(job, 0, iso(10)),
    },
    { agent: AGENT_SERVICE_ID, confidence: "high", conversation: conv },
    "watch",
    "heard its wake",
    LATER
  );
  endSilentMarkedWakes(store, new Map(), LATER);
  expect(readAskForRef(`wake:${job}`)).toBeUndefined();
});

test("a marked recording older than the last hour ends nothing (an outage or a new install)", () => {
  const { job, store } = marked("failed");
  endSilentMarkedWakes(store, new Map(), T0 + 2 * 60 * 60 * SECOND);
  expect(readAskForRef(`wake:${job}`)).toBeUndefined();
});

test("an unmarked recording stays silent as today, whatever happened to it", () => {
  const { job, store } = marked("failed", ["other"], false);
  endSilentMarkedWakes(store, new Map(), LATER);
  expect(readAskForRef(`wake:${job}`)).toBeUndefined();
});

// Through the hearing: the words it heard are someone else's "hey Life", or his greeting with a misheard name. The hearing
// asks nothing; the pass then ends each wake, never with the words.
test("after the hearing drops a marked wake (another voice, a misheard name), the pass ends it without their words", async () => {
  const other = marked("completed", ["other"]);
  const mine = marked("completed", ["me"]);
  const guest = marked("completed", ["unknown"]);
  const server = voiceServer({
    [`/transcription-jobs/${other.job}/transcript`]: () => ({
      turns: [{ speakerId: "p-ana", text: "Hey Life, buy the red car" }],
    }),
    [`/transcription-jobs/${guest.job}/transcript`]: () => ({
      turns: [{ speakerId: NONE, text: "Hey Lie, what's on tonight" }],
    }),
    [`/transcription-jobs/${mine.job}/transcript`]: () => ({
      turns: [{ speakerId: "p-me", text: "Hey Lyft, call the plumber" }],
    }),
  });
  try {
    for (const c of [other, mine, guest]) {
      const out = await hear(c.store, c.conv, iso(0), LATER);
      expect(out.heard).toBe(true);
      expect(readAskForRef(turnRef(c.job, 0, iso(10)))).toBeUndefined();
      endSilentMarkedWakes(c.store, new Map(), LATER);
    }
  } finally {
    server.close();
  }
  const ended = readAskForRef(`wake:${other.job}`);
  expect(ended?.after.markedWakeEnd).toBe("notYou");
  expect(JSON.stringify(ended)).not.toMatch(/red car|Ana/u);
  expect(readAskForRef(`wake:${mine.job}`)?.after.markedWakeEnd).toBe(
    "noRequest"
  );
  const guestEnd = readAskForRef(`wake:${guest.job}`);
  expect(guestEnd?.after.markedWakeEnd).toBe("voiceUnknown");
  expect(JSON.stringify(guestEnd)).not.toMatch(/on tonight/u);
});

test("a guest turn before an unidentified wake is never stored as wakeTurnRef", () => {
  n += 1;
  const job = `job-guest-first-${n}`;
  const conv = `c-guest-first-${n}`;
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation(conv)],
      jobs: [
        {
          captureEnd: iso(20),
          captureStart: iso(0),
          endedOnSilence: true,
          id: job,
          state: "completed",
          wakeRange: { end: iso(12), start: iso(10) },
        },
      ],
      turns: [
        // Turn 0: guest speaking BEFORE the wake at 10 s.
        {
          ...fed(0, iso(0), "p-ana", "Ana", conv, false),
          endAt: iso(5),
          jobId: job,
        },
        // Turn 1: unidentified speaker AT the wake at 10 s.
        {
          ...fed(1, iso(10), NONE, NONE, conv, false),
          endAt: iso(14),
          jobId: job,
        },
      ],
    }),
    iso(15)
  );
  endSilentMarkedWakes(store, new Map(), LATER);
  const a = readAskForRef(`wake:${job}`);
  expect(a?.after.markedWakeEnd).toBe("voiceUnknown");
  expect(a?.after.wakeTurnRef).toBe(turnRef(job, 1, iso(10)));
  expect(a?.after.turnRefs).toEqual([
    turnRef(job, 0, iso(0)),
    turnRef(job, 1, iso(10)),
  ]);
});

test("a completed settled/accelerated wake with named turns ends after the 15 s join gap instead of waiting 70 s, while empty turns, unknown voices, and open jobs keep waiting", () => {
  // Wake 10..11 s, named owner turn 10..12 s, seen at 15 s, endedOnSilence=true -> settles at max(11+15, 12+15, 15+5) = 27 s.
  const named = marked("completed", ["me"]);
  endSilentMarkedWakes(named.store, new Map(), T0 + 26 * SECOND);
  expect(readAskForRef(`wake:${named.job}`)).toBeUndefined();
  endSilentMarkedWakes(named.store, new Map(), T0 + 27 * SECOND);
  expect(readAskForRef(`wake:${named.job}`)?.after.markedWakeEnd).toBe(
    "noRequest"
  );

  // Unknown speaker keeps waiting for full MIN + MARGIN_MS past turn end (12 + 60 + 10 = 82 s) and NAMING_MS + MARGIN_MS past seen.
  const unknown = marked("completed", ["unknown"]);
  endSilentMarkedWakes(unknown.store, new Map(), T0 + 50 * SECOND);
  expect(readAskForRef(`wake:${unknown.job}`)).toBeUndefined();
  endSilentMarkedWakes(unknown.store, new Map(), T0 + 83 * SECOND);
  expect(readAskForRef(`wake:${unknown.job}`)?.after.markedWakeEnd).toBe(
    "voiceUnknown"
  );

  // Empty turns (delayed transcript) keeps waiting past wake_end + 60 s + 10 s (81 s).
  const empty = marked("completed", []);
  endSilentMarkedWakes(empty.store, new Map(), T0 + 50 * SECOND);
  expect(readAskForRef(`wake:${empty.job}`)).toBeUndefined();
  endSilentMarkedWakes(empty.store, new Map(), T0 + 82 * SECOND);
  expect(readAskForRef(`wake:${empty.job}`)?.after.markedWakeEnd).toBe(
    "noRequest"
  );

  // Open (non-silence, non-accelerated >= 60 s) job keeps waiting 70 s even with named turns.
  n += 1;
  const openJob = `job-open-long-${n}`;
  const openConv = `c-open-long-${n}`;
  const openStore = voiceStore();
  apply(
    openStore,
    pageFixture({
      conversations: [conversation(openConv)],
      jobs: [
        {
          captureEnd: iso(75),
          captureStart: iso(0),
          endedOnSilence: false,
          id: openJob,
          state: "completed",
          wakeRange: { end: iso(11), start: iso(10) },
        },
      ],
      turns: [
        {
          ...fed(0, iso(10), "p-me", "Me", openConv, true),
          endAt: iso(12),
          jobId: openJob,
        },
      ],
    }),
    iso(15)
  );
  endSilentMarkedWakes(openStore, new Map(), T0 + 40 * SECOND);
  expect(readAskForRef(`wake:${openJob}`)).toBeUndefined();
  endSilentMarkedWakes(openStore, new Map(), T0 + 83 * SECOND);
  expect(readAskForRef(`wake:${openJob}`)?.after.markedWakeEnd).toBe(
    "noRequest"
  );
});
