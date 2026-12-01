import { expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { linesOf } from "../core/files";
import { readSettings, setSettings } from "../core/settings";
import { isPromptVersion } from "../models/prompt-parts";
import { Published } from "../records/publication";
import type { Unit } from "../records/unit";
import {
  conversation as feedConversation,
  pageFixture,
  voiceServer,
} from "../sources/store-fixtures";
import { apply, openStore, WATCH } from "../sources/voice-server";
import { EPISODES_PROMPT, episodes, heldDaysOf } from "./episodes";
import { gather } from "./gather";
import {
  appendVerdicts,
  EPISODES,
  MEMORY,
  PUBLICATIONS,
  readUnits,
  readUnitsOf,
  readVerdicts,
  UNITS,
  verdictOf,
} from "./memory-files";
import { showFiles } from "./message-files";
import { loadTruth } from "./read-truth";
import { unit as fixtureUnit, madeBy, verdict } from "./record-fixtures";
import {
  diffUnits,
  publishTodayUnits,
  publishUnits,
  writeUnits,
} from "./unit-writer";
import { type Built, sourceUnitsOf } from "./units";

/** The sources of the units in memory/units/, by day. */
const sourcesByDay = async () =>
  Object.fromEntries(
    Map.groupBy(await readUnits(), (u) => u.date)
      .entries()
      .map(([d, us]) => [d, us.map((u) => u.source)])
  );

test("today's sync writes its own sources' units, keeps lifelog's and a failed source's, and says when one went", async () => {
  expect(existsSync(UNITS)).toBe(false); // test data has no units: this test makes and removes them
  const day = "2026-10-25";
  const unit = (id: string, source: Unit["source"], title = "Team"): Unit => ({
    date: day,
    end: `${day}T09:00:00.000Z`,
    hash: "0123456789abcdef",
    id,
    key: `${id}@g.us`,
    people: [],
    refs: [`${source}:${id}`],
    schemaVersion: 1,
    source,
    start: `${day}T09:00:00.000Z`,
    stats: { chars: 40, fromMe: 1, items: 1 },
    title,
  });
  const voice = unit("unit_00000000000a", "voice");
  const chat = unit("unit_00000000000b", "whatsapp");
  const mail = unit("unit_00000000000c", "mail");
  const prepared = spyOn(
    await import("./passages"),
    "preparePassages"
  ).mockReturnValue((() => undefined) as never);
  const publish = (want: Unit[], failed: string[] = []) =>
    publishTodayUnits({
      built: want.map((u) => ({ unit: u })) as Built[],
      events: [],
      failed,
      read: { mail: 1, whatsapp: 1 } as never,
      window: { from: day, to: day },
    });
  try {
    await writeUnits([day], [voice, mail]);
    expect(await publish([chat], ["mail"])).toMatchObject({
      added: 1,
      hasGoneOrBack: false,
      removed: 0,
    });
    expect(await sourcesByDay()).toEqual({
      [day]: ["voice", "whatsapp", "mail"],
    });
    // Nothing new: nothing written, no passages, nothing to index.
    expect((await publish([chat], ["mail"])).written).toEqual([]);
    expect(prepared).toHaveBeenCalledTimes(1);
    // A chat-day whose every message was unsent: its unit goes, and the index is rebuilt whole.
    expect(await publish([], ["mail"])).toMatchObject({
      hasGoneOrBack: true,
      removed: 1,
    });
    expect(await sourcesByDay()).toEqual({ [day]: ["voice", "mail"] });
  } finally {
    prepared.mockRestore();
    rmSync(UNITS, { force: true, recursive: true });
  }
});

test("a unit dropped or taken back by a code rule counts as gone or back", () => {
  const u = {
    date: "2026-10-25",
    end: "2026-10-25T09:00:00.000Z",
    hash: "0123456789abcdef",
    id: "unit_00000000000d",
    key: "k",
    people: [],
    refs: ["whatsapp:k"],
    schemaVersion: 1,
    source: "whatsapp",
    start: "2026-10-25T09:00:00.000Z",
    stats: { chars: 1, fromMe: 1, items: 1 },
    title: "T",
  } as Unit;
  const dropped = { ...u, drop: "duplicate" } as Unit;
  expect(diffUnits([u], [dropped]).hasGoneOrBack).toBe(true);
  expect(diffUnits([dropped], [u]).hasGoneOrBack).toBe(true);
  expect(diffUnits([u], [u])).toMatchObject({
    dates: [],
    hasGoneOrBack: false,
  });
});

test("today's tick after a file was described writes the unit once with it, then nothing on a repeat", async () => {
  const event = {
    at: "2026-10-17T12:00:00.000Z",
    chat: "g@g.us",
    files: [{ mime: "image/jpeg", path: "/x.jpg", ref: "whatsapp:g@g.us/P1" }],
    fromMe: false,
    id: "whatsapp:g@g.us/P1",
    sender: "+33600000000",
    source: "whatsapp" as const,
    text: "￼",
  };
  const prepared = spyOn(
    await import("./passages"),
    "preparePassages"
  ).mockReturnValue((() => undefined) as never);
  const tick = (files: Parameters<typeof showFiles>[1]) => {
    const built = sourceUnitsOf(showFiles([event], files), () => null);
    return publishTodayUnits({
      built,
      events: [],
      failed: [],
      read: { whatsapp: 1 } as never,
      window: {
        from: built[0]?.unit.date as string,
        to: built[0]?.unit.date as string,
      },
    });
  };
  const known = new Map([
    [
      "whatsapp:g@g.us/P1",
      {
        description: "A beach.",
        hash: "0123456789abcdef",
        ref: "whatsapp:g@g.us/P1",
        schemaVersion: 1 as const,
      },
    ],
  ]);
  try {
    expect((await tick(new Map())).added).toBe(1);
    // The description landed after: the next tick changes the unit once.
    expect((await tick(known)).changed).toBe(1);
    expect((await tick(known)).written).toEqual([]);
  } finally {
    prepared.mockRestore();
    rmSync(UNITS, { force: true, recursive: true });
  }
});

test("a gather with the voice source on counts it under its name, and its publication line parses", async () => {
  const before = readSettings().sources;
  const server = voiceServer({});
  const store = openStore();
  apply(store, pageFixture({ conversations: [feedConversation("conv-1")] }));
  store.db.close();
  try {
    setSettings({ sources: ["voice"] });
    const e = await gather(
      { from: "2026-10-20", to: "2026-10-21" },
      { resolve: () => null, truth: await loadTruth() }
    );
    expect(e.read).toEqual({ voice: 0 });
    await publishUnits(e);
    const line = JSON.parse(linesOf(PUBLICATIONS).at(-1) ?? "");
    expect(Published.parse(line).sources).toEqual(["voice"]);
  } finally {
    server.close();
    setSettings({ sources: before });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(WATCH, { force: true, recursive: true });
  }
});

test("retired Git evidence stays stored but never reaches episode reading, even on mixed-source days", async () => {
  const { sources } = readSettings();
  const date = "2026-10-20";
  const git: Unit = {
    date,
    end: `${date}T10:00:00.000Z`,
    hash: "0123456789abcdef",
    id: "unit_00000000000f",
    key: "made-up-repo",
    people: [],
    refs: ["git:made-up-repo/1"],
    schemaVersion: 1,
    source: "git",
    start: `${date}T09:00:00.000Z`,
    stats: { added: 12, chars: 40, fromMe: 1, items: 1, removed: 3 },
    summary: "Change a label",
    title: "made-up-repo: 1 commit",
  };
  const window = { from: date, to: date };
  const read = async () =>
    gather(
      window,
      { resolve: () => null, truth: await loadTruth() },
      { files: false }
    );
  const ask = spyOn(await import("../models/llm"), "askOnce").mockResolvedValue(
    {}
  );
  try {
    await writeUnits([date], [git]);
    setSettings({ sources: ["git"] });
    const evidence = await read();
    expect(evidence.built).toEqual([
      {
        messages: [],
        text: "made-up-repo: 1 commit\nChange a label",
        unit: git,
      },
    ]);
    expect(evidence.read).toEqual({});
    expect(heldDaysOf([git], evidence).size).toBe(0);
    expect(await episodes(evidence)).toMatchObject({ calls: 0, units: 0 });
    const note: Built = {
      messages: [],
      text: "Booked a table",
      unit: {
        ...git,
        id: "unit_00000000000e",
        source: "notes",
        title: "Dinner",
      },
    };
    ask.mockResolvedValue({
      verdicts: [
        {
          id: note.unit.id,
          importance: 2,
          reason: "A dinner plan",
          type: "news",
        },
      ],
    });
    expect(
      await episodes({ ...evidence, built: [...evidence.built, note] })
    ).toMatchObject({ calls: 1, failed: 0, units: 1 });
    expect(verdictOf(readVerdicts(), note.unit)).toMatchObject({
      importance: 2,
      reason: "A dinner plan",
    });
    expect(
      isPromptVersion(
        verdictOf(readVerdicts(), note.unit)?.madeBy.prompt ?? "",
        EPISODES_PROMPT
      )
    ).toBe(true);
    expect(ask.mock.calls[0]?.[0].input).toMatchObject({
      units: [expect.objectContaining({ id: note.unit.id, source: "notes" })],
    });
    expect((await publishTodayUnits(evidence)).written).toEqual([]);
    await publishUnits(evidence);
    expect(readUnitsOf([date])).toEqual([git]);
    setSettings({ sources: [] });
    await publishUnits(await read());
    expect(readUnitsOf([date])).toEqual([git]);
  } finally {
    ask.mockRestore();
    rmSync(join(EPISODES, `${date}.jsonl`), { force: true });
    rmSync(join(MEMORY, "verdicts.jsonl"), { force: true });
    setSettings({ sources });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
  }
});

test("an incomplete replacement leaves the old day and verdicts intact, even after a successful first part", async () => {
  const { sources } = readSettings();
  const date = "2026-10-22";
  const a = fixtureUnit({
    date,
    end: `${date}T09:00:00.000Z`,
    id: "unit_0000000000a1",
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  const b = fixtureUnit({
    ...a,
    end: `${date}T10:00:00.000Z`,
    id: "unit_0000000000a2",
    start: `${date}T10:00:00.000Z`,
  });
  const oldMadeBy = { ...madeBy, prompt: "memory-episodes.v10" };
  const path = join(EPISODES, `${date}.jsonl`);
  const previous = `${JSON.stringify({
    copies: [],
    day: date,
    end: date,
    id: "ep_0000000000a1",
    importance: 2,
    madeBy: oldMadeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: date,
    title: "Dinner plans",
    units: [a.id, b.id],
    what: "Booked dinner.",
    within: null,
  })}\n`;
  const llm = await import("../models/llm");
  const ask = spyOn(llm, "askOnce").mockResolvedValue({});
  const budget = spyOn(llm, "callCharsOf").mockReturnValue(100);
  const answer = (u: Unit) => ({
    verdicts: [
      { id: u.id, importance: 2, reason: "A dinner plan", type: "news" },
    ],
  });
  try {
    setSettings({ sources: [] });
    await Bun.write(path, previous);
    appendVerdicts([
      verdict(a, { madeBy: oldMadeBy }),
      verdict(b, { madeBy: oldMadeBy }),
    ]);
    const evidence = {
      ...(await gather(
        { from: date, to: date },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [a, b].map((u) => ({
        messages: [],
        text: "Booked dinner.",
        unit: u,
      })),
    };
    expect(await episodes(evidence)).toMatchObject({
      calls: 1,
      failed: 1,
      missing: 2,
      read: 0,
    });
    expect(await Bun.file(path).text()).toBe(previous);
    budget.mockReturnValue(15);
    ask.mockResolvedValueOnce(answer(a));
    expect(await episodes(evidence)).toMatchObject({
      calls: 2,
      failed: 1,
      missing: 1,
      read: 0,
    });
    expect(await Bun.file(path).text()).toBe(previous);
    for (const u of [a, b]) {
      expect(verdictOf(readVerdicts(), u)?.madeBy).toEqual(oldMadeBy);
    }
    // A complete retry publishes the new day and both verdicts.
    ask.mockResolvedValueOnce(answer(a)).mockResolvedValueOnce(answer(b));
    expect(await episodes(evidence)).toMatchObject({
      calls: 2,
      failed: 0,
      missing: 0,
      read: 2,
    });
    expect(await Bun.file(path).text()).toBe("");
    for (const u of [a, b]) {
      expect(
        isPromptVersion(
          verdictOf(readVerdicts(), u)?.madeBy.prompt ?? "",
          EPISODES_PROMPT
        )
      ).toBe(true);
    }
  } finally {
    ask.mockRestore();
    budget.mockRestore();
    setSettings({ sources });
    rmSync(path, { force: true });
    rmSync(join(MEMORY, "verdicts.jsonl"), { force: true });
  }
});
