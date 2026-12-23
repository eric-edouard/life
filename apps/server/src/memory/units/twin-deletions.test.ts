import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { settings, setSettings } from "../../core/settings";
import { Correction } from "../../records/correction";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { deletionsNow } from "../corrections/corrections";
import { cutOf } from "../corrections/deletions";
import { loadTruth } from "../identity/read-truth";
import { shownVoiceHitsOf } from "../search/search";
import { CORRECTIONS } from "../store/memory-paths";
import { voiceUnitId } from "./unit-ids";
import { readRequiredTranscript, spokenLines } from "./unit-words";

// A call the computer and the Pendant both heard (made up): what he deleted of one copy never comes back with the other.

const DAY = "2026-10-23";
const iso = (s: number) =>
  new Date(Date.parse(`${DAY}T10:00:00.000Z`) + s * SECOND).toISOString();
const SECRET = "The code of the door is blue heron.";
const before = settings().sources;

const heard = (
  source: string,
  job: string,
  c: string,
  turns: [number, number][],
  isOwner: boolean
) => {
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation(c, { endAt: iso(60), startAt: iso(0) })],
      jobs: [
        {
          captureEnd: iso(60),
          captureStart: iso(0),
          endedOnSilence: true,
          firstPage: 0,
          id: job,
          lastPage: 59,
          sourceId: source,
          state: "completed",
        },
      ],
      turns: turns.map(([from, to], i) => ({
        ...turnFixture(i, iso(from), null, null, c, isOwner),
        endAt: iso(to),
        jobId: job,
      })),
    }),
    iso(62)
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();
};
const pendantHeard = () => {
  heard("pendant-1", "jp", "pendant", [[11, 16]], true);
};
/** The same words a second earlier, by a voice nobody recognized yet; then others, long after. */
const computerHeard = () => {
  heard(
    "computer:desk",
    "jm",
    "mac",
    [
      [10, 15],
      [40, 45],
    ],
    false
  );
};

afterEach(() => {
  setSettings({ sources: before });
  rmSync(CORRECTIONS, { force: true });
  rmSync(WATCH, { force: true, recursive: true });
});

const timed = (text: string) => ({
  captureTiming: { at: iso(10), text, words: [[0, 900, text.length]] },
  speakerId: null,
  text,
});
const server = () =>
  voiceServer({
    "/transcription-jobs/jm/transcript": () => ({
      turns: [timed(SECRET), timed("See you on Friday.")],
    }),
    "/transcription-jobs/jp/transcript": () => ({ turns: [timed(SECRET)] }),
  });
const deleted = (what: Record<string, unknown>) => {
  appendJsonl(CORRECTIONS, Correction, [
    Correction.parse({
      at: iso(120),
      kind: "deleted",
      said: "delete it",
      schemaVersion: 1,
      withSources: false,
      ...what,
    }),
  ]);
};

for (const [name, what] of [
  ["the turn", { refs: ["jp:0"] }],
  ["words inside it", { cuts: [cutOf("jp:0", SECRET, 24, 34)] }],
  ["its unit", { refs: [voiceUnitId("pendant", DAY)] }],
] as const) {
  test(`the Pendant first, he deletes ${name}, then the computer: the words stay gone, the rest of the call is read`, async () => {
    const voice = server();
    setSettings({ sources: ["voice"] });
    try {
      pendantHeard();
      deleted(what);
      computerHeard();
      const call = unit({
        date: DAY,
        end: iso(60),
        id: "unit_0000000000cc",
        key: "mac",
        start: iso(0),
      });
      const truth = await loadTruth();
      // What the unit's text and extraction are made of.
      const lines = await spokenLines([call], () => undefined, truth);
      expect(lines.get(call.id)?.map((l) => l.text)).toEqual([
        expect.stringContaining("See you on Friday."),
      ]);
      const [first] = await readRequiredTranscript("jm", true);
      expect(first?.text).toBe("");
      expect(first?.captureTiming?.text).toBe("");
      // The voice server's passages hold the words as they were.
      const hits = [0, 1].map((i) => ({
        firstTurn: i,
        jobId: "jm",
        lastTurn: i,
      }));
      expect(
        shownVoiceHitsOf(hits, deletionsNow()).map((h) => h.firstTurn)
      ).toEqual([1]);
    } finally {
      voice.close();
    }
  });
}

test("he deletes the computer's copy: the Pendant's goes with it; nothing deleted, nothing blanked", async () => {
  const voice = server();
  try {
    pendantHeard();
    computerHeard();
    expect((await readRequiredTranscript("jp"))[0]?.text).toBe(SECRET);
    deleted({ refs: ["jm:0"] });
    expect((await readRequiredTranscript("jp"))[0]?.text).toBe("");
  } finally {
    voice.close();
  }
});
