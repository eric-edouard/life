import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { MIN, SECOND } from "../core/clock";
import { voiceServer } from "../test-data/store-fixtures";
import { voiceDbOf } from "../test-data/voice-store-test-db";
import {
  confirmOwnerVoice,
  findOwnerVoiceTurns,
  readOwnerVoiceClip,
  readOwnerVoiceState,
} from "./teach-owner-voice";
import { openStore } from "./voice-store";

const OPENED = Date.parse("2026-12-22T10:00:00.000Z");
const Asked = z.object({
  turns: z.array(z.object({ jobId: z.string(), turnIndex: z.number() })),
});
const JOB = "00000000-0000-4000-8000-000000000001";

let close: () => void = () => {};
afterEach(() => close());

/** A store with these turns of one live conversation: when each began and ended, from the page's opening, in ms. */
function storeWith(turns: [number, number][], offset = "Z") {
  const dir = mkdtempSync(join(tmpdir(), "teach-voice-"));
  const db = voiceDbOf(openStore(dir));
  db.run(
    "insert into conversations (id, start_at, end_at, kind, state) values ('c1', '2026-12-22', '2026-12-22', 'conversation', 'live')"
  );
  const add = db.query(
    "insert into turns (job_id, turn_index, conversation_id, start_at, end_at) values (?, ?, 'c1', ?, ?)"
  );
  const hours = offset === "Z" ? 0 : Number(offset.slice(0, 3));
  const at = (ms: number) =>
    new Date(OPENED + ms + hours * 60 * MIN).toISOString().replace("Z", offset);
  for (const [i, [start, end]] of turns.entries()) {
    add.run(JOB, i, at(start), at(end));
  }
  db.close();
  return dir;
}

/** The voice server's side: Life's asks for turns, and everything it was asked. */
function serve(
  state = "needed",
  answer?: unknown,
  confirm: () => unknown = () => ({ reason: "answered", state: "refused" })
) {
  const asked: z.infer<typeof Asked>["turns"][] = [];
  const server = voiceServer({
    "/owner-voice": () => ({ exemplars: 0, state }),
    "/owner-voice/candidates": (body) => {
      asked.push(Asked.parse(body).turns);
      return answer ?? { candidates: [], unavailable: [] };
    },
    "/owner-voice/clip": () => ({ wav: "UklGRg==" }),
    "/owner-voice/confirm": confirm,
  });
  close = () => server.close();
  return {
    seen: server.seen,
    turns: () => asked.flat().map((t) => t.turnIndex),
  };
}

test("teach-voice-only-since-opened: a turn from before the page opened is never asked about, one just after is, even on a phone clock slightly behind", async () => {
  const dir = storeWith([
    [-60 * SECOND, -50 * SECOND],
    [-4 * SECOND, -1 * SECOND],
    [-10 * SECOND, 2 * SECOND],
    // Read just after the page opened, on a phone 3 seconds behind this computer.
    [-2 * SECOND, 6 * SECOND],
    [20 * SECOND, 28 * SECOND],
  ]);
  const server = serve();
  const found = await findOwnerVoiceTurns(OPENED, dir);
  expect(server.turns()).toEqual([4, 3]);
  // In neither of the voice server's lists: still being checked.
  expect(found).toEqual({
    candidates: [],
    checking: 2,
    checkingSince: OPENED + 6 * SECOND,
    state: "needed",
    unavailable: [],
  });
});

test("teach-voice-instants-as-numbers: an instant stored with an offset is compared as an instant", async () => {
  const dir = storeWith(
    [
      [-60 * SECOND, -50 * SECOND],
      [20 * SECOND, 28 * SECOND],
    ],
    "-08:00"
  );
  const server = serve();
  await findOwnerVoiceTurns(OPENED, dir);
  expect(server.turns()).toEqual([1]);
});

test("teach-voice-newest-fifty: at most the newest 50 turns are asked about", async () => {
  const dir = storeWith(
    Array.from({ length: 60 }, (_, i): [number, number] => [
      i * SECOND,
      i * SECOND + 900,
    ])
  );
  const server = serve();
  await findOwnerVoiceTurns(OPENED, dir);
  expect(server.turns()).toEqual(Array.from({ length: 50 }, (_, i) => 59 - i));
});

