import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { readSettings, setSettings } from "../../core/settings";
import {
  INSTRUCTIONS,
  OwnerInstruction,
} from "../../memory/matters/instructions";
import { PERSON_PORTRAIT_DIR } from "../../memory/pages/person-portrait-pass";
import { promptNameNow } from "../../memory/pages/situation-parts";
import * as peopleReads from "../../memory/people/read-people";
import {
  EXCHANGE_COUNTS,
  situationPath,
} from "../../memory/store/memory-paths";
import * as models from "../../models/llm";
import { HISTORIES } from "../../personal/histories";
import { PERSONAS } from "../../personal/personas";
import { madeBy } from "../../test-data/record-fixtures";
import { writePersonNowPages } from "./person-now-inputs";
import {
  readPersonPortraitNow,
  writePersonPortraits,
} from "./person-portrait-inputs";

// What a portrait is told from, on whose engine, and when his phone may show it, over test-data's Test Ana.

const ANA = "person:test-ana";
const QUOTE = "the ribbon stays up until it rots";
const month = (summary: string) => ({
  built: "2026-10-20T03:00:00.000Z",
  inputs: "0123456789abcdef",
  madeBy,
  month: "2026-08",
  parts: [
    {
      quotes: [{ at: "2026-08-14T10:00:00.000Z", text: QUOTE, writer: "them" }],
      summary,
    },
  ],
});
const history = (summary: string, more: object = {}) => {
  writeJson(join(HISTORIES, "test-ana.json"), {
    months: [month(summary)],
    schemaVersion: 1,
    story: null,
    ...more,
  });
};
const situation = (markdown: string) => {
  writeJson(situationPath(ANA), {
    built: "2026-10-20T03:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameNow("memory-situation.v6") },
    parts: [{ cites: [ANA], markdown }],
    schemaVersion: 2,
    shown: [],
    subject: ANA,
  });
};
const instruct = (id: string, text: string, effect?: object) => {
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [
    OwnerInstruction.parse({
      at: clock().toISOString(),
      id: `ins_${id.repeat(12)}`,
      said: text,
      schemaVersion: 2,
      scope: "everyone",
      text,
      ...(effect ? { effect } : {}),
    }),
  ]);
};
const later = () => {
  setSystemTime(new Date(clock().getTime() + MIN));
};
const drawAll = () =>
  writePersonPortraits({ mayAsk: () => Promise.resolve(true) });
const shown = () => readPersonPortraitNow(ANA);
const sent = () => JSON.stringify(ask.mock.calls.at(-1));

const people = await peopleReads.readPeople();
const before = readSettings();
/** What the engine check says: whether Claude is signed in, whichever engine is asked about. */
let isClaudeSignedIn = true;
let claudeUsed = 10;
let isOnline = true;

