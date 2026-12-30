import { afterEach, expect, test } from "bun:test";

import { AGENT_SERVICE_ID } from "../../../../core/life-names";
import { setSettings, settings } from "../../../../core/settings";
import {
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import { apply } from "../../../../voice-server/voice-server-feed";
import { turnRef } from "../../../../voice-server/voice-turns";
import { ask } from "../../../acts/asks";
import { askConfirmedWake } from "./confirmed-wake";

// What a "That was me" releases when several turns were said. Made-up words.

type Who = "guest" | "his" | "unknown";
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

let n = 0;

/** A conversation of one recording a turn, 5 s apart, whose first turn he confirmed after its refusal. */
function said(
  turns: readonly (readonly [Who, string])[],
  over: Record<string, unknown> = {}
) {
  n += 1;
  const store = voiceStore();
  const at = (i: number) => new Date(Date.UTC(2026, 11, 1, n, 0, i * 5));
  const job = (i: number) => `confirmed-${n}-${i}`;
  const server = voiceServer(
    Object.fromEntries(
      turns.map(([, text], i) => [
        `/transcription-jobs/${job(i)}/transcript`,
        () => ({ turns: [{ speakerId: null, text }] }),
      ])
    )
  );
  closers.push(
    () => server.close(),
    () => store.close()
  );
  apply(
    store,
    pageFixture({
      turns: turns.map(([who, _text], i) => ({
        ...turnFixture(
          0,
          at(i).toISOString(),
          who === "unknown" ? null : who,
          who === "unknown" ? null : who,
          `c-${n}`,
          who === "his",
          who === "his" ? (i === 0 ? "owner" : "recognized") : null
        ),
        jobId: job(i),
      })),
    }),
    at(0).toISOString()
  );
  const ref = turnRef(job(0), 0, at(0).toISOString());
  const refused = ask(
    { at: at(0).toISOString(), quote: "", ref },
    {
      agent: AGENT_SERVICE_ID,
      confidence: "low",
      conversation: `c-${n}`,
      turnRefs: [ref],
      turns: [0],
      wakeTurnRef: ref,
      ...over,
    },
    "watch",
    "speaker not identified"
  );
  return {
    release: () =>
      askConfirmedWake(store, refused, { jobId: job(0), turnIndex: 0 }),
    turnRefOf: (i: number) => turnRef(job(i), 0, at(i).toISOString()),
  };
}

test("someone else's words stay out and his own after them stay in", async () => {
  const c = said([
    ["his", "Hey Life, order the paint"],
    ["guest", "and cancel the order"],
    ["his", "in blue"],
  ]);
  const released = await c.release();
  expect(released?.instruction?.quote).toBe(
    "Hey Life, order the paint in blue"
  );
  expect(released?.after).toMatchObject({
    interjected: true,
    ownerConfirmed: true,
  });
  expect(released?.instruction?.ref).toBe(c.turnRefOf(0));
});

test("a voice not known as his after the wake stays in by default, and refuses the release when every word must be his", async () => {
  const turns = [
    ["his", "Hey Life, order the paint"],
    ["unknown", "in blue"],
  ] as const;
  const { voice } = settings();
  closers.push(() => setSettings({ voice: voice ?? null }));
  expect((await said(turns).release())?.instruction?.quote).toBe(
    "Hey Life, order the paint in blue"
  );
  const strict = said(turns);
  setSettings({ voice: { ...settings().voice, heyLifeCheck: "everything" } });
  expect(await strict.release()).toBeUndefined();
});

test("words of a refused follow-up are asked as a continuation", async () => {
  const c = said([["his", "and also the brushes"]], {
    rootWakeStart: "2026-12-01T00:00:00.000Z",
    trigger: "continuation",
  });
  const released = await c.release();
  expect(released?.instruction?.quote).toBe("and also the brushes");
  expect(released?.after).toMatchObject({
    rootWakeStart: "2026-12-01T00:00:00.000Z",
    trigger: "continuation",
  });
});

test("words another ask already took are not asked again", async () => {
  const c = said([
    ["his", "Hey Life, order the paint"],
    ["his", "in blue"],
  ]);
  ask(
    { at: "2026-12-01T00:00:00.000Z", quote: "in blue", ref: c.turnRefOf(1) },
    { agent: AGENT_SERVICE_ID, confidence: "high" },
    "watch",
    "heard its wake"
  );
  expect(await c.release()).toBeUndefined();
});

test("released again, the same refusal asks nothing more", async () => {
  const c = said([["his", "Hey Life, order the paint"]]);
  expect(await c.release()).toBeDefined();
  expect(await c.release()).toBeUndefined();
});
