import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { hear } from "../../host/watcher/hear-wake-words";
import { readTasks } from "../../memory/ledger/read-ledger";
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
import { sendHoldOf, turnsIn } from "./main-session-turn-state";
import { openEntry } from "./thread-entries";

const at = (second: number) =>
  new Date(Date.UTC(2026, 10, 18, 8, 0, second)).toISOString();

// One block of two "Hey Life" in turns of their own keeps only the first one's start (`transcribe/jobs.ts`, `completed`).
test("the second Hey Life of one recording is held by that recording's close, and one said after the close is free", async () => {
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
    expect(holdOf("tell Kit yes, send it")).toContain("turned to something");
    expect(holdOf("tell Marc no, send it")).toBeUndefined();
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