let ask = spyOn(models, "askOnce");
let engineCheck = spyOn(models, "readEngineCheck");
let quota = spyOn(models, "quota");
beforeEach(() => {
  isClaudeSignedIn = true;
  claudeUsed = 10;
  isOnline = true;
  ask = spyOn(models, "askOnce").mockResolvedValue({
    about: {
      lines: [{ text: "Every fair.", title: "Hangs the ribbon" }],
      quote: { text: QUOTE },
      title: "Keeps what you win",
    },
    picture: null,
    years: [{ from: 2026, text: "The ribbon.", to: 2026 }],
  });
  engineCheck = spyOn(models, "readEngineCheck").mockImplementation((engine) =>
    Promise.resolve({
      credits: null,
      host: "example.com",
      installed: true,
      keys: [],
      online: isOnline,
      signedIn: engine !== "claude" || isClaudeSignedIn,
    })
  );
  quota = spyOn(models, "quota").mockImplementation((engine) =>
    Promise.resolve({
      resetsAt: null,
      used: engine === "claude" ? claudeUsed : 0,
    })
  );
  setSettings({
    engine: "claude",
    memoryTier: null,
    personal: { histories: { from: "2024-01" } },
    portraitEngine: null,
  });
  history("Your jam won the ribbon.");
  situation("She opens the stall in spring.");
  writeJson(EXCHANGE_COUNTS, {
    built: "2026-10-20T03:00:00.000Z",
    people: {},
    sources: [],
  });
});
afterEach(() => {
  setSystemTime();
  for (const spy of [ask, engineCheck, quota]) {
    spy.mockRestore();
  }
  setSettings({
    engine: before.engine ?? null,
    memoryTier: before.memoryTier ?? null,
    personal: null,
    portraitEngine: null,
  });
  for (const path of [
    EXCHANGE_COUNTS,
    HISTORIES,
    INSTRUCTIONS,
    PERSONAS,
    PERSON_PORTRAIT_DIR,
    situationPath(ANA),
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

test("a new situation redoes the person now alone; a month told again redraws the portrait", async () => {
  expect((await drawAll()).written).toBe(1);
  expect((await shown())?.about.quote).toEqual({
    at: "2026-08-14",
    by: people.partyOf(ANA).name,
    text: QUOTE,
  });
  expect(sent()).not.toContain("She opens the stall in spring.");

  situation("The stall is open.");
  await drawAll();
  expect(ask).toHaveBeenCalledTimes(1);
  history("Your pear jam won the ribbon.");
  await drawAll();
  expect(ask).toHaveBeenCalledTimes(2);
});

test("with OpenRouter as his main engine and no pick, nothing is read, asked or shown; his pick of Claude draws", async () => {
  await drawAll();
  expect(await shown()).toBeDefined();
  setSettings({ engine: "openrouter" });
  history("Your pear jam won the ribbon.");
  expect(await writePersonPortraits()).toEqual({ failed: 0, written: 0 });
  expect(engineCheck).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(await shown()).toBeUndefined();

  setSettings({ portraitEngine: "claude" });
  expect((await writePersonPortraits()).written).toBe(1);
  expect(await shown()).toBeDefined();
});

test("Claude signed out or over its reserve stops portraits while OpenRouter still writes the person now, and uses no try", async () => {
  setSettings({ engine: "openrouter", portraitEngine: "claude" });
  for (const stop of [
    () => {
      isClaudeSignedIn = false;
    },
    () => {
      claudeUsed = 99;
    },
  ]) {
    isClaudeSignedIn = true;
    claudeUsed = 10;
    stop();
    // Three passes: more than the tries a failure would have.
    for (let i = 0; i < 3; i += 1) {
      expect(await writePersonPortraits()).toEqual({ failed: 0, written: 0 });
    }
  }
  expect(ask).not.toHaveBeenCalled();
  await writePersonNowPages({ only: ANA });
  expect(ask).toHaveBeenCalledTimes(1);

  isClaudeSignedIn = true;
  claudeUsed = 10;
  expect(await writePersonPortraits()).toEqual({ failed: 0, written: 1 });
});

test("offline asks nothing and uses no try: back online, it is drawn at once", async () => {
  isOnline = false;
  for (let i = 0; i < 3; i += 1) {
    expect(await writePersonPortraits()).toEqual({ failed: 0, written: 0 });
  }
  expect(ask).not.toHaveBeenCalled();
  isOnline = true;
  expect(await writePersonPortraits()).toEqual({ failed: 0, written: 1 });
});

test("Claude dropped as the engine during a pass is sent nothing more", async () => {
  expect(
    await writePersonPortraits({
      mayAsk: () => {
        setSettings({ engine: "openrouter" });
        return Promise.resolve(true);
      },
    })
  ).toEqual({ failed: 0, written: 0 });
  // The same during a later reading, right before the call.
  setSettings({ engine: "claude" });
  let reads = 0;
  expect(
    await writePersonPortraits({
      mayAsk: () => {
        reads += 1;
        if (reads === 1) {
          setSystemTime(new Date(clock().getTime() + 6 * MIN));
        } else {
          setSettings({ engine: "openrouter" });
        }
        return Promise.resolve(true);
      },
    })
  ).toEqual({ failed: 0, written: 0 });
  expect(reads).toBe(2);
  expect(ask).not.toHaveBeenCalled();
});

test("an alert or a budget redraws nothing; his words alone redraw it; care asked for hides it at once", async () => {
  await drawAll();
  later();
  instruct("a", "Alert me at once.", { about: ANA, kind: "alert" });
  instruct("b", "At most 5 dollars.", { about: "all", kind: "budget" });
  await drawAll();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(await shown()).toBeDefined();

  instruct("c", "Leave the ribbon out of pages.");
  expect(await shown()).toBeDefined();
  await drawAll();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(sent()).toContain("Leave the ribbon out of pages.");
  expect(sent()).not.toContain("5 dollars");

  later();
  instruct("d", "His health.", { about: "person:test-ben", kind: "sensitive" });
  expect(await shown()).toBeDefined();
  instruct("e", "Her health.", { about: ANA, kind: "sensitive" });
  expect(await shown()).toBeUndefined();
  later();
  await drawAll();
  expect(await shown()).toBeDefined();
  later();
  instruct("f", "Everyone's money.", { about: "all", kind: "sensitive" });
  expect(await shown()).toBeUndefined();
});

test("care asked for about a name folded into her hides hers", async () => {
  await drawAll();
  later();
  instruct("a", "Her health.", {
    about: "person:test-ana-b",
    kind: "sensitive",
  });
  expect(await shown()).toBeDefined();
  const folded = spyOn(peopleReads, "readPeople").mockResolvedValue({
    ...people,
    refOf: (ref) => (ref === "person:test-ana-b" ? ANA : ref),
  });
  try {
    expect(await shown()).toBeUndefined();
  } finally {
    folded.mockRestore();
  }
});

test("histories off or the person folded into another hides it, and the next pass drops its file", async () => {
  const file = join(PERSON_PORTRAIT_DIR, "test-ana.json");
  await drawAll();
  setSettings({ personal: null });
  expect(await shown()).toBeUndefined();
  await drawAll();
  expect(existsSync(file)).toBe(false);

  setSettings({ personal: { histories: { from: "2024-01" } } });
  await drawAll();
  expect(await shown()).toBeDefined();
  const folded = spyOn(peopleReads, "readPeople").mockResolvedValue({
    ...people,
    refOf: () => "person:test-ana-b",
  });
  try {
    expect(await shown()).toBeUndefined();
    await drawAll();
    expect(existsSync(file)).toBe(false);
  } finally {
    folded.mockRestore();
  }
});

test("a persona joins it only while its add-on is on, and its quotes, whose writer it doesn't say, never do", async () => {
  writeJson(join(PERSONAS, "test-ana.json"), {
    built: "2026-10-20T03:00:00.000Z",
    gist: "Ana plans by doing.",
    inputs: "0123456789abcdef",
    lines: [
      {
        facet: "offers",
        quotes: [{ at: "2026-08-14T10:00:00.000Z", text: "take the van" }],
        text: "She lends her van.",
      },
    ],
    madeBy,
    page: ANA,
    schemaVersion: 2,
  });
  await drawAll();
  expect(sent()).not.toContain("Ana plans by doing.");
  setSettings({
    personal: { histories: { from: "2024-01" }, personas: {} },
  });
  await drawAll();
  expect(sent()).toContain("She lends her van.");
  expect(sent()).not.toContain("take the van");
  setSettings({ personal: { histories: { from: "2024-01" } } });
  expect(await shown()).toBeUndefined();
});

test("no portrait of him, of an organization, of someone with no month, or before the night has counted", async () => {
  history("", { months: [] });
  expect((await drawAll()).written).toBe(0);
  for (const id of ["me", "test-bakery"]) {
    writeJson(join(HISTORIES, `${id}.json`), {
      months: [month("Your jam won the ribbon.")],
      schemaVersion: 1,
      story: null,
    });
    const only = `person:${id}`;
    expect(
      await writePersonPortraits({ mayAsk: () => Promise.resolve(true), only })
    ).toEqual({ failed: 0, written: 0 });
    expect(await readPersonPortraitNow(only)).toBeUndefined();
  }
  history("Your jam won the ribbon.");
  rmSync(EXCHANGE_COUNTS);
  expect((await drawAll()).written).toBe(0);
  expect(ask).not.toHaveBeenCalled();
});
