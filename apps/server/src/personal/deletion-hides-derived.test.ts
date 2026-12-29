import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import * as clocks from "../core/clock";
import { writeJson } from "../core/files";
import { appendJsonl } from "../core/jsonl";
import { setSettings } from "../core/settings";
import {
  communicationStylePath,
  readStyleOf,
  styleForChat,
} from "../memory/communication-styles/communication-style-read";
import { readCorrections } from "../memory/corrections/corrections";
import { shownKeyOf } from "../memory/corrections/deletions";
import { recordCorrection } from "../memory/corrections/record-corrections";
import { deleteFromMemory } from "../memory/delete-from-memory";
import { submitOwnerRequest } from "../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../memory/owner-requests/submitted-request-events";
import { isHiddenByDeletion } from "../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
import {
  PERSON_NOW_DIR,
  readPersonNow,
  writePersonNow,
} from "../memory/pages/person-now-pass";
import {
  PERSON_PORTRAIT_DIR,
  portraitInputOf,
  readPersonPortrait,
  writePersonPortrait,
} from "../memory/pages/person-portrait-pass";
import { storeReply } from "../memory/people/store-reply";
import { readDayRecord } from "../memory/reads/read-day";
import {
  COMMUNICATION_STYLES,
  CORRECTIONS,
  PAGES,
  READ_REPLIES,
  UNITS,
} from "../memory/store/memory-paths";
import { PERIOD_CURSORS } from "../memory/units/changed-periods";
import { writeUnits } from "../memory/units/unit-writer";
import * as models from "../models/llm";
import { Correction } from "../records/correction";
import type { ModelAnalysisResult } from "../records/model-analysis-result";
import { DAY_RECORD_READ } from "../records/model-analysis-result";
import type { Unit } from "../records/unit";
import { unit } from "../test-data/record-fixtures";
import {
  HISTORIES,
  hasStoryNow,
  histories,
  historyShownKeyOf,
  readHistory,
} from "./histories";
import { addOnShownDerivedOf } from "./personal-add-ons";
import { PERSONAS, personaShownKeyOf } from "./personas";

// regression case: deletion-hides-derived. What Life wrote from his words (a style's quotes, a day's record, someone's
// persona) goes with the words he deletes. Made-up people and lines throughout.

const DAY = "2026-10-14";
const BUILT = "2026-10-20T03:00:00.000Z";
const NOW = new Date("2026-10-25T09:00:00.000Z");
const HER = "person:test-ana";
const CHAT = "chat:whatsapp|120363@g.us";

const styleOf = (page: string, built = BUILT) => ({
  built,
  inputs: "0123456789abcdef",
  lines: [
    {
      kind: null,
      quotes: [{ at: `${DAY}T10:00:00.000Z`, text: "the secret beacon" }],
      text: "Short lines.",
      writer: "them",
    },
  ],
  madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
  page,
  schemaVersion: 2,
});
const recordOf = (day: string, at: string) =>
  ({
    at,
    day,
    inputs: "0".repeat(16),
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: "memory-day-record.v2",
      run: "r",
    },
    messages: ["ep_000000000001"],
    promptDigest: "0".repeat(16),
    read: DAY_RECORD_READ,
    reply: {
      headline: "A day",
      links: [],
      people: [],
      places: [],
      projects: [],
      summary: "Ana told you about the secret beacon.",
    },
    schemaVersion: 1,
    starts: [0],
  }) as ModelAnalysisResult;

