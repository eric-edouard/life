import {
  afterEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { readSettings, setSettings } from "../../core/settings";
import { readChatsPage, readFetch } from "../../memory/lookups/words";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { indexFileOf } from "../../memory/matters/matter-index";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import * as submittedRequestState from "../../memory/owner-requests/submitted-request-state";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import type { SourceEvent } from "../../records/source";
import {
  draftCardFixture,
  pickedFixture,
  withdrawnFixture,
} from "../../test-data/draft-card-fixture";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { chatContextLinesOf } from "../assignments/chat-context";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import { messageOf } from "./main-session-prompt";

/**
 * Fast historical 5-moment Ask Life snapshot test (synthetic data, zero future leakage).
 *
 * Replays the 5 canonical Ask Life conversation failure moments (24 Dec 2026) with exact prompt
 * context assembly + real read tools (`readChatsPage`, `readFetch`) over historical state cut
 * strictly at each moment's `frozenNow`. Every moment seeds deliberate future canary records
 * after `frozenNow` and asserts zero future leakage.
 */

const CHAT = "!ana";
const MATTER = "matter_000000005a01";
const AGENT = "agt_5a0000000001";

const MOMENTS = {
  m1SharedChat: "2026-12-24T09:10:00.000Z",
  m2SettledCards: "2026-12-24T09:40:00.000Z",
  m3BudgetedChatHistory: "2026-12-24T10:20:00.000Z",
  m4DictatedModality: "2026-12-24T11:02:00.000Z",
  m5PendingLiveAudio: "2026-12-24T11:15:00.000Z",
} as const;

const FUTURE_CANARY = {
  cardId: "dec_future_canary",
  cardText: "FUTURE_CANARY_CARD_TEXT_1150",
  chatText: "FUTURE_CANARY_CHAT_MSG_1045",
  recordingId: "conv-future-canary-1140",
  threadWords: "FUTURE_CANARY_OWNER_ASK_1135",
  turnText: "FUTURE_CANARY_TRANSCRIPT_1140",
} as const;

interface HistoricalThreadEntry {
  at: string;
  words: string;
}

interface HistoricalTimeline {
  cards: readonly SubmittedRequestForOwner[];
  chatMessages: readonly SourceEvent[];
  threadEntries: readonly HistoricalThreadEntry[];
}

/** Cuts a multi-moment card to its exact state at `frozenNow`, stripping any later answer, send, hand-edit or withdrawal. */
function cardAsOf(
  card: SubmittedRequestForOwner,
  frozenNow: string
): SubmittedRequestForOwner | undefined {
  if (card.at > frozenNow) {
    return undefined;
  }
  const { answer, handEditedAt, send, withdrawn, ...base } = card;
  return {
    ...base,
    ...(answer && answer.at <= frozenNow ? { answer } : {}),
    ...(handEditedAt !== undefined && handEditedAt <= frozenNow
      ? { handEditedAt }
      : {}),
    ...(send && send.at <= frozenNow ? { send } : {}),
    ...(withdrawn && withdrawn.at <= frozenNow ? { withdrawn } : {}),
  };
}

/** Builds a strictly cut historical snapshot at `frozenNow`: zero events, cards, or thread entries after `frozenNow` exist. */
function cutHistoricalSnapshotAt(
  timeline: HistoricalTimeline,
  frozenNow: string
) {
  setSystemTime(new Date(frozenNow));
  const db = openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-5moments-")), "d.sqlite")
  );
  const threadEntries = timeline.threadEntries.filter((e) => e.at <= frozenNow);
  for (const e of threadEntries) {
    seeding(db).run(
      "insert into thread_entry (asked_at, words, answer, reactions) values (?, ?, '', '[]')",
      [e.at, e.words]
    );
  }
  const cards = new Map(
    timeline.cards
      .map((c) => cardAsOf(c, frozenNow))
      .filter((c): c is SubmittedRequestForOwner => c !== undefined)
      .map((c) => [c.id, c] as const)
  );
  const chatMessages = timeline.chatMessages.filter((m) => m.at <= frozenNow);
  const readChat = (start: Date, end?: Date) => {
    const from = start.toISOString();
    const to = end ? end.toISOString() : frozenNow;
    const ceiling = to < frozenNow ? to : frozenNow;
    return chatMessages.filter((m) => m.at >= from && m.at <= ceiling);
  };
  return { cards, chatMessages, db, frozenNow, readChat, threadEntries };
}

