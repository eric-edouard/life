import { expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";

import { linesOf } from "../../core/file-lines";
import { readSettings, setSettings } from "../../core/settings";
import { Published } from "../../records/publication";
import type { Unit } from "../../records/unit";
import {
  conversation as feedConversation,
  pageFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply, poll } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { heldDaysOf } from "../episodes/episodes";
import { loadTruth } from "../identity/read-truth";
import { PUBLICATIONS, UNITS } from "../store/memory-paths";
import { gather } from "./gather";
import { showFiles } from "./read-files";
import { readUnitDays, readUnits } from "./read-units";
import { sourceUnitsOf } from "./unit-rules";
import {
  diffUnits,
  publishTodayUnits,
  publishUnits,
  writeUnits,
} from "./unit-writer";
import type { Built } from "./units";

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
    await import("./passage-writer"),
    "preparePassages"
  ).mockReturnValue(
    Object.assign(() => undefined, { window: { from: day, to: day } })
  );
  const publish = (want: Unit[], failed: string[] = []) =>
    publishTodayUnits({
      built: want.map((u): Built => ({ messages: [], text: "", unit: u })),
      events: [],
      failed,
      read: { mail: 1, whatsapp: 1 },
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
    await import("./passage-writer"),
    "preparePassages"
  ).mockReturnValue(
    Object.assign(() => undefined, {
      window: { from: "2026-10-17", to: "2026-10-17" },
    })
  );
  const tick = (files: Parameters<typeof showFiles>[1]) => {
    const built = sourceUnitsOf(showFiles([event], files), () => null);
    const date = built[0]?.unit.date ?? "";
    return publishTodayUnits({
      built,
      events: [],
      failed: [],
      read: { whatsapp: 1 },
      window: {
        from: date,
        to: date,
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
  const server = voiceServer({ "/changes": () => pageFixture() });
  const store = openStore();
  apply(store, pageFixture({ conversations: [feedConversation("conv-1")] }));
  await poll(store, 0);
  store.close();
  try {
    setSettings({ sources: ["voice"] });
    const e = await gather(
      { from: "2026-10-20", to: "2026-10-21" },
      { resolve: () => null, truth: await loadTruth() }
    );
    expect(e.read).toEqual({ voice: 0 });
    await publishUnits(e);
    const line: unknown = JSON.parse(linesOf(PUBLICATIONS).at(-1) ?? "");
    expect(Published.parse(line).sources).toEqual(["voice"]);
  } finally {
    server.close();
    setSettings({ sources: before });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(WATCH, { force: true, recursive: true });
  }
});

test("retired Git evidence stays stored, readable for episodes, never treated as a missing live source", async () => {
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
    await gather(
      window,
      { resolve: () => null, truth: await loadTruth() },
      { files: false }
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
    expect((await publishTodayUnits(evidence)).written).toEqual([]);
    await publishUnits(evidence);
    expect(readUnitDays([date])).toEqual([git]);
    setSettings({ sources: [] });
    await publishUnits(await read());
    expect(readUnitDays([date])).toEqual([git]);
  } finally {
    setSettings({ sources });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
  }
});

test("voice-refold-night-keeps-units: nights refuse a partial feed until a caught-up poll", async () => {
  const before = readSettings().sources;
  const date = "2026-10-20";
  const window = { from: date, to: date };
  const kept: Unit = {
    date,
    end: `${date}T10:01:00.000Z`,
    hash: "0123456789abcdef",
    id: "unit_00000000000a",
    key: "c1",
    people: [],
    refs: ["job-1:0@2026-10-20T10:00:00.000Z"],
    schemaVersion: 1,
    source: "voice",
    start: `${date}T10:00:00.000Z`,
    stats: { chars: 10, fromMe: 1, items: 1 },
    title: "Conversation",
  };
  let more = true;
  const server = voiceServer({
    "/changes": () => pageFixture({ cursor: more ? "1" : "2", more }),
  });
  const store = openStore();
  try {
    setSettings({ sources: ["voice"] });
    await writeUnits([date], [kept]);
    const truth = await loadTruth();
    const night = () =>
      gather(window, { resolve: () => null, truth }, { files: false });
    const refusesNight = async () => {
      const e = await night();
      expect(e.failed).toEqual(["voice"]);
      await expect(publishUnits(e)).rejects.toThrow("sources failed: voice");
      expect(readUnitDays([date])).toEqual([kept]);
    };
    await refusesNight();
    await poll(store, 0);
    await refusesNight();
    // A restart still sees an incomplete projection.
    const reopened = openStore();
    expect(
      voiceDbOf(reopened).query("select refolding from feed_state").get()
    ).toEqual({ refolding: 1 });
    reopened.close();
    more = false;
    await poll(store, 0);
    expect((await night()).failed).toEqual([]);
  } finally {
    store.close();
    server.close();
    setSettings({ sources: before });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(WATCH, { force: true, recursive: true });
  }
});
