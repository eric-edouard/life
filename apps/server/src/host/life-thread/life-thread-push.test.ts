import { Database } from "bun:sqlite";
import { describe, expect, test as it, setSystemTime, spyOn } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { SPOKEN_KEY } from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import { setSettings } from "../../core/settings";
import type { MatterView } from "../../memory/matters/matters";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { VOICE_REFUSAL } from "../../wire/main-session-wire";
import { ask as recordAsk, readAskForRef } from "../acts/asks";
import { endSilentMarkedWakes } from "../watcher/spoken-ask/wake/marked-wake-ends";
import { readLifeConversation } from "./life-thread";

const TEN_DAYS = 10;
const ONE_MINUTE_MS = 60_000;
const FIXTURE_NOW = new Date("2026-12-06T12:00:00.000Z");

interface ThreadPageItem {
  answer?: string | null;
  error?: string | null;
  follows?: number | null;
  handed?: { matter: string | null; matterStatus?: string }[];
  id?: number;
  progress?: { at: string; verb: string; what: string };
  replyEntry?: number;
  words?: string | null;
}

interface ThreadPageResult {
  items: ThreadPageItem[];
  matchedEntryId?: number | null;
}

const readThreadPage = async (
  pushId: string,
  isHisPhone?: boolean
): Promise<ThreadPageResult> => {
  const page = await readLifeConversation({ isHisPhone, pushId });
  if (!("items" in page)) {
    throw new Error("unexpected thread page shape");
  }
  const items: ThreadPageItem[] = page.items.map((item) =>
    item.kind === "entry"
      ? {
          answer: item.answer,
          error: item.error,
          follows: item.follows,
          handed: item.handed,
          id: item.id,
          progress: item.progress,
          replyEntry: item.replyEntry,
          words: item.words,
        }
      : {}
  );
  return {
    items,
    matchedEntryId:
      "matchedEntryId" in page && typeof page.matchedEntryId === "number"
        ? page.matchedEntryId
        : undefined,
  };
};

const setupThreadPushFixture = async (): Promise<{
  cleanup: () => void;
  db: Database;
}> => {
  await rm(OWNER_REQUESTS, { force: true });
  const voice = storeFiles();
  for (const path of [
    voice.file,
    `${voice.file}-wal`,
    `${voice.file}-shm`,
    voice.cursor,
  ]) {
    await rm(path, { force: true });
  }
  setSystemTime(FIXTURE_NOW);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  await rm(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  await mkdir(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_a', 'agt_a', '', 'owner', '')"
  );
  db.run(
    "insert into agent (id, status, created_at, brief, runtime, folder) values ('agt_a', 'active', '', '', 'claude', '')"
  );
  const who = await import("../../memory/people/read-people");
  const people = await who.readPeople();
  const mattersMod = await import("../../memory/matters/matters");
  const fakeMatter: MatterView = {
    areas: [],
    hasOwnOpenStep: false,
    id: "mat_flight",
    important: false,
    lifecycle: "open",
    name: "Flight",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "waiting_on_someone",
    steps: [],
    waitingOn: [],
    with: [],
  };
  const spies = [
    spyOn(
      await import("../open-requests/open-requests"),
      "readOpenRequests"
    ).mockResolvedValue([]),
    spyOn(who, "readPeople").mockResolvedValue(people),
    spyOn(mattersMod, "matterBookStampOf").mockReturnValue(
      `stamp-${clock().getTime()}`
    ),
    spyOn(mattersMod, "readMatterBook").mockResolvedValue([fakeMatter]),
  ];
  return {
    cleanup: (): void => {
      for (const s of spies) {
        s.mockRestore();
      }
      db.close();
      setSystemTime();
    },
    db,
  };
};

const seedHeardAndOldExchanges = (
  db: Database
): { heardId: number; oldId: number } => {
  const oldTime = new Date(clock().getTime() - TEN_DAYS * DAY).toISOString();
  const nowIso = clock().toISOString();
  const heardRow = db
    .query<{ id: number }, [string]>(
      "insert into thread_entry (asked_at, words) values (?, 'What time is my flight?') returning id"
    )
    .get(nowIso);
  if (!heardRow) {
    throw new Error("missing heard row");
  }
  db.run("insert into cursor (name, value) values (?, ?)", [
    `thread_progress:${heardRow.id}`,
    JSON.stringify({ at: nowIso, verb: "Checked", what: "flight updates" }),
  ]);
  db.run("update assignment set matter_id = 'mat_flight' where id = 'asg_a'");
  const oldRow = db
    .query<{ id: number }, [string]>(
      "insert into thread_entry (asked_at, words, answer, answered_at) values (?1, 'Check hotel checkout', 'Checkout moved to 13:00.', ?1) returning id"
    )
    .get(oldTime);
  if (!oldRow) {
    throw new Error("missing old row");
  }
  db.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_a', ?1, 'asg_a', 'research', ?2)",
    [oldRow.id, oldTime]
  );
  db.run(
    "insert into thread_entry (asked_at, answer, answered_at, follows) values (?1, 'Confirmed late checkout with reception.', ?1, ?2)",
    [oldTime, oldRow.id]
  );
  return { heardId: heardRow.id, oldId: oldRow.id };
};

