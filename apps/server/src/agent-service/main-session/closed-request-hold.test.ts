import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { withAskedOutcomeOf } from "../../host/owner-requests/send-on-his-ask";
import { hear } from "../../host/watcher/spoken-ask/wake/hear-wake-words";
import { readTasks } from "../../memory/ledger/read-ledger";
import { PARTLY_UNCONFIRMED } from "../../memory/owner-requests/send-outcome";
import { LEDGER } from "../../memory/store/memory-paths";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { setup } from "../test-support/test-agent-service";
import { messageOf } from "./main-session-prompt";
import { sendHoldOf, turnsIn } from "./main-session-turn-state";
import { isRequestClosed, openEntry } from "./thread-entries";

const at = (second: number) =>
  new Date(Date.UTC(2026, 10, 18, 8, 0, second)).toISOString();

// One block of several "Hey Life" keeps only the first one's start and the first close (`transcribe/jobs.ts`, `completed`).
test("a close in a recording holds every Hey Life heard only from it, and none his phone sent", async () => {
  const { agentService } = setup();
  const said = [
    { from: 0, text: "Hey Life, add test oat milk", to: 3 },
    { from: 6, text: "Hey Life, tell Kit yes, send it", to: 10 },
    { from: 20, text: "Hey Life, tell Marc no, send it", to: 23 },
  ];
  const server = voiceServer({
    "/transcription-jobs/job-two-wakes/transcript": () => ({
      turns: said.map(({ text }) => ({ speakerId: "p-me", text })),
    }),
  });
  const store = openStore();
  try {
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-two-wakes", { closed: true })],
        jobs: [
          {
            captureEnd: at(24),
            captureStart: at(0),
            endedOnSilence: true,
            id: "job-two-wakes",
            wakeRange: {
              closed: true,
              end: at(1),
              speechEnd: at(10),
              start: at(0),
            },
          },
        ],
        turns: said.map(({ from, to }, i) => ({
          ...fed(i, at(from), "p-me", "Me", "c-two-wakes", true),
          endAt: at(to),
          jobId: "job-two-wakes",
        })),
      }),
      at(30)
    );
    await hear(store, "c-two-wakes", at(0), Date.parse(at(60)));
    const asks = readTasks().map(({ ask }) => ({
      key: ask.id,
      wakeStart: ask.after.wakeStart,
      words: ask.instruction.quote,
    }));
    expect(asks.map(({ wakeStart, words }) => ({ wakeStart, words }))).toEqual([
      { wakeStart: at(0), words: "Hey Life, add test oat milk" },
      { wakeStart: undefined, words: "Hey Life, tell Kit yes, send it" },
      { wakeStart: undefined, words: "Hey Life, tell Marc no, send it" },
    ]);
    const turn = 1;
    turnsIn(agentService.db).set(turn, {
      acts: [],
      entry: turn,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: asks.map(({ key, words }) => {
        openEntry(agentService.db, { key, words });
        return {
          ask: `ask:${key}`,
          isSpoken: true,
          screen: "null",
          text: words,
        };
      }),
    });
    const holdOf = (words: string) => sendHoldOf(agentService, turn, words)();
    // The second request closed, then both did: the close kept is the first one's, before the second was said.
    for (const firstClose of [at(10), at(3)]) {
      voiceDbOf(store).run(
        "update transcription_jobs set wake_speech_end_at = ? where id = 'job-two-wakes'",
        [firstClose]
      );
      for (const words of ["tell Kit yes, send it", "tell Marc no, send it"]) {
        expect(holdOf(words)).toContain("turned to something");
      }
    }
    const sentByPhone = openEntry(agentService.db, {
      key: "phone-sent",
      wakeStart: at(6),
      words: "tell Kit yes, send it",
    });
    expect(isRequestClosed(agentService.db, sentByPhone)).toBe(false);
    voiceDbOf(store).run(
      "update transcription_jobs set wake_closed = null where id = 'job-two-wakes'"
    );
    expect(holdOf("tell Kit yes, send it")).toBeUndefined();
  } finally {
    voiceDbOf(store).run("delete from turns where job_id = 'job-two-wakes'");
    voiceDbOf(store).run(
      "delete from transcription_jobs where id = 'job-two-wakes'"
    );
    voiceDbOf(store).run("delete from conversations where id = 'c-two-wakes'");
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("isPartlyUnconfirmed persists per entry, holds sendNow with its own reason, and tells the prompt", async () => {
  const { agentService } = setup();
  const unconfirmedId = openEntry(agentService.db, {
    isPartlyUnconfirmed: true,
    key: "wake-unconfirmed",
    wakeStart: at(0),
    words: "Hey Life, tell Marc yes, send it",
  });
  const confirmedId = openEntry(agentService.db, {
    key: "wake-confirmed",
    wakeStart: at(20),
    words: "Hey Life, tell Kit hello, send it",
  });
  const turn = 2;
  turnsIn(agentService.db).set(turn, {
    acts: [],
    entry: unconfirmedId,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [
      {
        ask: `entry:${unconfirmedId}`,
        isSpoken: true,
        screen: "null",
        text: "Hey Life, tell Marc yes, send it",
      },
      {
        ask: `entry:${confirmedId}`,
        isSpoken: true,
        screen: "null",
        text: "Hey Life, tell Kit hello, send it",
      },
    ],
  });
  expect(sendHoldOf(agentService, turn, "tell Marc yes, send it")()).toBe(
    PARTLY_UNCONFIRMED
  );
  expect(
    sendHoldOf(agentService, turn, "tell Kit hello, send it")()
  ).toBeUndefined();

  const unconfirmedPrompt = messageOf(agentService.db, {
    isPartlyUnconfirmed: true,
    wakeStart: at(0),
    words: "Hey Life, tell Marc yes, send it",
  }).text;
  expect(unconfirmedPrompt).toContain(
    "may have been said by someone near him, and theirs give no authority"
  );

  const confirmedPrompt = messageOf(agentService.db, {
    wakeStart: at(20),
    words: "Hey Life, tell Kit hello, send it",
  }).text;
  expect(confirmedPrompt).not.toContain(
    "may have been said by someone near him"
  );

  const retry = await withAskedOutcomeOf({ id: "missing-card" }, true);
  expect(retry.isSendable).toBe(true);
});
