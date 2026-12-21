import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { DAY, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { LEDGER } from "../../memory/store/memory-paths";
import type { LedgerEntry } from "../../records/ledger-entry";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../sources/voice-server/voice-store";
import { turnRef } from "../../sources/voice-server/voice-turns";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../../test-data/store-fixtures";
import {
  encodeStoredFailure,
  PROVIDER_FAILURE,
  RUN_FAILURE,
} from "../../wire/main-session-wire";
import { ask } from "../owner-requests/asks";
import {
  missedWakeTurnsOf,
  readHeyLifeReadiness,
  wakeCountsOf,
} from "./hey-life-readiness";

const NOW = Date.parse("2026-12-21T14:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let seq = 0;
const makeAsk = (
  ref: string,
  at: string,
  after: LedgerEntry["after"],
  why: string,
  quote = ""
): LedgerEntry => {
  seq += 1;
  return {
    after: { agent: AGENT_SERVICE_ID, ...after },
    at,
    id: `entry_${seq.toString(16).padStart(12, "0")}`,
    instruction: { at, quote, ref },
    kind: "ask",
    result: "ok",
    schemaVersion: 1,
    target: "agent",
    via: "watch",
    why,
  };
};

afterEach(() => {
  setSettings({ agentService: null });
  rmSync(LEDGER, { force: true });
  rmSync(AGENT_SERVICE_STORE, { force: true });
  rmSync(`${AGENT_SERVICE_STORE}-wal`, { force: true });
  rmSync(`${AGENT_SERVICE_STORE}-shm`, { force: true });
  const voice = storeFiles();
  rmSync(voice.file, { force: true });
  rmSync(`${voice.file}-wal`, { force: true });
  rmSync(`${voice.file}-shm`, { force: true });
  rmSync(voice.cursor, { force: true });
});

describe("missedWakeTurnsOf", () => {
  test("recovers first turns of historical refusals, exact turnRefs of new refusals and marked ends, deduplicates by wake start, and drops continuations and superseded ends", () => {
    const tHist = ago(20 * DAY);
    const tNew = ago(2 * DAY);
    const tSilent = ago(5 * DAY);
    const tOld = ago(35 * DAY);
    const sharedWake = ago(3 * DAY);
    const verifiedWake = ago(1 * DAY);

    const asks: LedgerEntry[] = [
      // Historical ordinary refusal: only span.ref + conversation-relative turns (no turnRefs).
      makeAsk(
        turnRef("job-hist", 4, tHist),
        tHist,
        { confidence: "low", conversation: "c-hist", turns: [12, 13] },
        "speaker not identified"
      ),
      // New ordinary refusal with exact turnRefs.
      makeAsk(
        turnRef("job-new", 0, tNew),
        tNew,
        {
          confidence: "low",
          conversation: "c-new",
          turnRefs: [
            turnRef("job-new", 0, tNew),
            turnRef("job-new", 1, ago(2 * DAY - 3000)),
          ],
          turns: [0, 1],
          wakeStart: sharedWake,
        },
        "speaker not identified"
      ),
      // Duplicate silent voiceUnknown end sharing the same wakeStart (within 1 s) -> dropped.
      makeAsk(
        "wake:job-dup-wake",
        ago(2 * DAY - 500),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("job-dup-wake", 0, ago(2 * DAY - 500))],
          wakeStart: new Date(Date.parse(sharedWake) + 400).toISOString(),
        },
        "marked wake ended: voiceUnknown"
      ),
      // Unsuperseded silent voiceUnknown end with an earlier guest turn -> only the wake turn (turn 2) is kept.
      makeAsk(
        "wake:job-silent",
        tSilent,
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            turnRef("job-silent", 0, ago(5 * DAY + 10_000)),
            turnRef("job-silent", 2, tSilent),
          ],
          wakeStart: tSilent,
          wakeTurnRef: turnRef("job-silent", 2, tSilent),
        },
        "marked wake ended: voiceUnknown"
      ),
      // Superseded silent voiceUnknown end (real ask covers same turn) -> dropped.
      makeAsk(
        "wake:job-superseded",
        ago(4 * DAY),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("job-superseded", 0, ago(4 * DAY))],
        },
        "marked wake ended: voiceUnknown"
      ),
      makeAsk(
        turnRef("job-superseded", 0, ago(4 * DAY)),
        ago(4 * DAY),
        { confidence: "high", conversation: "c-sup", turns: [0] },
        "heard its wake",
        "Hey Life, check the train"
      ),
      // Silent end superseded by verified wakeStart -> dropped.
      makeAsk(
        "wake:job-verified-wake",
        verifiedWake,
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("job-verified-wake", 0, verifiedWake)],
          wakeStart: verifiedWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      makeAsk(
        turnRef("job-verified", 0, verifiedWake),
        verifiedWake,
        {
          confidence: "high",
          conversation: "c-ver",
          turns: [0],
          wakeStart: verifiedWake,
        },
        "heard its wake",
        "Hey Life, what time is it?"
      ),
      // Continuation refusal -> dropped.
      makeAsk(
        turnRef("job-cont", 3, ago(1 * DAY)),
        ago(1 * DAY),
        {
          confidence: "low",
          conversation: "c-cont",
          trigger: "continuation",
          turnRefs: [turnRef("job-cont", 3, ago(1 * DAY))],
          turns: [3],
        },
        "speaker not identified"
      ),
      // Other marked ends (notYou, noRequest, wordsFailed) and press -> dropped.
      makeAsk(
        "wake:job-other",
        ago(1 * DAY),
        {
          confidence: "none",
          markedWakeEnd: "notYou",
          turnRefs: [turnRef("job-other", 0, ago(1 * DAY))],
        },
        "marked wake ended: notYou"
      ),
      makeAsk(
        turnRef("job-press", 0, ago(1 * DAY)),
        ago(1 * DAY),
        { confidence: "low", trigger: "press", turns: [0] },
        "speaker not identified"
      ),
      // Outside 30-day window -> dropped.
      makeAsk(
        turnRef("job-old", 0, tOld),
        tOld,
        { confidence: "low", conversation: "c-old", turns: [0] },
        "speaker not identified"
      ),
    ];

    const turns = missedWakeTurnsOf(asks, NOW);
    expect(turns).toEqual([
      { at: ago(2 * DAY - 3000), jobId: "job-new", turnIndex: 1 },
      { at: tNew, jobId: "job-new", turnIndex: 0 },
      { at: tSilent, jobId: "job-silent", turnIndex: 2 },
      { at: tHist, jobId: "job-hist", turnIndex: 4 },
    ]);
    // IDs and times only, never words.
    expect(JSON.stringify(turns)).not.toContain("Hey Life");
  });

  test("historical marked ends without wakeTurnRef never fall back to whole recording and require exactly one unidentified turn overlapping wakeStart", () => {
    const wakeMs = NOW - 3 * DAY;
    const isoAt = (offsetMs: number) =>
      new Date(wakeMs + offsetMs).toISOString();
    const tWake = isoAt(0);
    const tGuest300 = isoAt(-300);

    const store = openStore();
    try {
      apply(
        store,
        pageFixture({
          conversations: [
            conversation("conv-m", {
              endAt: isoAt(30_000),
              startAt: isoAt(-30_000),
            }),
          ],
          turns: [
            // Guest starting 300 ms before wake, finishing 50 ms before wake; turn 1 starts after wakeStart.
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_guest",
                "Guest",
                "conv-m",
                false,
                "recognized"
              ),
              endAt: isoAt(-50),
              jobId: "job-guest-300",
            },
            {
              ...turnFixture(1, isoAt(400), null, null, "conv-m"),
              endAt: isoAt(4000),
              jobId: "job-guest-300",
            },
            // Guest starting 300 ms before wake and overlapping wakeStart (attributed to someone else).
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_guest",
                "Guest",
                "conv-m",
                false,
                "recognized"
              ),
              endAt: isoAt(300),
              jobId: "job-guest-overlap",
            },
            // Two turns overlapping wakeStart (ambiguous).
            {
              ...turnFixture(0, tGuest300, null, null, "conv-m"),
              endAt: isoAt(200),
              jobId: "job-two-overlap",
            },
            {
              ...turnFixture(1, tWake, null, null, "conv-m"),
              endAt: isoAt(4000),
              jobId: "job-two-overlap",
            },
            // Single overlapping turn that is already recognized as owner -> not unidentified.
            {
              ...turnFixture(
                0,
                tWake,
                "p_owner",
                "Owner",
                "conv-m",
                true,
                "recognized"
              ),
              endAt: isoAt(4000),
              jobId: "job-recognized",
            },
            // Earlier guest finishing before wake + one clean unidentified turn overlapping wakeStart -> qualifies.
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_guest",
                "Guest",
                "conv-m",
                false,
                "recognized"
              ),
              endAt: isoAt(-50),
              jobId: "job-clean-one",
            },
            {
              ...turnFixture(1, tWake, null, null, "conv-m"),
              endAt: isoAt(4000),
              jobId: "job-clean-one",
            },
          ],
        }),
        tWake
      );
    } finally {
      store.db.close();
    }

    const asks: LedgerEntry[] = [
      // Guest starting 300 ms before wake (no turn overlaps wakeStart).
      makeAsk(
        "wake:job-guest-300",
        tWake,
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            turnRef("job-guest-300", 0, tGuest300),
            turnRef("job-guest-300", 1, isoAt(400)),
          ],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      // Guest overlapping wakeStart.
      makeAsk(
        "wake:job-guest-overlap",
        isoAt(10_000),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("job-guest-overlap", 0, tGuest300)],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      // Ambiguous: two overlapping turns.
      makeAsk(
        "wake:job-two-overlap",
        isoAt(20_000),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            turnRef("job-two-overlap", 0, tGuest300),
            turnRef("job-two-overlap", 1, tWake),
          ],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      // Recognized turn overlapping wakeStart.
      makeAsk(
        "wake:job-recognized",
        isoAt(30_000),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("job-recognized", 0, tWake)],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      // No authoritative voice-store rows -> never falls back to whole recording.
      makeAsk(
        "wake:job-missing-store",
        isoAt(40_000),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            turnRef("job-missing-store", 0, tWake),
            turnRef("job-missing-store", 1, isoAt(3000)),
          ],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
      // Exactly one clean unidentified turn overlapping wakeStart -> only turn 1 returned.
      makeAsk(
        "wake:job-clean-one",
        isoAt(50_000),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            turnRef("job-clean-one", 0, tGuest300),
            turnRef("job-clean-one", 1, tWake),
          ],
          wakeStart: tWake,
        },
        "marked wake ended: voiceUnknown"
      ),
    ];

    // Verify each case individually so dedupeByWakeStart does not mask any historical case.
    expect(missedWakeTurnsOf(asks.slice(0, 1), NOW)).toEqual([]);
    expect(missedWakeTurnsOf(asks.slice(1, 2), NOW)).toEqual([]);
    expect(missedWakeTurnsOf(asks.slice(2, 3), NOW)).toEqual([]);
    expect(missedWakeTurnsOf(asks.slice(3, 4), NOW)).toEqual([]);
    expect(missedWakeTurnsOf(asks.slice(4, 5), NOW)).toEqual([]);
    expect(missedWakeTurnsOf(asks.slice(5, 6), NOW)).toEqual([
      { at: tWake, jobId: "job-clean-one", turnIndex: 1 },
    ]);
  });
});

