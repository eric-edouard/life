import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import {
  readLatestMatterChanges,
  readMatterTitles,
} from "../../memory/matters/matter-titles";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { readPeople } from "../../memory/people/read-people";
import {
  CORRECTIONS,
  INDEX,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { buildIndex } from "../../test-data/build-index";
import { seedMatterEvents } from "../../test-data/test-matters";
import { ActivityPage } from "../../wire/overview";
import { ActivityWordsQuery, readActivityWords } from "./activity-page";

// Activity in words over a made-up log: what it may name, how it folds, and where a page ends.

const OPEN = "matter_0000000000e1";
const HIDDEN = "matter_0000000000e2";
const DELETED = "matter_0000000000e3";
const CARD = "dec_0000000000e1";
const TYPED = "dec_0000000000e2";
const AT = "2026-12-20T10:00:00.000Z";

let dir = "";
let minute = 0;
const at = () => {
  minute += 1;
  return new Date(
    Date.parse("2026-12-22T08:00:00.000Z") + minute * 60_000
  ).toISOString();
};
const line = (kind: string, own: object = {}) => ({ kind, time: at(), ...own });
const write = (...lines: object[]) =>
  writeFileSync(
    join(dir, "2026-12-22.jsonl"),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`
  );
const read = async (q: Record<string, string> = {}) =>
  ActivityPage.parse(await readActivityWords(ActivityWordsQuery.parse(q), dir));
const wordsIn = async (q?: Record<string, string>) =>
  (await read(q)).lines.map((l) => l.words);

const asked = (id: string, own: object = {}) => ({
  asker: "planner",
  at: AT,
  context: "Made up.",
  deadline: "2026-12-30T10:00:00.000Z",
  id,
  kind: "asked",
  onSilence: "wait",
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "wait", label: "Wait" },
  ],
  question: "Send the lake plan?",
  recommended: "send",
  schemaVersion: SCHEMA,
  title: "The lake plan",
  ...own,
});
const SCHEMA = SubmittedRequestEvent.options[0].shape.schemaVersion.value;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "words-"));
  minute = 0;
  const matter = (id: string, title: string, ref: string) => ({
    at: AT,
    id,
    primary: { at: AT, ref },
    title,
  });
  seedMatterEvents([
    matter(OPEN, "Plan the lake weekend", "msg:line|e1"),
    matter(HIDDEN, "A secret present", "msg:whatsapp|e2"),
    matter(DELETED, "An old quarrel", "msg:line|e3"),
  ]);
});
afterEach(() => {
  setSettings({ memory: null });
  for (const file of [CORRECTIONS, MATTER_LOG, OWNER_REQUESTS]) {
    rmSync(file, { force: true });
  }
  rmSync(dir, { force: true, recursive: true });
});

test("a task he deleted, or known only from a source he hid, has no name in Activity nor in Recent changes", async () => {
  write(
    ...[OPEN, HIDDEN, DELETED].map((matter) =>
      line("matter.written", { matter })
    ),
    line("agent-service.turn", {
      matter: HIDDEN,
      ok: true,
      outcome: "waited",
      phase: "ended",
    })
  );
  const people = await readPeople();
  expect((await wordsIn()).toSorted()).toEqual([
    "Updated: A secret present",
    "Updated: An old quarrel",
    "Updated: Plan the lake weekend",
    "Worked on: A secret present",
  ]);
  // What a hidden source's records are is read from the index.
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  await recordCorrection({
    cuts: [],
    kind: "deleted",
    refs: [DELETED],
    said: "0".repeat(64),
    withSources: false,
  });
  const shown = await read();
  expect(shown.lines.map((l) => [l.words, l.times])).toEqual([
    ["An agent did some work", 1],
    ["Updated a task", 2],
    ["Updated: Plan the lake weekend", 1],
  ]);
  expect(
    (await readLatestMatterChanges(4, people))?.map((m) => m.title)
  ).toEqual(["Plan the lake weekend"]);
  expect([
    ...(await readMatterTitles([OPEN, HIDDEN, DELETED], people)).keys(),
  ]).toEqual([OPEN]);
});

test("a card is named while its task and its chat may be, and a number is nobody's name", async () => {
  const draft = {
    channel: "whatsapp",
    text: "See you there",
    to: "Nadia Example",
  };
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse(asked(CARD, { draft, matter: OPEN })),
    SubmittedRequestEvent.parse(
      asked(TYPED, {
        draft: { ...draft, to: "+33600000000" },
        origin: "typed",
      })
    ),
  ]);
  write(
    line("requestForOwner.asked", { id: CARD }),
    line("draft.send", {
      channel: "whatsapp",
      id: `${CARD}.v1`,
      ok: true,
      outcome: "sent",
    }),
    line("requestForOwner.asked", { id: TYPED }),
    line("draft.send", {
      channel: "whatsapp",
      id: TYPED,
      ok: true,
      outcome: "sent",
    })
  );
  expect(await wordsIn()).toEqual([
    "Sent your message",
    "Sent a message you approved to Nadia Example",
    "Asked you to approve a message to Nadia Example",
  ]);
  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect(JSON.stringify(await wordsIn())).not.toContain("Nadia");
});

test("a card about a hidden source's message is not named, with neither a draft nor a task", async () => {
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse(asked(CARD, { subject: "msg:whatsapp|e9" })),
  ]);
  write(line("requestForOwner.asked", { id: CARD }));
  expect((await wordsIn()).join("\n")).toContain("Send the lake plan?");
  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect((await wordsIn()).join("\n")).not.toContain("lake plan");
});

test("the same thing again is counted, a conversation never is, and one sweep of the sources is one line", async () => {
  const observer = () => line("run.end", { step: "memory.matter-observer" });
  const spoken = (id: string) =>
    line("memory.units", { source: "voice", units: [id] });
  const swept = (source: string) =>
    line("source.read", { count: 1, ok: true, source });
  write(
    spoken("unit_1"),
    spoken("unit_2"),
    observer(),
    line("run.end", { step: "watch.index" }),
    observer(),
    ...["gmail", "line", "whatsapp", "gmail", "notes"].map(swept)
  );
  const { cursor, lines } = await read();
  expect(cursor).toBeNull();
  expect(lines.map((l) => [l.words, l.times, l.opens])).toEqual([
    ["Read Notes, Gmail and 2 more", 1, []],
    ["Checked for things that need you", 2, []],
    ["Recorded a conversation", 1, ["unit_2"]],
    ["Recorded a conversation", 1, ["unit_1"]],
  ]);
});

test("a page reads on past upkeep until something is said, and `full` holds every line as written", async () => {
  const upkeep = Array.from({ length: 450 }, () => line("perf.span"));
  write(line("offline"), ...upkeep);
  expect(await wordsIn()).toEqual(["This Mac was offline"]);
  const full = await read({ layer: "full" });
  expect([
    full.lines.length,
    full.lines[0]?.words,
    full.lines[0]?.raw.kind,
  ]).toEqual([100, "Background work", "perf.span"]);
  const next = await read({ cursor: full.cursor ?? "", layer: "full" });
  expect(next.lines[0]?.id).not.toBe(full.lines.at(-1)?.id);
});

test("a layer that is none, a broken cursor or another key is refused", () => {
  for (const q of [{ layer: "all" }, { cursor: "x" }, { limit: "9" }]) {
    expect(ActivityWordsQuery.safeParse(q).success).toBe(false);
  }
});
