import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import * as memoryReads from "../../memory/index/memory-reads";
import {
  INSTRUCTIONS,
  OwnerInstruction,
} from "../../memory/matters/instructions";
import { PERSON_NOW_DIR } from "../../memory/pages/person-now-pass";
import { promptNameNow } from "../../memory/pages/situation-parts";
import * as peopleReads from "../../memory/people/read-people";
import * as schedule from "../../memory/runs/schedule";
import {
  CORRECTIONS,
  EPISODES,
  INDEX,
  situationPath,
  UNITS,
} from "../../memory/store/memory-paths";
import { writeUnits } from "../../memory/units/unit-writer";
import * as models from "../../models/llm";
import { HISTORIES } from "../../personal/histories";
import { addOnShownDerivedOf } from "../../personal/personal-add-ons";
import { Episode } from "../../records/episode";
import { madeBy, unit } from "../../test-data/record-fixtures";
import * as rows from "./matter-rows";
import {
  writePersonNowPages,
  personNowInputNow,
  withPhoneParts,
} from "./person-now-inputs";

// What the top of a page is written from, over test-data's Test Ana and Test Bakery and a stubbed model: the pass and the phone's
// read agree, and words he deletes, hides or switches off take it with them at once.

const ANA = "person:test-ana";
const BAKERY = "person:test-bakery";
const DAY = "2026-10-14";
const CHAT_EPISODE = "ep_aaaaaaaaaaaa";
const CALL_EPISODE = "ep_bbbbbbbbbbbb";
const CHAT_UNIT = "unit_aaaaaaaaaaaa";

const episode = (id: string, unitId: string): Episode => ({
  copies: [],
  day: DAY,
  end: null,
  id,
  importance: 2,
  madeBy,
  people: [{ ref: ANA, role: "with" }],
  place: null,
  schemaVersion: 1,
  start: `${DAY} 10:00`,
  title: "About the stall",
  units: [unitId],
  what: "Ana spoke of the stall.",
  within: null,
});
const story = (text: string) => {
  writeJson(join(HISTORIES, "test-ana.json"), {
    months: [],
    schemaVersion: 1,
    story: {
      built: "2026-10-20T03:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy,
      text,
      through: "2026",
    },
  });
};
const situation = (more: { cites: string[]; markdown: string }[] = []) => {
  writeJson(situationPath(ANA), {
    built: "2026-10-20T03:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameNow("memory-situation.v6") },
    parts: [
      { cites: [CHAT_EPISODE], markdown: "She asked about the beacon." },
      { cites: [CALL_EPISODE], markdown: "She opens the stall in spring." },
      ...more,
    ],
    schemaVersion: 2,
    shown: [],
    subject: ANA,
  });
};

const people = await peopleReads.readPeople();
const inputNow = (ref = ANA) => personNowInputNow(ref, people);
const Served = z.object({
  personNow: z
    .object({
      headline: z.string(),
      rows: z.array(z.object({ title: z.string() })),
    })
    .optional(),
});
/** The parts `personNowOf` would send, and what his phone gets beside them. */
const served = async (ref = ANA) => {
  const input = await inputNow(ref);
  const parts =
    input?.texts.find((t) => t.label === "situation")?.passages ?? [];
  return Served.parse(
    await withPhoneParts({ details: [], ref, situation: parts })
  );
};
const writeAll = () =>
  writePersonNowPages({ mayAsk: () => Promise.resolve(true) });
const instruct = (id: string, text: string, effect?: object) => {
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [
    OwnerInstruction.parse({
      at: "2026-10-01T08:00:00.000Z",
      id: `ins_${id.repeat(12)}`,
      said: text,
      schemaVersion: 2,
      scope: "everyone",
      text,
      ...(effect ? { effect } : {}),
    }),
  ]);
};