describe("wakeCountsOf", () => {
  test("counts verified owner wakes vs voice-refused wakes over 7 days, deduplicated by wake start", () => {
    const wake1 = ago(1 * DAY);
    const wake2 = ago(2 * DAY);
    const oldWake = ago(10 * DAY);

    const asks: LedgerEntry[] = [
      makeAsk(
        turnRef("j-v1", 0, wake1),
        wake1,
        {
          confidence: "high",
          conversation: "c1",
          turns: [0],
          wakeStart: wake1,
        },
        "heard its wake",
        "Hey Life, test one"
      ),
      // Duplicate verified ask on same wakeStart -> counted once.
      makeAsk(
        turnRef("j-v1b", 1, wake1),
        wake1,
        {
          confidence: "high",
          conversation: "c1",
          turns: [1],
          wakeStart: wake1,
        },
        "heard its wake",
        "Hey Life, test one"
      ),
      makeAsk(
        turnRef("j-v2", 0, wake2),
        wake2,
        { confidence: "high", conversation: "c2", turns: [0] },
        "heard its wake",
        "Hey Life, test two"
      ),
      // Verified continuation -> not a separate wake.
      makeAsk(
        turnRef("j-cont", 1, wake2),
        wake2,
        {
          confidence: "high",
          conversation: "c2",
          trigger: "continuation",
          turns: [1],
        },
        "continued its wake",
        "and also check mail"
      ),
      // Ordinary voice refusal in window.
      makeAsk(
        turnRef("j-r1", 0, ago(3 * DAY)),
        ago(3 * DAY),
        { confidence: "low", conversation: "c3", turns: [0] },
        "speaker not identified"
      ),
      // Silent voiceUnknown end in window.
      makeAsk(
        "wake:j-r2",
        ago(4 * DAY),
        {
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [turnRef("j-r2", 0, ago(4 * DAY))],
        },
        "marked wake ended: voiceUnknown"
      ),
      // Silent notYou -> not counted as owner voice refusal.
      makeAsk(
        "wake:j-notyou",
        ago(4 * DAY),
        {
          confidence: "none",
          markedWakeEnd: "notYou",
          turnRefs: [turnRef("j-notyou", 0, ago(4 * DAY))],
        },
        "marked wake ended: notYou"
      ),
      // Outside 7-day window -> excluded.
      makeAsk(
        turnRef("j-old", 0, oldWake),
        oldWake,
        { confidence: "high", conversation: "c-old", turns: [0] },
        "heard its wake",
        "Hey Life, old ask"
      ),
    ];

    expect(wakeCountsOf(asks, NOW)).toEqual({
      refusedForVoice: 2,
      verified: 2,
      windowDays: 7,
    });
  });
});