describe("life-thread pushId lookup", (): void => {
  it("read_life_conversation resolves heard progress, older answer with late reply and matter status, and unknown pushId", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const { heardId, oldId } = seedHeardAndOldExchanges(db);
      const heardPage = await readThreadPage(pushIdOf(`thread:${heardId}`));
      expect(heardPage.matchedEntryId).toBe(heardId);
      expect(heardPage.items).toHaveLength(1);
      expect(heardPage.items[0]?.words).toBe("What time is my flight?");
      expect(heardPage.items[0]?.progress).toMatchObject({
        verb: "Checked",
        what: "flight updates",
      });

      const answerPage = await readThreadPage(pushIdOf(`thread:${oldId}`));
      expect(answerPage.matchedEntryId).toBe(oldId);
      expect(answerPage.items.map((i) => i.answer)).toStrictEqual([
        "Checkout moved to 13:00.",
        "Confirmed late checkout with reception.",
      ]);
      expect(answerPage.items[0]?.handed?.[0]?.matterStatus).toBe(
        "waiting_on_someone"
      );

      const missing = await readThreadPage("0000000000000000");
      expect(missing.matchedEntryId).toBeUndefined();
      expect(missing.items).toStrictEqual([]);
    } finally {
      cleanup();
    }
  });

  // Regression case: late-reply-notification-says-nothing (25 Dec 2026): the push for a worker's late reply is named by
  // the reply's own entry, which the read never found, so it kept "Tap to read the answer."
  it("the push for a late reply opens that reply, with its words", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const { oldId } = seedHeardAndOldExchanges(db);
      const reply = db
        .query<{ id: number }, [number]>(
          "select id from thread_entry where follows = ?"
        )
        .get(oldId)?.id;
      const page = await readThreadPage(pushIdOf(`thread:${reply}`), true);
      expect(page.matchedEntryId).toBe(reply ?? -1);
      expect(page.items).toMatchObject([
        { answer: "Confirmed late checkout with reception.", follows: oldId },
      ]);
    } finally {
      cleanup();
    }
  });

  it("the push for a notice of Life's own, answering no words of his, opens that notice", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      seedHeardAndOldExchanges(db);
      const { id } = db
        .query<{ id: number }, [string]>(
          "insert into thread_entry (asked_at, answer, answered_at) values (?1, 'Life couldn’t finish “Call the lawyer”.', ?1) returning id"
        )
        .get(clock().toISOString()) ?? { id: 0 };
      const page = await readThreadPage(pushIdOf(`thread:${id}`), true);
      expect(page.matchedEntryId).toBe(id);
      expect(page.items).toMatchObject([
        {
          answer: "Life couldn’t finish “Call the lawyer”.",
          follows: null,
          id,
        },
      ]);
    } finally {
      cleanup();
    }
  });

  it("phone pushId lookup includes shared replyEntry for steered asks and excludes failed steered entries", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const nowIso = clock().toISOString();
      const root = db
        .query<{ id: number }, [string]>(
          "insert into thread_entry (asked_at, words, answer, answered_at, turn_id) values (?1, 'Build the mini game', 'Game is live.', ?1, 42) returning id"
        )
        .get(nowIso);
      const steeredOk = db
        .query<{ id: number }, [string]>(
          "insert into thread_entry (asked_at, words, answer, answered_at, turn_id) values (?1, 'Keep it minimal', '', ?1, 42) returning id"
        )
        .get(nowIso);
      const steeredFailed = db
        .query<{ id: number }, [string]>(
          "insert into thread_entry (asked_at, words, error, answered_at, turn_id) values (?1, 'Add a sound effect', 'Life may not have got this.', ?1, 42) returning id"
        )
        .get(nowIso);
      if (!(root && steeredOk && steeredFailed)) {
        throw new Error("missing inserted thread entries");
      }

      // Successful steered entry returns matchedEntryId + replyEntry + the shared root reply.
      const okPage = await readThreadPage(
        pushIdOf(`thread:${steeredOk.id}`),
        true
      );
      expect(okPage.matchedEntryId).toBe(steeredOk.id);
      expect(okPage.items.map((i) => i.id)).toStrictEqual([
        root.id,
        steeredOk.id,
      ]);
      expect(okPage.items[0]?.answer).toBe("Game is live.");
      expect(okPage.items[1]?.replyEntry).toBe(root.id);

      // Failed steered entry never gets replyEntry or the root's shared reply.
      const failPage = await readThreadPage(
        pushIdOf(`thread:${steeredFailed.id}`),
        true
      );
      expect(failPage.matchedEntryId).toBe(steeredFailed.id);
      expect(failPage.items.map((i) => i.id)).toStrictEqual([steeredFailed.id]);
      expect(failPage.items[0]?.replyEntry).toBeUndefined();
      expect(failPage.items[0]?.error).toBe("Life may not have got this.");
    } finally {
      cleanup();
    }
  });
});