test("a found turn keeps its range and words, an unusable one its reason", async () => {
  const dir = storeWith([
    [SECOND, 9 * SECOND],
    [20 * SECOND, 21 * SECOND],
  ]);
  serve("needed", {
    candidates: [
      {
        day: "2026-12-22",
        end: 9,
        jobId: JOB,
        start: 1,
        turnIndex: 0,
        words: [
          { end: 2, start: 1, text: "Hello" },
          { end: 3, start: 2, text: " there" },
        ],
      },
    ],
    unavailable: [{ jobId: JOB, reason: "too_short", turnIndex: 1 }],
  });
  expect(await findOwnerVoiceTurns(OPENED, dir)).toEqual({
    candidates: [
      { end: 9, jobId: JOB, start: 1, text: "Hello there", turnIndex: 0 },
    ],
    checking: 0,
    checkingSince: null,
    state: "needed",
    unavailable: [{ jobId: JOB, reason: "too_short", turnIndex: 1 }],
  });
});

test("a known voice, no answer or nothing heard asks about no turn; a computer that only recognizes voices still does", async () => {
  const dir = storeWith([[SECOND, 9 * SECOND]]);
  const ready = serve("ready");
  expect((await findOwnerVoiceTurns(OPENED, dir)).state).toBe("ready");
  expect(ready.turns()).toEqual([]);
  close();
  const recognizing = serve("unavailable");
  await findOwnerVoiceTurns(OPENED, dir);
  expect(recognizing.turns()).toEqual([0]);
  await findOwnerVoiceTurns(OPENED + MIN, dir);
  await findOwnerVoiceTurns(OPENED, join(dir, "none"));
  expect(recognizing.turns()).toEqual([0]);
  close();
  close = () => {};
  expect(await readOwnerVoiceState()).toEqual({ state: "down" });
});

test("teach-voice-unread-is-not-down: a voice server that answers badly is unread, never said to be stopped", async () => {
  const server = voiceServer({ "/owner-voice": () => ({}) });
  close = () => server.close();
  expect(await readOwnerVoiceState()).toEqual({ state: "unread" });
  expect((await findOwnerVoiceTurns(OPENED)).state).toBe("unread");
});

test("teach-voice-saved-but-unanswered: a confirm that failed, or was answered already, is a success once Life knows the voice, and only then", async () => {
  const turn = { end: 9, jobId: JOB, start: 1, turnIndex: 0 };
  const added = { reason: null, state: "added" } as const;
  const answered = { reason: "answered", state: "refused" } as const;
  serve("ready");
  expect(await confirmOwnerVoice(turn)).toEqual(added);
  close();
  serve("needed");
  expect(await confirmOwnerVoice(turn)).toEqual(answered);
  close();
  // The answer never came whole: what a timeout or a restart leaves.
  serve("ready", undefined, () => ({}));
  expect(await confirmOwnerVoice(turn)).toEqual(added);
  close();
  serve("needed", undefined, () => ({}));
  await expect(confirmOwnerVoice(turn)).rejects.toThrow();
  close();
  serve("ready", undefined, () => ({ reason: "overlap", state: "refused" }));
  expect((await confirmOwnerVoice(turn)).reason).toBe("overlap");
});

test("every request has a time limit, and only the confirm is a write", async () => {
  const limits = spyOn(AbortSignal, "timeout");
  try {
    const server = serve();
    await findOwnerVoiceTurns(OPENED, storeWith([[SECOND, 9 * SECOND]]));
    await readOwnerVoiceClip(JOB, 0);
    expect(
      await confirmOwnerVoice({ end: 9, jobId: JOB, start: 1, turnIndex: 0 })
    ).toEqual({
      reason: "answered",
      state: "refused",
    });
    expect(server.seen.map((s) => s.path)).toEqual([
      "/owner-voice",
      "/owner-voice/candidates",
      "/owner-voice/clip",
      "/owner-voice/confirm",
      "/owner-voice",
    ]);
    expect(limits.mock.calls.map(([ms]) => ms)).toEqual([
      10_000, 30_000, 15_000, 30_000, 10_000,
    ]);
  } finally {
    limits.mockRestore();
  }
});