describe("readHeyLifeReadiness and read_hey_life_readiness connector tool", () => {
  test("reads 7-day wake counts, 30-day missed turns, main-session provider answer/failure times and voice reachability with no words", async () => {
    const tWake = ago(1 * DAY);
    const tRefused = ago(2 * DAY);
    const tAnswer = ago(10 * MIN);
    const tProviderFail = ago(30 * MIN);
    const tUsageLimit = ago(5 * MIN);
    const tNonProviderErr = ago(1 * MIN);

    ask(
      {
        at: tWake,
        quote: "Hey Life, secret private question",
        ref: turnRef("job-live-ok", 0, tWake),
      },
      { agent: AGENT_SERVICE_ID, confidence: "high", conversation: "c-live" },
      "watch",
      "heard its wake",
      Date.parse(tWake)
    );
    ask(
      { at: tRefused, quote: "", ref: turnRef("job-live-ref", 3, tRefused) },
      {
        agent: AGENT_SERVICE_ID,
        confidence: "low",
        conversation: "c-live",
        turnRefs: [turnRef("job-live-ref", 3, tRefused)],
        turns: [3],
      },
      "watch",
      "speaker not identified",
      Date.parse(tRefused)
    );

    setSettings({
      agentService: {
        defaultSelection: { instanceId: "claude", model: "default" },
      },
    });
    mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
    rmSync(AGENT_SERVICE_STORE, { force: true });
    const db = new Database(AGENT_SERVICE_STORE);
    db.run(SCHEMA);
    try {
      // Real provider answer (turn_id set).
      db.run(
        "insert into thread_entry (asked_at, words, turn_id, answer, error, answered_at) values (?, 'secret ask', 1, 'secret reply', null, ?)",
        [ago(11 * MIN), tAnswer]
      );
      // Empty press answer (turn_id null) -> must not count as provider answer.
      db.run(
        "insert into thread_entry (asked_at, words, turn_id, answer, error, answered_at) values (?, '', null, 'no fresh speech', null, ?)",
        [ago(2 * MIN), ago(2 * MIN)]
      );
      // Plain PROVIDER_FAILURE error.
      db.run(
        "insert into thread_entry (asked_at, words, turn_id, answer, error, answered_at) values (?, 'q', 2, null, ?, ?)",
        [ago(31 * MIN), PROVIDER_FAILURE.provider, tProviderFail]
      );
      // Newer structured StoredFailure (usage_limit).
      db.run(
        "insert into thread_entry (asked_at, words, turn_id, answer, error, answered_at) values (?, 'q', 3, null, ?, ?)",
        [
          ago(6 * MIN),
          encodeStoredFailure({ failure: "usage_limit", provider: "Claude" }),
          tUsageLimit,
        ]
      );
      // Stream error (local, not provider) -> must not replace lastFailureAt.
      db.run(
        "insert into thread_entry (asked_at, words, turn_id, answer, error, answered_at) values (?, 'q', 4, null, ?, ?)",
        [ago(2 * MIN), RUN_FAILURE.stream, tNonProviderErr]
      );
    } finally {
      db.close();
    }

    const ok = await readHeyLifeReadiness(new Date(NOW), () =>
      Promise.resolve({ ok: true })
    );
    expect(ok).toEqual({
      missedWakeTurns: [{ at: tRefused, jobId: "job-live-ref", turnIndex: 3 }],
      observedAt: new Date(NOW).toISOString(),
      provider: {
        lastAnswerAt: tAnswer,
        lastFailureAt: tUsageLimit,
      },
      voiceServerReachable: true,
      wakes: {
        refusedForVoice: 1,
        verified: 1,
        windowDays: 7,
      },
    });
    expectWire("read_hey_life_readiness", ok);
    expect(JSON.stringify(ok)).not.toContain("secret");

    const down = await readHeyLifeReadiness(new Date(NOW), () =>
      Promise.resolve({ ok: false })
    );
    expect(down.voiceServerReachable).toBe(false);

    // Connector surface: owner's app token succeeds; paired agent is refused.
    const ToolCallReply = z.object({
      result: z.object({
        content: z.array(z.object({ text: z.string() })),
        isError: z.boolean(),
      }),
    });
    const agentCall = ToolCallReply.parse(
      (
        await rpc(await token({ agent: "Orbit" }), "tools/call", {
          arguments: {},
          name: "read_hey_life_readiness",
        })
      ).json
    ).result;
    expect(agentCall.isError).toBe(true);

    const ownerCall = ToolCallReply.parse(
      (
        await rpc(await token({ agent: undefined }), "tools/call", {
          arguments: {},
          name: "read_hey_life_readiness",
        })
      ).json
    ).result;
    expect(ownerCall.isError).toBe(false);
    const body = ownerCall.content[0]?.text ?? "";
    expect(body).not.toContain("secret");
    expect(JSON.parse(body)).toMatchObject({
      provider: {
        lastAnswerAt: tAnswer,
        lastFailureAt: tUsageLimit,
      },
    });
  });
});