let ask = spyOn(models, "askOnce");
beforeEach(async () => {
  ask = spyOn(models, "askOnce").mockResolvedValue({
    headline: "The stall opens",
    lately: [],
    rows: [
      { date: "2026-10-01", kind: "coming", text: "", title: "Long past" },
      { date: null, kind: "open", text: "", title: "The keys" },
    ],
    text: "She opens it in spring.",
  });
  setSettings({ sources: ["whatsapp", "voice"] });
  await writeUnits(
    [DAY],
    [
      unit({
        date: DAY,
        id: CHAT_UNIT,
        people: ["person:me", ANA],
        refs: ["m1"],
        source: "whatsapp",
      }),
      unit({
        date: DAY,
        id: "unit_bbbbbbbbbbbb",
        key: "call-1",
        people: ["person:me", ANA],
        refs: ["m2"],
        source: "voice",
      }),
    ]
  );
  appendJsonl(join(EPISODES, `${DAY}.jsonl`), Episode, [
    episode(CHAT_EPISODE, CHAT_UNIT),
    episode(CALL_EPISODE, "unit_bbbbbbbbbbbb"),
  ]);
  situation();
});
afterEach(() => {
  ask.mockRestore();
  setSettings({ memory: null, personal: null });
  for (const path of [
    CORRECTIONS,
    EPISODES,
    HISTORIES,
    INDEX,
    INSTRUCTIONS,
    PERSON_NOW_DIR,
    situationPath(ANA),
    UNITS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

test("what the pass wrote is what his phone is served, without what has passed, and a source newly hidden takes it at once", async () => {
  expect((await writeAll()).written).toBe(1);
  const { personNow } = await served();
  expect(personNow?.headline).toBe("The stall opens");
  expect(personNow?.rows.map((r) => r.title)).toEqual(["The keys"]);
  await writeAll();
  expect(ask).toHaveBeenCalledTimes(1);

  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect((await served()).personNow).toBeUndefined();
  await writeAll();
  expect(JSON.stringify(ask.mock.calls.at(-1))).not.toContain("beacon");
  expect((await served()).personNow).toBeDefined();
});

test("his words alone and what to handle with care reach the page and write it again; an alert or a budget doesn't", async () => {
  await writeAll();
  instruct("a", "Tell me at once.", { about: "all", kind: "interrupt" });
  instruct("b", "At most 5 dollars.", { about: "all", kind: "budget" });
  instruct("c", "Alert me at once.", { about: ANA, kind: "alert" });
  expect((await served()).personNow).toBeDefined();
  await writeAll();
  expect(ask).toHaveBeenCalledTimes(1);

  instruct("d", "Leave the stall out of pages.");
  expect((await served()).personNow).toBeUndefined();
  await writeAll();
  expect(ask).toHaveBeenCalledTimes(2);
  const sent = JSON.stringify(ask.mock.calls.at(-1));
  expect(sent).toContain("Leave the stall out of pages.");
  expect(sent).not.toContain("5 dollars");
  expect((await served()).personNow).toBeDefined();

  instruct("e", "Her health.", { about: ANA, kind: "sensitive" });
  expect((await served()).personNow).toBeUndefined();
});

test("a message he deletes takes what was written from it before any pass runs, and the next pass its file", async () => {
  await writeAll();
  expect((await served()).personNow).toBeDefined();
  const request = { refs: [CHAT_UNIT], said: "forget that chat" };
  const preview = await deleteFromMemory(request, { addOnShownDerivedOf });
  await deleteFromMemory(
    { ...request, confirm: "confirm" in preview ? preview.confirm : "" },
    { addOnShownDerivedOf }
  );
  expect((await served()).personNow).toBeUndefined();
  expect(JSON.stringify((await inputNow()) ?? {})).not.toContain("beacon");

  ask.mockRejectedValue(new Error("no answer"));
  await writeAll();
  const file = join(PERSON_NOW_DIR, "test-ana.json");
  expect(existsSync(file) ? await Bun.file(file).text() : "").not.toContain(
    "The stall opens"
  );
});

test("switching the histories add-on off takes what was written from a part resting on the story", async () => {
  setSettings({ personal: { histories: { from: "2024-01" } } });
  story("You met at a market.");
  situation([{ cites: [`${ANA}/story`], markdown: "You met at a market." }]);
  await writeAll();
  expect(JSON.stringify(ask.mock.calls)).toContain("You met at a market.");
  expect((await served()).personNow).toBeDefined();
  setSettings({ personal: null });
  expect((await served()).personNow).toBeUndefined();
});

test("news keeps the last top up; a conversation of it no longer hers, or words deleted from it, take it away before any pass", async () => {
  const news = [{ cites: [CALL_EPISODE], markdown: "She found a van." }];
  await writeAll();
  situation(news);
  expect((await served()).personNow?.headline).toBe("The stall opens");

  // The chat was someone else's all along: her text drops its part, and so must what was written from it.
  const parts = [...news];
  const notHers = spyOn(memoryReads, "readEpisodesByIds").mockImplementation(
    (ids) =>
      [...ids].map((id) => ({
        ...episode(id, CHAT_UNIT),
        people: id === CHAT_EPISODE ? [] : episode(id, CHAT_UNIT).people,
      })) as ReturnType<typeof memoryReads.readEpisodesByIds>
  );
  try {
    expect(
      await withPhoneParts({ details: [], ref: ANA, situation: parts })
    ).not.toHaveProperty("personNow");
  } finally {
    notHers.mockRestore();
  }
  expect((await served()).personNow).toBeDefined();

  // Her newer text rests on the call alone, so only the deletion itself says the chat's words must go.
  const request = { refs: [CHAT_UNIT], said: "forget that chat" };
  const preview = await deleteFromMemory(request, { addOnShownDerivedOf });
  await deleteFromMemory(
    { ...request, confirm: "confirm" in preview ? preview.confirm : "" },
    { addOnShownDerivedOf }
  );
  expect(
    await withPhoneParts({ details: [], ref: ANA, situation: parts })
  ).not.toHaveProperty("personNow");
});

test("folding her into someone else hides what was written of her before any pass", async () => {
  await writeAll();
  const parts = (await inputNow())?.texts[0]?.passages ?? [];
  const folded = spyOn(peopleReads, "readPeople").mockResolvedValue({
    ...people,
    refOf: () => "person:test-ana-b",
  });
  try {
    expect(
      await withPhoneParts({ details: [], ref: ANA, situation: parts })
    ).not.toHaveProperty("personNow");
    await writeAll();
    expect(existsSync(join(PERSON_NOW_DIR, "test-ana.json"))).toBe(false);
  } finally {
    folded.mockRestore();
  }
});

test("nothing is written of him, of someone who reads as another now, or of someone with a story alone", async () => {
  expect(
    await personNowInputNow("person:me", people, [
      { cites: [], markdown: "You are well." },
    ])
  ).toBeUndefined();
  expect(
    await personNowInputNow("person:old-ana", {
      ...people,
      refOf: () => ANA,
    })
  ).toBeUndefined();
  setSettings({ personal: { histories: { from: "2024-01" } } });
  story("You met at a market.");
  rmSync(situationPath(ANA));
  expect(await inputNow()).toBeUndefined();
});

test("an organization with a project's text alone is written once, and again when that text changes", async () => {
  rmSync(situationPath(ANA));
  let markdown = "The shop is quoting the ovens.";
  const withProject = {
    ...people,
    truth: {
      ...people.truth,
      organizations: people.truth.organizations.map((o) =>
        `person:${o.id}` === BAKERY ? { ...o, projects: ["ovens"] } : o
      ),
    },
  };
  const noRows = await rows.readMatterRowsNow();
  const spies = [
    spyOn(peopleReads, "readPeople").mockResolvedValue(withProject),
    // The page's own read, which leaves out what he deleted or hid.
    spyOn(rows, "readMatterRowsNow").mockImplementation(() =>
      Promise.resolve({
        ...noRows,
        project: {
          goal: undefined,
          id: "ovens",
          name: "New ovens",
          situation: markdown ? [{ cites: [], markdown }] : [],
          status: "active",
        },
      })
    ),
  ];
  try {
    const bakery = async () =>
      Served.parse(
        await withPhoneParts({ details: [], ref: BAKERY, situation: [] })
      ).personNow;
    await writeAll();
    await writeAll();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(ask.mock.calls)).toContain("New ovens");
    expect(await bakery()).toBeDefined();
    markdown = "The ovens are in.";
    // News keeps the last one up until the next is written.
    expect((await bakery())?.headline).toBe("The stall opens");
    ask.mockResolvedValue({
      headline: "The ovens are in",
      lately: [],
      rows: [],
      text: "They bake.",
    });
    await writeAll();
    expect((await bakery())?.headline).toBe("The ovens are in");
    // Every step he hid is out of the page's read: the top of the page goes with them.
    markdown = "";
    expect(await bakery()).toBeUndefined();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("offline asks nothing and spends no try: back online, the page is written at once", async () => {
  const check = {
    credits: null,
    host: "model.test",
    installed: true,
    keys: [],
    online: false,
    signedIn: true,
  };
  const engine = spyOn(models, "readEngineCheck").mockResolvedValue(check);
  const headroom = spyOn(schedule, "readHeadroom").mockResolvedValue("spare");
  try {
    for (let i = 0; i < 3; i += 1) {
      await writePersonNowPages();
    }
    expect(ask).not.toHaveBeenCalled();
    engine.mockResolvedValue({ ...check, online: true });
    await writePersonNowPages();
    expect((await served()).personNow?.headline).toBe("The stall opens");
  } finally {
    engine.mockRestore();
    headroom.mockRestore();
  }
});