describe("a spoken ask's wake", (): void => {
  it("carries the start of the phone's own wake mark it matched, on the page and on its push's read", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const marked = "job-a:0@2026-10-19T10:02:01.000Z";
      const unmarked = "job-b:0@2026-10-19T10:09:01.000Z";
      const spoken = (ref: string, wakeStart?: string): void => {
        recordAsk(
          {
            at: "2026-10-19T10:02:01.000Z",
            quote: "Hey Life, water the plants",
            ref,
          },
          {
            agent: AGENT_SERVICE_ID,
            confidence: "high",
            conversation: "conv_a",
            turns: [0],
            ...(wakeStart === undefined ? {} : { wakeStart }),
          },
          "watch",
          "heard its wake"
        );
      };
      spoken(marked, "2026-10-19T10:02:00.500Z");
      spoken(unmarked);
      const keyOf = (ref: string): string => readAskForRef(ref)?.id ?? "";
      const addEntry = (words: string): void => {
        db.run(
          "insert into thread_entry (asked_at, words, answer, refs, answered_at) values (?, ?, 'An answer.', '[]', ?)",
          [
            new Date(clock().getTime() - ONE_MINUTE_MS).toISOString(),
            words,
            clock().toISOString(),
          ]
        );
      };
      const mixed =
        "We had lunch. Hey Life, check the weather. Your tea is ready.";
      addEntry(mixed);
      addEntry("Hé Life. Note le rendez-vous. En fait, annule.");
      addEntry(mixed);
      db.run("update thread_entry set ask_key = ? where id = 1", [
        keyOf(marked),
      ]);
      db.run("update thread_entry set ask_key = ? where id = 2", [
        keyOf(unmarked),
      ]);
      const page = await readLifeConversation({ isHisPhone: true });
      const wakeOf = (read: unknown): (number | string | null)[][] =>
        z
          .object({
            items: z.array(
              z.object({
                id: z.number().optional(),
                wakeStart: z.string().optional(),
              })
            ),
          })
          .parse(read)
          .items.flatMap((i) =>
            i.id === undefined ? [] : [[i.id, i.wakeStart ?? null]]
          );
      expect(wakeOf(page)).toStrictEqual([
        [1, "2026-10-19T10:02:00.500Z"],
        [2, null],
        [3, null],
      ]);
      expect(page).toMatchObject({ askJoinGapMs: ASK_JOIN_GAP_MS });
      expect(page).toMatchObject({
        items: [
          { words: mixed, spoken: { opening: "Hey Life, check the weather." } },
          { spoken: { opening: "Hé Life. Note le rendez-vous." } },
          { words: mixed },
        ],
      });
      const { items } = z
        .object({
          items: z.array(z.object({ spoken: z.unknown().optional() })),
        })
        .parse(page);
      expect(items[2]?.spoken).toBeUndefined();
      expect(JSON.stringify(await readLifeConversation())).not.toContain(
        '"spoken":'
      );
      const pushed = await readLifeConversation({
        pushId: pushIdOf("thread:1"),
      });
      expect(wakeOf(pushed)).toStrictEqual([[1, "2026-10-19T10:02:00.500Z"]]);
    } finally {
      cleanup();
    }
  });

  it("a marked wake the hearing dropped ends as an entry whose spoken key carries its wake's start, so the phone ends that wake's Listening", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const store = voiceStore();
      const wakeStart = new Date(
        clock().getTime() - 5 * ONE_MINUTE_MS
      ).toISOString();
      apply(
        store,
        pageFixture({
          jobs: [
            {
              captureEnd: wakeStart,
              captureStart: wakeStart,
              endedOnSilence: true,
              id: "job-thread-wake",
              state: "failed",
              wakeRange: { end: wakeStart, start: wakeStart },
            },
          ],
        }),
        wakeStart
      );
      endSilentMarkedWakes(store, new Map(), clock().getTime());
      store.close();
      const key = readAskForRef("wake:job-thread-wake")?.id ?? "";
      expect(key).toMatch(SPOKEN_KEY);
      // The entry the intake opens for it (`openEntry`, keyed by the ask's id) with its line, no words.
      db.run(
        "insert into thread_entry (asked_at, words, answer, refs, answered_at, ask_key, error) values (?, '', null, '[]', ?, ?, 'x')",
        [
          new Date(clock().getTime() - ONE_MINUTE_MS).toISOString(),
          clock().toISOString(),
          key,
        ]
      );
      const page = z
        .object({
          items: z.array(
            z.object({
              id: z.number().optional(),
              spoken: z.unknown().optional(),
              wakeStart: z.string().optional(),
              words: z.string().optional(),
            })
          ),
        })
        .parse(await readLifeConversation({ isHisPhone: true }));
      const item = page.items.find((i) => i.id === 1);
      expect(item).toMatchObject({
        wakeStart,
        words: "",
      });
      // wordsFailed is not a voice refusal, so no spoken.turn is offered.
      expect(item?.spoken).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("refused spoken entries carry spoken.turn (jobId, turnIndex) for his phone so it can offer That was me", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const t1 = "2026-10-19T10:02:01.000Z";
      const t2 = "2026-10-19T10:05:01.000Z";
      const ordinaryRef = `job-refused-ord:2@${t1}`;
      recordAsk(
        { at: t1, quote: "", ref: ordinaryRef },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "low",
          conversation: "conv_ref",
          turnRefs: [ordinaryRef],
          turns: [2],
        },
        "watch",
        "speaker not identified"
      );
      recordAsk(
        { at: t2, quote: "", ref: "wake:job-refused-silent" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [`job-refused-silent:1@${t2}`],
          wakeStart: t2,
          wakeTurnRef: `job-refused-silent:1@${t2}`,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      );
      const ordKey = readAskForRef(ordinaryRef)?.id ?? "";
      const silentKey = readAskForRef("wake:job-refused-silent")?.id ?? "";
      db.run(
        "insert into thread_entry (asked_at, words, answer, refs, answered_at, ask_key, error) values (?, '', null, '[]', ?, ?, 'refused')",
        [
          new Date(clock().getTime() - 2 * ONE_MINUTE_MS).toISOString(),
          clock().toISOString(),
          ordKey,
        ]
      );
      db.run(
        "insert into thread_entry (asked_at, words, answer, refs, answered_at, ask_key, error) values (?, '', null, '[]', ?, ?, 'unknown')",
        [
          new Date(clock().getTime() - ONE_MINUTE_MS).toISOString(),
          clock().toISOString(),
          silentKey,
        ]
      );
      const unrelated = "Turn the blue dial on the kitchen radio.";
      // Each reason the intake stores shows as it is; words that are none of them never show, on any device.
      for (const stored of [...Object.values(VOICE_REFUSAL), unrelated]) {
        db.run("update thread_entry set error = ? where ask_key = ?", [
          stored,
          silentKey,
        ]);
        const error = stored === unrelated ? VOICE_REFUSAL.unchecked : stored;
        for (const caller of [{ isHisPhone: true }, { isMacApp: true }, {}]) {
          expect(await readLifeConversation(caller)).toMatchObject({
            items: [{ id: 1 }, { error, id: 2 }],
          });
        }
      }
      const page = await readLifeConversation({ isHisPhone: true });
      expect(page).toMatchObject({
        items: [
          {
            id: 1,
            isVoiceUnverified: true,
            spoken: { turn: { jobId: "job-refused-ord", turnIndex: 2 } },
          },
          {
            id: 2,
            isVoiceUnverified: true,
            spoken: { turn: { jobId: "job-refused-silent", turnIndex: 1 } },
          },
        ],
      });
      // Non-phone reads omit `spoken` (including turn refs).
      expect(JSON.stringify(await readLifeConversation())).not.toContain(
        "job-refused-ord"
      );
      expect(await readLifeConversation({ isMacApp: true })).toMatchObject({
        items: [{ isVoiceUnverified: true }, { isVoiceUnverified: true }],
      });
      expect(JSON.stringify(await readLifeConversation())).not.toContain(
        "isVoiceUnverified"
      );
    } finally {
      cleanup();
    }
  });

  it("a guest turn before an unidentified wake is never exposed as spoken.turn, and historical marked ends without wakeTurnRef require one clean unidentified overlapping turn", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const wakeMs = Date.parse("2026-10-19T10:00:10.000Z");
      const isoAt = (offsetMs: number) =>
        new Date(wakeMs + offsetMs).toISOString();
      const tWake = isoAt(0);
      const tGuestEarly = isoAt(-10_000);
      const tGuest300 = isoAt(-300);

      // Seed authoritative voice-store turns for historical marked ends without wakeTurnRef.
      const store = openStore();
      apply(
        store,
        pageFixture({
          conversations: [
            conversation("conv-hist", {
              endAt: isoAt(20_000),
              startAt: isoAt(-20_000),
            }),
          ],
          turns: [
            // Guest starts 300 ms before wake and finishes 50 ms before wake; no turn overlaps wakeStart.
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_guest",
                "Guest",
                "conv-hist",
                false,
                "recognized"
              ),
              endAt: isoAt(-50),
              jobId: "job-guest-300",
            },
            {
              ...turnFixture(1, isoAt(400), null, null, "conv-hist"),
              endAt: isoAt(4000),
              jobId: "job-guest-300",
            },
            // Recognized turn overlapping wakeStart (not unidentified) -> no qualifying turn.
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_owner",
                "Owner",
                "conv-hist",
                true,
                "recognized"
              ),
              endAt: isoAt(2000),
              jobId: "job-no-qualify",
            },
            // Earlier guest finishing before wake + one clean unidentified turn overlapping wakeStart -> qualifies.
            {
              ...turnFixture(
                0,
                tGuest300,
                "p_guest",
                "Guest",
                "conv-hist",
                false,
                "recognized"
              ),
              endAt: isoAt(-50),
              jobId: "job-clean-overlap",
            },
            {
              ...turnFixture(1, tWake, null, null, "conv-hist"),
              endAt: isoAt(4000),
              jobId: "job-clean-overlap",
            },
          ],
        }),
        tWake
      );
      store.close();

      // 1. New silent end with explicit wakeTurnRef: exposes turn 1, not earlier guest turn 0.
      recordAsk(
        { at: tWake, quote: "", ref: "wake:job-guest-new" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            `job-guest-new:0@${tGuestEarly}`,
            `job-guest-new:1@${tWake}`,
          ],
          wakeStart: tWake,
          wakeTurnRef: `job-guest-new:1@${tWake}`,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      );
      // 2. Historical silent end: guest starts 300 ms before wake -> exposes NO spoken.turn.
      recordAsk(
        { at: tWake, quote: "", ref: "wake:job-guest-300" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            `job-guest-300:0@${tGuest300}`,
            `job-guest-300:1@${isoAt(400)}`,
          ],
          wakeStart: tWake,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      );
      // 3. Historical silent end: no qualifying unidentified turn (recognized overlap) -> exposes NO spoken.turn.
      recordAsk(
        { at: tWake, quote: "", ref: "wake:job-no-qualify" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [`job-no-qualify:0@${tGuest300}`],
          wakeStart: tWake,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      );
      // 4. Historical silent end: one clean unidentified turn overlapping wakeStart -> exposes only turn 1.
      recordAsk(
        { at: tWake, quote: "", ref: "wake:job-clean-overlap" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: "voiceUnknown",
          turnRefs: [
            `job-clean-overlap:0@${tGuest300}`,
            `job-clean-overlap:1@${tWake}`,
          ],
          wakeStart: tWake,
        },
        "watch",
        "marked wake ended: voiceUnknown"
      );

      for (const [offset, ref] of [
        [4, "wake:job-guest-new"],
        [3, "wake:job-guest-300"],
        [2, "wake:job-no-qualify"],
        [1, "wake:job-clean-overlap"],
      ] as const) {
        const key = readAskForRef(ref)?.id ?? "";
        db.run(
          "insert into thread_entry (asked_at, words, answer, refs, answered_at, ask_key, error) values (?, '', null, '[]', ?, ?, 'unknown')",
          [
            new Date(clock().getTime() - offset * ONE_MINUTE_MS).toISOString(),
            clock().toISOString(),
            key,
          ]
        );
      }

      const page = z
        .object({
          items: z.array(
            z.object({
              id: z.number().optional(),
              spoken: z
                .object({
                  turn: z
                    .object({ jobId: z.string(), turnIndex: z.number() })
                    .optional(),
                })
                .optional(),
            })
          ),
        })
        .parse(await readLifeConversation({ isHisPhone: true }));

      expect(page.items.map((i) => [i.id, i.spoken?.turn])).toStrictEqual([
        [1, { jobId: "job-guest-new", turnIndex: 1 }],
        [2, undefined],
        [3, undefined],
        [4, { jobId: "job-clean-overlap", turnIndex: 1 }],
      ]);
    } finally {
      cleanup();
    }
  });

  it("the phone can continue a failed diagnostic ask from history", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const { RUN_FAILURE } = await import("../../wire/main-session-wire");
      db.run(
        "insert into thread_entry (asked_at, words, answer, refs, answered_at, error) values (?, 'Check recording settings', null, '[]', ?, ?)",
        [
          new Date(clock().getTime() - ONE_MINUTE_MS).toISOString(),
          clock().toISOString(),
          RUN_FAILURE.stream,
        ]
      );
      expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
        items: [{ canContinue: true, error: RUN_FAILURE.stream, id: 1 }],
      });
    } finally {
      cleanup();
    }
  });

  it("history hides immediate Continue during a verified block and unlocks it on expiry, account change, or backup availability", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    const choicesMod = await import("../../agent-service-reads/agent-choices");
    const { setSettings } = await import("../../core/settings");
    const resetAt = new Date(clock().getTime() + 2 * 3_600_000).toISOString();
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "default" },
      },
    });
    const choicesSpy = spyOn(choicesMod, "readAgentChoices").mockReturnValue({
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session",
            resetsAt: resetAt,
            windowDurationMins: 300,
          },
        },
      ],
      at: clock().toISOString(),
      backup: null,
      instances: [
        { driver: "codex", instanceId: "codex", label: "Codex", models: [] },
        {
          driver: "claudeAgent",
          instanceId: "claudeAgent",
          label: "Claude",
          models: [],
        },
      ],
    });
    try {
      const { encodeStoredFailure } =
        await import("../../wire/main-session-wire");
      db.run(
        "insert into thread_entry (asked_at, words, answer, refs, answered_at, error) values (?, 'Check mail', null, '[]', ?, ?)",
        [
          new Date(clock().getTime() - ONE_MINUTE_MS).toISOString(),
          clock().toISOString(),
          encodeStoredFailure({
            failure: "usage_limit",
            instanceId: "codex",
            limit: {
              kind: "session",
              resetsAt: resetAt,
              windowDurationMins: 300,
            },
            provider: "Codex",
          }),
        ]
      );
      const blocked = await readLifeConversation({ isHisPhone: true });
      expect(blocked).toMatchObject({
        items: [
          {
            canContinue: undefined,
            id: 1,
            isBlocked: true,
          },
        ],
      });
      const blockedError =
        "items" in blocked && blocked.items[0]?.kind === "entry"
          ? blocked.items[0].error
          : "";
      expect(blockedError).toContain("Codex reached its 5-hour limit until");
      expect(blockedError).not.toContain('{"failure"');

      // Configuring an unblocked backup unlocks Continue on refresh and changes version.
      choicesSpy.mockReturnValue({
        accounts: [
          {
            instanceId: "codex",
            limit: {
              kind: "session",
              resetsAt: resetAt,
              windowDurationMins: 300,
            },
          },
          { instanceId: "claudeAgent" },
        ],
        at: clock().toISOString(),
        backup: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        instances: [
          { driver: "codex", instanceId: "codex", label: "Codex", models: [] },
          {
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            label: "Claude",
            models: [],
          },
        ],
      });
      const withBackup = await readLifeConversation({
        ifNot: blocked.version,
        isHisPhone: true,
      });
      expect(withBackup).toMatchObject({
        items: [{ canContinue: true, id: 1 }],
      });
      expect(
        "items" in withBackup && withBackup.items[0]?.kind === "entry"
          ? withBackup.items[0].error
          : ""
      ).toContain("Continue to try your backup");

      // Both accounts limited keeps Continue hidden.
      choicesSpy.mockReturnValue({
        accounts: [
          {
            instanceId: "codex",
            limit: {
              kind: "session",
              resetsAt: resetAt,
              windowDurationMins: 300,
            },
          },
          {
            instanceId: "claudeAgent",
            limit: { kind: "weekly", resetsAt: resetAt },
          },
        ],
        at: clock().toISOString(),
        backup: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        instances: [
          { driver: "codex", instanceId: "codex", label: "Codex", models: [] },
          {
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            label: "Claude",
            models: [],
          },
        ],
      });
      expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
        items: [{ canContinue: undefined, id: 1, isBlocked: true }],
      });

      // Switching primary to an unblocked account unlocks Continue on refresh.
      choicesSpy.mockReturnValue({
        accounts: [
          {
            instanceId: "codex",
            limit: {
              kind: "session",
              resetsAt: resetAt,
              windowDurationMins: 300,
            },
          },
          { instanceId: "claudeAgent" },
        ],
        at: clock().toISOString(),
        backup: null,
        instances: [
          { driver: "codex", instanceId: "codex", label: "Codex", models: [] },
          {
            driver: "claudeAgent",
            instanceId: "claudeAgent",
            label: "Claude",
            models: [],
          },
        ],
      });
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "claudeAgent", model: "default" },
        },
      });
      expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
        items: [{ canContinue: true, id: 1 }],
      });

      // Switching back to the limited account and advancing past expiry unlocks Continue too.
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "codex", model: "default" },
        },
      });
      setSystemTime(new Date(Date.parse(resetAt) + ONE_MINUTE_MS));
      expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
        items: [{ canContinue: true, id: 1 }],
      });
    } finally {
      setSettings({ agentService: null });
      choicesSpy.mockRestore();
      cleanup();
    }
  });

  it("paired phone thread reads return root wakeStart and preserved pre-greeting speechStart/speechEnd while non-phone reads omit inherited root and speech bounds", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const rootWake = "2026-10-19T10:02:00.500Z";
      const preGreetingStart = "2026-10-19T10:02:00.000Z";
      const tapEnd = "2026-10-19T10:02:02.400Z";
      const contStart = "2026-10-19T10:02:05.000Z";
      const contEnd = "2026-10-19T10:02:07.200Z";
      const refStart = "2026-10-19T10:02:09.000Z";
      const refEnd = "2026-10-19T10:02:10.800Z";
      const contRef = `job-cont:0@${contStart}`;
      const refusedRef = `job-cont-ref:0@${refStart}`;
      recordAsk(
        { at: contStart, quote: "also check the hotel", ref: contRef },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv_c",
          rootWakeStart: rootWake,
          trigger: "continuation",
          turns: [0],
        },
        "watch",
        "continued its wake",
        Date.parse(contEnd),
        { arrived: contEnd, ended: contEnd }
      );
      recordAsk(
        { at: refStart, quote: "", ref: refusedRef },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "low",
          conversation: "conv_c",
          rootWakeStart: rootWake,
          trigger: "continuation",
          turnRefs: [refusedRef],
          turns: [0],
        },
        "watch",
        "speaker not identified",
        Date.parse(refEnd),
        { arrived: refEnd, ended: refEnd }
      );
      const now = clock().toISOString();
      const ago = (s: number) =>
        new Date(clock().getTime() - s * 1000).toISOString();
      // 1. Tapped / verified send entry carrying wakeStart independently of pre-greeting captured speechStart.
      db.run(
        "insert into thread_entry (ask_key, asked_at, words, answer, refs, answered_at, wake_start, wake_sent_at) values (?, ?, ?, ?, '[]', ?, ?, ?)",
        [
          "8d3c1f2a-0b4e-4c5d-9e6f-7a8b9c0d1e2f",
          ago(30),
          "Hey Life, check my flights",
          "Flight at 9.",
          now,
          rootWake,
          tapEnd,
        ]
      );
      db.run("insert or replace into cursor (name, value) values (?, ?)", [
        "thread_speech_start:1",
        preGreetingStart,
      ]);
      // 2. Verified continuation entry linked by rootWakeStart.
      db.run(
        "insert into thread_entry (ask_key, asked_at, words, answer, refs, answered_at) values (?, ?, ?, ?, '[]', ?)",
        [
          readAskForRef(contRef)?.id ?? "",
          ago(20),
          "also check the hotel",
          "Hotel confirmed.",
          now,
        ]
      );
      // 3. Refused continuation entry linked by rootWakeStart.
      db.run(
        "insert into thread_entry (ask_key, asked_at, words, error, refs, answered_at) values (?, ?, '', ?, '[]', ?)",
        [
          readAskForRef(refusedRef)?.id ?? "",
          ago(10),
          "Life couldn't verify your voice.",
          now,
        ]
      );
      const EntryBounds = z.object({
        items: z.array(
          z.object({
            id: z.number(),
            speechEnd: z.string().optional(),
            speechStart: z.string().optional(),
            wakeStart: z.string().optional(),
          })
        ),
      });
      const phoneRead = EntryBounds.parse(
        await readLifeConversation({ isHisPhone: true })
      );
      expect(phoneRead.items).toStrictEqual([
        {
          id: 1,
          speechEnd: tapEnd,
          speechStart: preGreetingStart,
          wakeStart: rootWake,
        },
        {
          id: 2,
          speechEnd: contEnd,
          speechStart: contStart,
          wakeStart: rootWake,
        },
        {
          id: 3,
          speechEnd: refEnd,
          speechStart: refStart,
          wakeStart: rootWake,
        },
      ]);
      // Non-phone reads omit speechStart, speechEnd, and inherited rootWakeStart on continuations/refusals.
      const nonPhoneRead = EntryBounds.parse(await readLifeConversation());
      expect(nonPhoneRead.items).toStrictEqual([
        { id: 1, wakeStart: rootWake },
        { id: 2 },
        { id: 3 },
      ]);
      // PushId read without isHisPhone also omits inherited rootWakeStart and speech bounds on continuations.
      const nonPhonePush = EntryBounds.parse(
        await readLifeConversation({ pushId: pushIdOf("thread:2") })
      );
      expect(nonPhonePush.items).toStrictEqual([{ id: 2 }]);
    } finally {
      cleanup();
    }
  });

  it("his phone alone reads how a marked wake ended, his own apps which press opened an entry and that it was paused", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const at = new Date(clock().getTime() - ONE_MINUTE_MS).toISOString();
      recordAsk(
        { at, quote: "", ref: "wake:job-quiet" },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "low",
          markedWakeEnd: "noRequest",
        },
        "watch",
        "no request after its wake"
      );
      db.run(
        "insert into thread_entry (ask_key, asked_at, words, refs) values (?, ?, '', '[]')",
        [readAskForRef("wake:job-quiet")?.id ?? "", at]
      );
      db.run("insert into cursor (name, value) values (?, ?)", [
        "thread_press:1",
        "press-1",
      ]);
      db.run("insert into cursor (name, value) values (?, ?)", [
        "thread_press_paused:1",
        "1",
      ]);
      const mac = await readLifeConversation({ isMacApp: true });
      expect(mac).toMatchObject({
        items: [{ isPendantPaused: true, pressId: "press-1" }],
      });
      expect(JSON.stringify(mac)).not.toContain("markedWakeEnd");
      expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
        items: [
          {
            isPendantPaused: true,
            markedWakeEnd: "noRequest",
            pressId: "press-1",
          },
        ],
      });
      expect(JSON.stringify(await readLifeConversation())).not.toMatch(
        /markedWakeEnd|pressId|isPendantPaused/u
      );
    } finally {
      cleanup();
    }
  });
});