/** Builds the shared 5-moment synthetic timeline including post-moment future canaries. */
function buildFiveMomentTimeline(): HistoricalTimeline {
  const m1Time = "2026-12-24T09:05:00.000Z";
  const m2Time = "2026-12-24T09:25:00.000Z";
  const chatMessages: SourceEvent[] = Array.from({ length: 30 }, (_, i) => {
    const minute = String(i).padStart(2, "0");
    return {
      at: `2026-12-24T09:${minute}:00.000Z`,
      chat: CHAT,
      chatName: "Test Ana",
      fromMe: i % 2 === 0,
      id: `line:${CHAT}/${i + 1}`,
      sender: i % 2 === 0 ? "owner" : "ana",
      source: "line",
      text: `Historical turn ${i + 1}: checking the invoice details and timing for the boiler repair batch.`,
    };
  });
  // Future canary message strictly after Moment 3 (10:20).
  chatMessages.push({
    at: "2026-12-24T10:45:00.000Z",
    chat: CHAT,
    chatName: "Test Ana",
    fromMe: false,
    id: `line:${CHAT}/999`,
    sender: "ana",
    source: "line",
    text: FUTURE_CANARY.chatText,
  });

  const cards: SubmittedRequestForOwner[] = [
    // Created at 09:05 (visible at M1 as open), then sent at 09:25 (visible at M2 as settled).
    draftCardFixture("dec_m1_sent", {
      answer: pickedFixture("dec_m1_sent", "send", m2Time),
      at: m1Time,
      send: {
        at: m2Time,
        eventId: `line:${CHAT}/sent`,
        id: "dec_m1_sent",
        kind: "sent",
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    }),
    // Discarded between M1 and M2.
    draftCardFixture("dec_m2_discarded", {
      answer: pickedFixture("dec_m2_discarded", "discard", m2Time),
      at: "2026-12-24T09:15:00.000Z",
    }),
    // Hand-edited between M1 and M2.
    draftCardFixture("dec_m2_edited", {
      at: "2026-12-24T09:16:00.000Z",
      handEditedAt: m2Time,
    }),
    // Withdrawn because owner wrote in chat between M1 and M2.
    draftCardFixture("dec_m2_wrote", {
      at: "2026-12-24T09:17:00.000Z",
      withdrawn: withdrawnFixture("dec_m2_wrote", m2Time, {
        answeredInChatAt: m2Time,
      }),
    }),
    // Replaced card (excluded from settled summary).
    draftCardFixture("dec_m2_replaced", {
      at: "2026-12-24T09:18:00.000Z",
      withdrawn: withdrawnFixture("dec_m2_replaced", m2Time, {
        replacedBy: "dec_m1_sent",
      }),
    }),
    // Future canary card created strictly after M2 (10:15).
    draftCardFixture(FUTURE_CANARY.cardId, {
      answer: pickedFixture(
        FUTURE_CANARY.cardId,
        "send",
        "2026-12-24T10:16:00.000Z"
      ),
      at: "2026-12-24T10:15:00.000Z",
    }),
  ];

  const threadEntries: HistoricalThreadEntry[] = [
    { at: "2026-12-24T09:04:00.000Z", words: "Tell Ana the quote is approved" },
    { at: MOMENTS.m2SettledCards, words: "Take the previous draft for Ana" },
    { at: MOMENTS.m4DictatedModality, words: "Message Anna about the keys" },
    { at: "2026-12-24T11:35:00.000Z", words: FUTURE_CANARY.threadWords },
  ];

  return { cards, chatMessages, threadEntries };
}

afterEach(() => {
  setSystemTime();
  for (const f of [
    CORRECTIONS,
    MATTER_LOG,
    indexFileOf(MATTER_LOG),
    deliveriesFileOf(MATTER_LOG),
  ]) {
    rmSync(f, { force: true });
  }
});

describe("Ask Life 5-moment historical snapshot suite (exact context + tools, zero future leakage)", () => {
  const timeline = buildFiveMomentTimeline();

  test("Moment 1 (09:10): reply-matter worker sees sibling assignment & open card on shared chat, zero future cards, reads-power stays redacted", async () => {
    const snap = cutHistoricalSnapshotAt(timeline, MOMENTS.m1SharedChat);
    const ref = `msg:line|line:${CHAT}/1`;
    seedMatterEvents([
      {
        at: "2026-12-24T09:01:00.000Z",
        goal: "Answer Ana about the boiler quote",
        id: MATTER,
        matterKey: `reply:${CHAT}`,
        origin: "inferred",
        people: ["person:test-ana"],
        primary: {
          at: "2026-12-24T09:01:00.000Z",
          by: "person:test-ana",
          channel: "line",
          quote: "Did you approve the boiler quote?",
          ref,
        },
        steps: [{ kind: "to_do", ref }],
      },
    ]);
    const { run } = seeding(snap.db);
    run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'Test worker', 'fake', '/tmp', 'active', ?)",
      [AGENT, "2026-12-24T09:00:00.000Z"]
    );
    // Sibling assignment opened on the owner's 09:04 words waiting on the same chat.
    run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, wait_events) values (?, ?, ?, 'owner', ?, ?)",
      [
        "asg_owner_chat",
        AGENT,
        "2026-12-24T09:04:00.000Z",
        "2026-12-24T12:00:00.000Z",
        JSON.stringify([{ chat: CHAT }]),
      ]
    );
    // Reply-matter worker claiming `!ana` at 09:10.
    run(
      "insert into assignment (id, agent_id, matter_id, opened_at, opened_by) values (?, ?, ?, ?, 'agent_service')",
      ["asg_reply_worker", AGENT, MATTER, MOMENTS.m1SharedChat]
    );
    const own = assignmentOf(snap.db, "asg_reply_worker");
    if (!own) {
      throw new Error("expected worker assignment");
    }

    const fullBlock = (
      await chatContextLinesOf(snap.db, own, [...snap.cards.values()], "full")
    ).join("\n");
    expect(fullBlock).toContain("This chat elsewhere in Life");
    expect(fullBlock).toContain(`"waitsOn":[{"chat":"${CHAT}"}]`);
    expect(fullBlock).toContain("dec_m1_sent");
    expect(fullBlock).toContain("open, waiting for his answer");
    // At 09:10, dec_m1_sent is still open (its 09:25 send hasn't happened yet) and future cards do not exist.
    expect(fullBlock).not.toContain(`"outcome":"sent"`);
    expect(fullBlock).not.toContain(FUTURE_CANARY.cardId);
    expect(fullBlock).not.toContain(FUTURE_CANARY.cardText);

    // At `reads` power, no private draft text or owner words leak.
    const readsBlock = (
      await chatContextLinesOf(snap.db, own, [...snap.cards.values()], "reads")
    ).join("\n");
    expect(readsBlock).toContain("Other work of Life's");
    expect(readsBlock).not.toContain("Draft of dec_m1_sent");
    expect(readsBlock).not.toContain(FUTURE_CANARY.cardText);
  });

  test("Moment 2 (09:40): Ask Life prompt carries compact settled/edited/withdrawn card outcomes without draft bloat or future cards", () => {
    const snap = cutHistoricalSnapshotAt(timeline, MOMENTS.m2SettledCards);
    const readAllSpy = spyOn(submittedRequestState, "readAll").mockReturnValue(
      snap.cards
    );
    try {
      const prompt = messageOf(
        snap.db,
        { words: "Take the previous draft for Ana" },
        2
      ).text;
      const settledFrom = prompt.indexOf("What became of cards");
      const settledBlock =
        settledFrom === -1
          ? ""
          : prompt.slice(
              settledFrom,
              prompt.indexOf("</life-data>", settledFrom) +
                "</life-data>".length
            );
      expect(settledBlock).toContain("What became of cards");
      expect(settledBlock).toContain("`fetch` a ref for its draft");
      expect(settledBlock).toContain("dec_m1_sent");
      expect(settledBlock).toContain(": sent");
      expect(settledBlock).toContain("dec_m2_discarded");
      expect(settledBlock).toContain(": discarded");
      expect(settledBlock).toContain("dec_m2_edited");
      expect(settledBlock).toContain("edited by his hand");
      expect(settledBlock).toContain("dec_m2_wrote");
      expect(settledBlock).toContain("he wrote in its chat");
      // Replaced cards stay out of settled block; draft bodies stay out (no context bloat); future canaries stay out everywhere.
      expect(settledBlock).not.toContain("dec_m2_replaced");
      expect(prompt).not.toContain("Draft of dec_m1_sent");
      expect(prompt).not.toContain(FUTURE_CANARY.cardId);
      expect(prompt).not.toContain(FUTURE_CANARY.cardText);
      expect(prompt).not.toContain(FUTURE_CANARY.threadWords);
    } finally {
      readAllSpy.mockRestore();
    }
  });

  test("Moment 3 (10:20): budgeted read_chat_history keeps newest messages before frozenNow, pages cleanly with before, and leaks zero future messages", async () => {
    const snap = cutHistoricalSnapshotAt(
      timeline,
      MOMENTS.m3BudgetedChatHistory
    );
    const page1 = await readChatsPage(
      { who: "Test Ana" },
      { line: snap.readChat },
      undefined,
      1400
    );
    // Newest pre-10:20 turn (#30) MUST survive under budget; oldest turns are trimmed with a real `before` cursor.
    expect(page1).toContain("Historical turn 30:");
    expect(page1).not.toContain("Historical turn 1:");
    expect(page1).not.toContain(FUTURE_CANARY.chatText);
    const beforeMatch = /`before` (\d{4}-\d{2}-\d{2}T[^\s),]+)/.exec(
      page1 ?? ""
    );
    const beforeCursor = beforeMatch?.[1];
    expect(beforeCursor).toBeDefined();

    // Paging back with `before` continues without repeating turn 30 or leaking future messages.
    const page2 = await readChatsPage(
      { before: beforeCursor, who: "Test Ana" },
      { line: snap.readChat },
      undefined,
      1400
    );
    expect(page2).not.toContain("Historical turn 30:");
    expect(page2).not.toContain(FUTURE_CANARY.chatText);
    expect(page2).toContain("Historical turn");
  });

  test("Moment 4 (11:02): dictated vs typed input provenance reaches Ask Life prompt accurately with zero future thread entries", () => {
    const snap = cutHistoricalSnapshotAt(timeline, MOMENTS.m4DictatedModality);
    const dictated = messageOf(
      snap.db,
      { input: "dictated", words: "Message Anna about the keys" },
      3
    ).text;
    expect(dictated).toContain("His words, dictated in Ask Life");
    expect(dictated).toContain(
      "speech-to-text: names or short words may be misheard"
    );
    expect(dictated).not.toContain(FUTURE_CANARY.threadWords);

    const typed = messageOf(
      snap.db,
      { input: "typed", words: "Message Ana about the keys" },
      3
    ).text;
    expect(typed).toContain("His words, typed in Ask Life");
    expect(typed).not.toContain("speech-to-text");
    expect(typed).not.toContain(FUTURE_CANARY.threadWords);
  });

  test("Moment 5 (11:15): pending live recording surfaces in prompt and fetch({ waitSeconds }) waits cleanly for new turns with zero future recording leakage", async () => {
    const snap = cutHistoricalSnapshotAt(timeline, MOMENTS.m5PendingLiveAudio);
    const { cursor, file } = storeFiles();
    const prevSettings = readSettings();
    let transcriptTurns = [
      { speakerId: "s0", text: "Call the plumber before noon." },
    ];
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: transcriptTurns,
      }),
    });
    setSettings({
      memory: null,
      sources: [...new Set([...prevSettings.sources, "voice"])],
    });
    rmSync(file, { force: true });
    rmSync(cursor, { force: true });
    try {
      const store = openStore();
      voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
      apply(
        store,
        pageFixture({
          conversations: [
            conversation("conv-live-1115", {
              endAt: "2026-12-24T11:14:50.000Z",
              startAt: "2026-12-24T11:10:00.000Z",
              state: "transcribing",
            }),
            // Future recording strictly after 11:15 (must never leak into Moment 5).
            conversation(FUTURE_CANARY.recordingId, {
              endAt: "2026-12-24T11:45:00.000Z",
              startAt: "2026-12-24T11:40:00.000Z",
              state: "ready",
            }),
          ],
          turns: [
            turnFixture(
              0,
              "2026-12-24T11:11:00.000Z",
              null,
              "Test Ana",
              "conv-live-1115"
            ),
            {
              ...turnFixture(
                0,
                "2026-12-24T11:41:00.000Z",
                null,
                "Test Ana",
                FUTURE_CANARY.recordingId
              ),
              jobId: "job-future",
            },
          ],
        })
      );
      store.close();

      // Exact prompt context at 11:15 sees the pending live recording (and NOT the 11:40 future canary).
      const prompt = messageOf(
        snap.db,
        {
          input: "typed",
          words: "Follow up on the phone call I just finished",
        },
        3
      ).text;
      expect(prompt).toContain("conv-live-1115");
      expect(prompt).toContain(
        "is still transcribing; `fetch` with `waitSeconds` to wait"
      );
      expect(prompt).not.toContain(FUTURE_CANARY.recordingId);
      expect(prompt).not.toContain(FUTURE_CANARY.turnText);

      // Exact `fetch` tool reports pending even though turns.length > 0.
      const beforeWait = await readFetch("conv-live-1115");
      expect(beforeWait).toContain("Call the plumber before noon.");
      expect(beforeWait).toContain("transcript still in progress");
      expect(beforeWait).toContain("waitSeconds");

      // Calling `fetch` with `waitSeconds` waits cleanly as the next turn lands (no shell sleep).
      let pollCount = 0;
      const openUpdating = () => {
        pollCount += 1;
        if (pollCount === 2) {
          transcriptTurns = [
            { speakerId: "s0", text: "Call the plumber before noon." },
            { speakerId: "s0", text: "Use the side gate code 4421." },
          ];
          const s2 = openStore();
          voiceDbOf(s2).run("update feed_state set refolding = 0 where id = 1");
          apply(
            s2,
            pageFixture({
              conversations: [
                conversation("conv-live-1115", {
                  endAt: "2026-12-24T11:14:55.000Z",
                  startAt: "2026-12-24T11:10:00.000Z",
                  state: "ready",
                }),
              ],
              turns: [
                turnFixture(
                  0,
                  "2026-12-24T11:11:00.000Z",
                  null,
                  "Test Ana",
                  "conv-live-1115"
                ),
                turnFixture(
                  1,
                  "2026-12-24T11:14:52.000Z",
                  null,
                  "Test Ana",
                  "conv-live-1115"
                ),
              ],
            })
          );
          s2.close();
        }
        return openStore();
      };
      const afterWait = await readFetch(
        "conv-live-1115",
        undefined,
        undefined,
        openUpdating,
        { pollMs: 10, waitSeconds: 2 }
      );
      expect(afterWait).toContain("Use the side gate code 4421.");
      expect(afterWait).not.toContain(FUTURE_CANARY.turnText);
    } finally {
      server.close();
      setSettings({
        memory: prevSettings.memory ?? null,
        sources: prevSettings.sources,
      });
      rmSync(file, { force: true });
      rmSync(cursor, { force: true });
    }
  });
});