afterEach(() => {
  restoreClock();
  for (const path of [
    COMMUNICATION_STYLES,
    CORRECTIONS,
    HISTORIES,
    OWNER_REQUESTS,
    join(PAGES, "people"),
    PERIOD_CURSORS,
    PERSON_NOW_DIR,
    PERSON_PORTRAIT_DIR,
    PERSONAS,
    READ_REPLIES,
    UNITS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

const LATER = "2026-10-26T03:00:00.000Z";
const BEN = "person:test-ben";

/** A whole chat-day or mail deleted through the one door, and what its line says was shown it. */
async function deleteDay(over: Partial<Unit>) {
  const day = over.date ?? DAY;
  const id = "unit_00000000beac";
  await writeUnits(
    [day],
    [
      unit({
        date: DAY,
        end: `${day}T10:20:00.000Z`,
        id,
        key: "491700000001@s.whatsapp.net",
        // As stored: the source's own name for her, never her page's id.
        people: ["person:me", "unknown:Test Ana"],
        refs: ["m1"],
        source: "whatsapp",
        start: `${day}T10:00:00.000Z`,
        ...over,
      }),
    ]
  );
  const ask = { refs: [id], said: "forget that chat" };
  const preview = await deleteFromMemory(ask, { addOnShownDerivedOf });
  const confirm = "confirm" in preview ? preview.confirm : "";
  await deleteFromMemory({ ...ask, confirm }, { addOnShownDerivedOf });
  return readCorrections().find((c) => c.kind === "deleted")?.shown ?? [];
}

let restoreClock = (): void => undefined;
beforeEach(() => {
  const clock = spyOn(clocks, "clock").mockReturnValue(NOW);
  restoreClock = () => {
    clock.mockRestore();
  };
  setSettings({
    personal: { histories: { from: "2024-01" } },
    sources: ["whatsapp", "gmail", "telegram"],
  });
  for (const page of [HER, BEN, CHAT]) {
    writeJson(communicationStylePath(page), styleOf(page));
  }
  for (const id of ["test-ana", "test-ben"]) {
    writeJson(join(PERSONAS, `${id}.json`), {});
    writeJson(join(HISTORIES, `${id}.json`), {
      months: [],
      schemaVersion: 1,
      story: {
        built: BUILT,
        inputs: "0123456789abcdef",
        madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
        text: "She told you about the secret beacon.",
        through: "2026",
      },
    });
  }
});

test("a deleted chat message takes the persona, the story, the style and the day's record it could be in, and leaves the others", async () => {
  for (const day of [DAY, "2026-10-17", "2026-10-18"]) {
    storeReply(recordOf(day, BUILT), `${day}T00:00:00.000Z`);
  }
  expect(readStyleOf(HER)).toBeDefined();
  expect(readDayRecord(DAY)).toBeDefined();
  expect(hasStoryNow(HER)).toBe(true);

  const shown = await deleteDay({});

  expect(shown).toContain(personaShownKeyOf(HER));
  expect(shown).not.toContain(personaShownKeyOf(BEN));
  expect(hasStoryNow(HER)).toBe(false);
  expect(readHistory(HER).story).toBeNull();
  expect(hasStoryNow(BEN)).toBe(true);
  expect(readStyleOf(HER)).toBeUndefined();
  expect(JSON.stringify(styleForChat(HER, () => []))).not.toContain("beacon");
  expect(readStyleOf(BEN)).toBeDefined();
  expect(readStyleOf(CHAT)).toBeDefined();
  // The three days after were shown its record; the fourth was not.
  expect(readDayRecord(DAY)).toBeUndefined();
  expect(readDayRecord("2026-10-17")).toBeUndefined();
  expect(readDayRecord("2026-10-18")).toBeDefined();

  // Made again since, they show again.
  writeJson(communicationStylePath(HER), styleOf(HER, LATER));
  storeReply(recordOf(DAY, LATER), `${DAY}T00:00:00.000Z`);
  expect(readStyleOf(HER)).toBeDefined();
  expect(readDayRecord(DAY)).toBeDefined();
});

test("a day only he wrote: the chat's person is hidden when known, everyone with a page when not", async () => {
  const his = {
    key: "491700000009@s.whatsapp.net",
    people: ["person:me"],
  };
  // Ben has a page; nothing here says he isn't who he wrote to.
  await Bun.write(join(PAGES, "people", "test-ben.md"), "# Test Ben\n");
  const all = await deleteDay(his);
  for (const page of [HER, BEN]) {
    expect(all).toContain(personaShownKeyOf(page));
    expect(all).toContain(historyShownKeyOf(page, "2026-10"));
    expect(readStyleOf(page)).toBeUndefined();
  }
  rmSync(CORRECTIONS, { force: true });

  mkdirSync(dirname(PERIOD_CURSORS), { recursive: true });
  const db = new Database(PERIOD_CURSORS);
  db.run(
    "create table chats (source text, chat text, first_at text, chat_name text, all_calls integer, senders text, he_wrote integer)"
  );
  db.run("insert into chats values ('whatsapp', ?, '', null, 0, ?, 1)", [
    his.key,
    JSON.stringify(["Test Ana"]),
  ]);
  db.close();
  const hers = await deleteDay(his);
  expect(hers).toContain(personaShownKeyOf(HER));
  expect(hers).not.toContain(personaShownKeyOf(BEN));
});

test("a chat the makers know with no one they know, a shop or a group, hides no one's text", async () => {
  await Bun.write(join(PAGES, "people", "test-ben.md"), "# Test Ben\n");
  const chats = [
    ["whatsapp", "491700000008@s.whatsapp.net", ["+491700000008"]],
    ["telegram", "room-1", ["one", "two", "three"]],
    ["gmail", "thread-9", ["shop@example.com"]],
  ] as const;
  mkdirSync(dirname(PERIOD_CURSORS), { recursive: true });
  const db = new Database(PERIOD_CURSORS);
  db.run(
    "create table chats (source text, chat text, first_at text, chat_name text, all_calls integer, senders text, he_wrote integer)"
  );
  for (const [source, chat, senders] of chats) {
    db.run("insert into chats values (?, ?, '', null, 0, ?, 1)", [
      source,
      chat,
      JSON.stringify(senders),
    ]);
  }
  db.close();
  for (const [source, key] of chats) {
    const shown = await deleteDay({ key, people: ["person:me"], source });
    for (const page of [HER, BEN]) {
      expect(shown).not.toContain(personaShownKeyOf(page));
    }
    expect(readStyleOf(HER)).toBeDefined();
    rmSync(CORRECTIONS, { force: true });
  }
});

test.each([
  ["by her handle", null, ["Test Ana", "a stranger"]],
  [
    "by the room's name alone",
    "Test Ana",
    ["@line_x:matrix.local", "a stranger"],
  ],
])(
  "a room that was 1:1 before someone else wrote there hides her: known %s",
  async (_, name, senders) => {
    await Bun.write(join(PAGES, "people", "test-ben.md"), "# Test Ben\n");
    mkdirSync(dirname(PERIOD_CURSORS), { recursive: true });
    const db = new Database(PERIOD_CURSORS);
    db.run(
      "create table chats (source text, chat text, first_at text, chat_name text, all_calls integer, senders text, he_wrote integer)"
    );
    db.run("insert into chats values ('telegram', 'room-2', '', ?, 0, ?, 1)", [
      name,
      JSON.stringify(senders),
    ]);
    db.close();
    const shown = await deleteDay({
      key: "room-2",
      people: ["person:me"],
      source: "telegram",
    });
    expect(shown).toContain(personaShownKeyOf(HER));
    expect(readStyleOf(HER)).toBeUndefined();
    expect(shown).not.toContain(personaShownKeyOf(BEN));
  }
);

test("a message on the 1st hides the month before too: its exchange may have started there", async () => {
  const shown = await deleteDay({ date: "2026-10-01" });
  expect(shown).toContain(historyShownKeyOf(HER, "2026-09"));
  expect(shown).toContain(historyShownKeyOf(HER, "2026-10"));
});

test("a group hides its own style, and a day only he wrote there no one's", async () => {
  await deleteDay({ key: "120363@g.us", people: ["person:me"] });
  expect(readStyleOf(CHAT)).toBeUndefined();
  expect(readStyleOf(HER)).toBeDefined();
});

test("a mail hides every address's style, and people only when it doesn't name its sender", async () => {
  writeJson(
    communicationStylePath("mail:shop@example.com"),
    styleOf("mail:shop@example.com")
  );
  await deleteDay({
    key: "thread-1",
    people: ["unknown:news@example.com"],
    source: "gmail",
  });
  expect(readStyleOf("mail:shop@example.com")).toBeUndefined();
  expect(readStyleOf(HER)).toBeDefined();
  rmSync(CORRECTIONS, { force: true });
  await deleteDay({ key: "thread-1", people: ["person:me"], source: "gmail" });
  expect(readStyleOf(HER)).toBeUndefined();
});

test("a deletion while a month is being read refuses that month: it was read from words now gone", async () => {
  rmSync(HISTORIES, { force: true, recursive: true });
  const line = {
    at: LATER,
    cuts: [],
    kind: "deleted" as const,
    oldHashes: [],
    refs: ["m1"],
    said: "0123456789abcdef",
    schemaVersion: 1 as const,
    shown: [],
    withSources: false,
  };
  const ask = spyOn(models, "askOnce").mockImplementation(() => {
    appendJsonl(CORRECTIONS, Correction, [line]);
    return Promise.resolve(
      JSON.parse(JSON.stringify({ quotes: [], summary: "The secret beacon." }))
    );
  });
  const pending = {
    commit: () => undefined,
    counts: { calls: 1, months: 1, people: 1, tokens: 1 },
    readAt: NOW,
    today: "2026-10-25",
    work: [
      {
        dropMonths: [],
        isWhole: false,
        months: [
          {
            calls: [
              {
                callParts: [],
                input: {
                  lines: ["[1] the secret beacon"],
                  month: "2026-09",
                  part: 1,
                  parts: 1,
                  with: "Test Ana",
                },
                quotable: [],
                shows: [],
              },
            ],
            inputs: "0123456789abcdef",
            month: "2026-09",
          },
        ],
        name: "Test Ana",
        ref: HER,
      },
    ],
  };
  try {
    await histories(pending);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readHistory(HER).months).toEqual([]);
    // Read after it, the same month is written; read before it, it is not even asked.
    await histories(pending);
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockResolvedValue({ quotes: [], summary: "They met." });
    await histories({ ...pending, readAt: new Date("2026-10-27T00:00:00Z") });
    expect(readHistory(HER).months.map((m) => m.month)).toEqual(["2026-09"]);
  } finally {
    ask.mockRestore();
  }
});

test("any deletion takes away the top of a page still up for a newer text", async () => {
  const inputOf = (markdown: string) => ({
    kind: "person" as const,
    name: "Test Ana",
    shownUnder: {
      addOns: [],
      hiddenSources: [],
      projects: [],
      situationPrompt: "p",
    },
    texts: [
      { label: "situation" as const, passages: [{ cites: [], markdown }] },
    ],
  });
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    headline: "The secret beacon",
    lately: [],
    rows: [],
    text: "She told you.",
  });
  const citesStand = () => true;
  try {
    await writePersonNow({
      citesStand,
      isEveryone: true,
      mayAsk: () => Promise.resolve(true),
      readInput: () => Promise.resolve(inputOf("The secret beacon.")),
      subjects: [HER],
    });
    const newer = inputOf("She is well.");
    expect(readPersonNow(HER, newer, citesStand)).toBeDefined();
    await deleteDay({});
    expect(readPersonNow(HER, newer, citesStand)).toBeUndefined();
  } finally {
    ask.mockRestore();
  }
});

test("any deletion hides every portrait until its material is read again; one whose material holds no less is back with no call", async () => {
  const material = (summary: string) => ({
    addOns: ["histories"],
    months: [{ month: "2026-09", parts: [{ quotes: [], summary }] }],
  });
  const about = { name: "Test Ben" };
  let input = portraitInputOf(material("Ben fixed the van."), [], about);
  const drawn = {
    about: {
      lines: [{ text: "Any van.", title: "Fixes things" }],
      quote: null,
      title: "Good with vans",
    },
    picture: null,
    years: [{ from: 2026, text: "The van.", to: 2026 }],
  };
  const ask = spyOn(models, "askOnce").mockResolvedValue(drawn);
  const standing = { addOnsOn: ["histories"] };
  const shown = () => readPersonPortrait(BEN, standing);
  const at = (instant: string) => {
    restoreClock();
    const clock = spyOn(clocks, "clock").mockReturnValue(new Date(instant));
    restoreClock = () => {
      clock.mockRestore();
    };
  };
  const pass = () =>
    writePersonPortrait({
      isEveryone: true,
      mayAsk: () => Promise.resolve(true),
      readInput: () => Promise.resolve(input),
      standingOf: () => Promise.resolve(standing),
      subjects: [BEN],
    });
  try {
    at("2026-10-24T09:00:00.000Z");
    await pass();
    expect(shown()).toBeDefined();

    // Ana's message: nothing says Ben's portrait never held it.
    at(NOW.toISOString());
    await deleteDay({});
    expect(shown()).toBeUndefined();
    at(LATER);
    await pass();
    expect(shown()).toBeDefined();
    expect(ask).toHaveBeenCalledTimes(1);

    // His month told again without the words that went: drawn again.
    input = portraitInputOf(material("Ben came by."), [], about);
    await pass();
    expect(ask).toHaveBeenCalledTimes(2);
  } finally {
    ask.mockRestore();
  }
});

test("a draft: the deletion's record alone takes it back, before its own line is written and whatever reopens it", async () => {
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "A made-up question.",
      deadline: "2026-10-27T09:00:00.000Z",
      onSilence: "wait",
      options: [
        { id: "yes", label: "Yes" },
        { id: "wait", label: "Wait" },
      ],
      question: "Write to her about the secret beacon?",
      title: "Write to her",
    },
    NOW
  );
  await recordCorrection({
    at: NOW.toISOString(),
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["obs_0000000000a1"],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [shownKeyOf.draft(id)],
    withSources: false,
  });
  const read = agentQuestionsNow(NOW).find((d) => d.id === id);
  expect(read?.state).toBe("withdrawn");
  expect(read && isHiddenByDeletion(new Set(), read)).toBe(true);
});
