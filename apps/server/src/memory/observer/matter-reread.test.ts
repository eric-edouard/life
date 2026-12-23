import { expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { setSettings, settings } from "../../core/settings";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import type { FreshRead } from "../matters/matter-support";
import {
  citeUnitRefs,
  recordingPartOf,
  readSourceAgain,
  withoutLifeQuotesOn,
} from "./matter-reread";

// Regression case: mail-source-read-as-voice-turn
test("mail-source-read-as-voice-turn: mail refs with colons parse as messages, never voice turns", async () => {
  const read = await readSourceAgain({
    at: "2026-12-02T09:00:00Z",
    ref: "msg:gmail|190:1@2026-12-02T09:00:00Z",
  });
  expect(read).toBeUndefined();
});

// Regression case: matter-look-rereads-voice
test("matter-look-rereads-voice: a cited recorded turn is read again from the voice server, its own line alone", async () => {
  const [first, second] = [
    "2031-08-01T09:15:00.000Z",
    "2031-08-01T09:40:00.000Z",
  ];
  const talk = (at: string, text: string) => ({
    captureTiming: { at, text, words: [] },
    speakerId: "speaker_0",
    text,
  });
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        talk(first, "I'll fix the shelf"),
        talk(second, "The shelf is up now"),
      ],
    }),
  });
  const { sources } = settings();
  setSettings({ sources: [...sources, "voice"] });
  const store = openStore();
  try {
    apply(
      store,
      pageFixture({
        conversations: [
          conversation("talk-1", {
            endAt: "2031-08-01T10:00:00.000Z",
            startAt: "2031-08-01T09:00:00.000Z",
          }),
        ],
        turns: [
          turnFixture(0, first, null, null, "talk-1", true),
          turnFixture(1, second, null, null, "talk-1", true),
        ],
      })
    );
    voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
    const read = await readSourceAgain({
      at: second,
      ref: `job-1:1@${second}`,
    });
    expect(read?.at).toBe(second);
    expect(read?.text).toContain("The shelf is up now");
    expect(read?.text).not.toContain("I'll fix the shelf");
  } finally {
    store.close();
    const { cursor, file } = storeFiles();
    for (const path of [cursor, file, `${file}-shm`, `${file}-wal`]) {
      rmSync(path, { force: true });
    }
    setSettings({ sources });
    server.close();
  }
});

// Regression case: observer-quotes-their-words
test("observer-quotes-their-words: summary-only quotes are dropped while their own words stay; citeUnitRefs rewrites unit citations", async () => {
  const readInRun = new Map<string, FreshRead>([
    [
      "ep_000000000001",
      { summary: "Plumber fixed the boiler.", text: "unrelated" },
    ],
    [
      "msg:whatsapp|m7",
      { summary: "Promised to pay", text: "No, let me pay for it." },
    ],
  ]);
  const cleaned = withoutLifeQuotesOn(
    [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "Plumber fixed the boiler.",
        ref: "ep_000000000001",
      },
      {
        at: "2026-12-02T09:01:00Z",
        quote: "No, let me pay for it.",
        ref: "msg:whatsapp|m7",
      },
    ],
    readInRun
  );
  expect(cleaned[0]?.quote).toBeUndefined();
  expect(cleaned[1]?.quote).toBe("No, let me pay for it.");
  expect(readInRun.get("ep_000000000001")?.record).toBe("derived");

  const cited = await citeUnitRefs(
    [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "We sent the invoice",
        ref: "unit_000000000001",
      },
    ],
    [],
    (req) =>
      Promise.resolve({
        fresh: { "msg:whatsapp|m42": { text: "We sent the invoice today." } },
        payload: {
          refs: ["msg:whatsapp|m42"],
          text: "We sent the invoice today.",
        },
        request: req,
        status: "ok",
      }),
    readInRun
  );
  expect(cited[0]?.ref).toBe("msg:whatsapp|m42");
});

// Regression case: matter-look-long-recording
test("matter-look-long-recording: what was said two hours in is read by its time, and a part cut short says where it stopped", () => {
  const start = Date.parse("2026-12-02T08:00:00.000Z");
  const lines = Array.from({ length: 1200 }, (_, i) => ({
    at: new Date(start + i * 6000).toISOString(),
    line: `P One: ${i === 1150 ? "there is your cash" : "and so we talked on ".repeat(5)}`,
    ref: `pendant-9:${i}@${new Date(start + i * 6000).toISOString()}`,
  }));
  const whole = recordingPartOf(lines, {});
  expect(whole.cutAt).toBeDefined();
  expect(whole.lines.some((l) => l.text.includes("cash"))).toBe(false);
  const rest = recordingPartOf(lines, { from: whole.cutAt });
  expect(rest.cutAt).toBeUndefined();
  expect(rest.lines.some((l) => l.text.includes("cash"))).toBe(true);
  expect(
    recordingPartOf(lines, { from: whole.cutAt, to: whole.cutAt }).lines.length
  ).toBeLessThan(12);
});
