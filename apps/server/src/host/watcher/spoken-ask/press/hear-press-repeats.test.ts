import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { SCHEMA } from "../../../../agent-service-reads/agent-service-schema";
import { AGENT_SERVICE_STORE } from "../../../../core/paths";
import { readTasks } from "../../../../memory/ledger/read-ledger";
import { LEDGER } from "../../../../memory/store/memory-paths";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import type { StoredPress } from "../../../../voice-server/voice-server-feed";
import { apply } from "../../../../voice-server/voice-server-feed";
import { hear } from "../wake/hear-wake-words";
import { hearPress } from "./hear-press";

const NOW = Date.parse("2026-10-19T10:05:00.000Z");
const WORD_STEP_MS = 350;
const LAST_PAGE = 4;
const NONE = null;

const uniformWords = (text: string): [number, number, number][] => {
  const parts = text.match(/\S+\s*/gu) ?? [];
  return parts.map((part, idx) => [
    idx * WORD_STEP_MS,
    (idx + 1) * WORD_STEP_MS,
    part.length,
  ]);
};

const jobRow = (id: string, sourceId: string, captureEnd: string) => ({
  captureEnd,
  captureStart: "2026-10-19T10:00:00.000Z",
  endedOnSilence: false,
  firstPage: 1,
  id,
  lastPage: LAST_PAGE,
  sourceId,
  state: "transcribed" as const,
});

const seedStore = (
  convId: string,
  jobId: string,
  sourceId: string,
  captureEnd: string,
  turns: ReturnType<typeof fed>[]
) => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation(convId)],
      jobs: [jobRow(jobId, sourceId, captureEnd)],
      turns,
    }),
    captureEnd
  );
  return store;
};

const splitRequestFixture = (
  isMidTurn: boolean,
  hasWake = false
): {
  first: string;
  next: string;
  server: ReturnType<typeof voiceServer>;
  store: ReturnType<typeof seedStore>;
} => {
  const at = "2026-10-19T10:00:00.000Z";
  const first = hasWake ? "Hey Life, check this." : "What time is it?";
  const next = "Check my train.";
  const text = `${first} ${next}`;
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: isMidTurn
        ? [{ captureTiming: { at, text, words: uniformWords(text) }, text }]
        : [{ text: first }, { text: next }],
    }),
  });
  const ends = "2026-10-19T10:00:02.450Z";
  const turns = [
    {
      ...fed(0, at, NONE, NONE, "c1", true),
      endAt: isMidTurn ? ends : "2026-10-19T10:00:01.300Z",
    },
  ];
  if (!isMidTurn) {
    turns.push({
      ...fed(1, "2026-10-19T10:00:01.500Z", NONE, NONE, "c1", true),
      endAt: ends,
    });
  }
  const store = seedStore("c1", "job-1", "pendant-1", ends, turns);
  return { first, next, server, store };
};

const splitPress = (seconds: string): StoredPress => ({
  id: seconds,
  sourceId: "pendant-1",
  pressedAt: `2026-10-19T10:00:${seconds}Z`,
  readyAt: "2026-10-19T10:01:00Z",
});

describe("repeat presses on a continuous stretch with two requests", (): void => {
  for (const isMidTurn of [true, false]) {
    test(`each press gets an outcome even before a prior answer, mid-turn split: ${isMidTurn}`, async (): Promise<void> => {
      const { first, next, server, store } = splitRequestFixture(isMidTurn);
      const press = async (seconds: string): Promise<void> => {
        const event = splitPress(seconds);
        await hearPress(store, event, Date.parse(event.pressedAt));
      };
      await mkdir(dirname(AGENT_SERVICE_STORE), { recursive: true });
      const db = new Database(AGENT_SERVICE_STORE, { create: true });
      try {
        db.run(SCHEMA);
        await press("01.350");
        await press("03.000");
        const asks = readTasks().map((t) => t.ask);
        expect(asks.map((a) => a.instruction.quote)).toStrictEqual([
          first,
          next,
        ]);
        for (const ask of asks) {
          db.run("insert into thread_entry (ask_key, asked_at) values (?, ?)", [
            ask.id,
            ask.at,
          ]);
        }
        db.run("update thread_entry set answered_at = ? where ask_key = ?", [
          "2026-10-19T10:00:07Z",
          asks[0]?.id ?? "",
        ]);
        await press("30.000");
        await press("38.000");
        expect(readTasks()).toHaveLength(4);
        db.run("update thread_entry set answered_at = ? where ask_key = ?", [
          "2026-10-19T10:00:42Z",
          asks[1]?.id ?? "",
        ]);
        await press("48.000");
        expect(readTasks().map((t) => t.ask.after.noFreshSpeech)).toStrictEqual(
          [undefined, undefined, true, true, true]
        );
      } finally {
        db.close();
        server.close();
        await rm(AGENT_SERVICE_STORE, { force: true });
        await rm(LEDGER, { force: true });
      }
    });
  }
});

describe("a delayed press inside an already registered wake", (): void => {
  for (const isMidTurn of [true, false]) {
    test(`repeats keep the whole wake, mid-turn split: ${isMidTurn}`, async (): Promise<void> => {
      const { first, next, server, store } = splitRequestFixture(
        isMidTurn,
        true
      );
      try {
        await hear(store, "c1", "", Date.parse("2026-10-19T10:00:08Z"));
        const expected = [`${first} ${next}`];
        const check = async (seconds: string): Promise<void> => {
          await hearPress(store, splitPress(seconds), NOW);
          expected.push("");
          expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual(
            expected
          );
        };
        await check("01.350");
        await check("28.000");
        await check("09.000");
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }
});
