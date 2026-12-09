import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as models from "../models/llm";
import {
  askItemsOf,
  ICON_CALLS_A_DAY,
  ICON_PICKS,
  iconInputsOf,
  iconNow,
  matterItemOf,
  pickIcons,
  pickIconsOnArrival,
  readIconPicks,
  withIconPicks,
} from "./icon-picks";
import type { MatterView } from "./matters/matters";
import type { People } from "./who";

// Life's icon picks, on a made-up model: each item's text says the key it means ("Matter n: key"), a text naming none
// gets null; a step that wants a line gets "Line: <its words>".

afterEach(() => rmSync(ICON_PICKS, { force: true }));

const view = (name: string, more: Partial<MatterView> = {}) =>
  ({ id: `matter_${name.length}`, name, ...more }) as MatterView;

/** A made-up model: one pick per item shown, from its text; the asks recorded. */
function fakeModel() {
  return spyOn(models, "askOnce").mockImplementation((async (o: {
    input: {
      items: { ask?: string; id: string; matter?: string; wantsLine?: true }[];
    };
  }) => ({
    icons: o.input.items.map((i) => ({
      icon: (i.matter ?? i.ask ?? "").split(": ")[1] ?? null,
      item: i.id,
      ...(i.wantsLine ? { line: `Line: ${i.ask}` } : {}),
    })),
  })) as never);
}

/** The matters' items with no pick of his, as the night and the watcher give them. */
const itemsOf = (views: MatterView[]) =>
  views.filter((v) => !v.ownerIcon).map(matterItemOf);

test("a matter's text is asked once: picks and nones are stored and read back; his pick is never asked and wins", async () => {
  const ask = fakeModel();
  try {
    const lease = view("Matter 1: key", {
      goal: { at: "", by: "life", text: "A new lease" },
    });
    const vague = view("Follow up");
    const his = view("Matter 2: gift", { ownerIcon: "tools" });
    const twin = { ...lease, id: "matter_twin" } as MatterView;
    expect((await pickIcons(itemsOf([lease, vague, his, twin]))).picked).toBe(
      2
    );
    expect(ask).toHaveBeenCalledTimes(1);
    // One call, his matter and the second of one text never shown; the fallback never offered.
    const shown = JSON.stringify(ask.mock.calls[0]);
    expect(shown).not.toContain("Matter 2");
    expect(shown).not.toContain('"key":"folder"');
    const picks = readIconPicks();
    expect(iconNow(lease, picks)).toEqual({ by: "life", key: "key" });
    expect(iconNow(twin, picks)).toEqual({ by: "life", key: "key" });
    expect(iconNow(vague, picks)).toBeUndefined();
    expect(picks.get(iconInputsOf(matterItemOf(vague)))?.icon).toBeNull();
    expect(iconNow(his, picks)).toEqual({ by: "owner", key: "tools" });
    // Asked again only when its text changes.
    await pickIcons(itemsOf([lease, vague]));
    expect(ask).toHaveBeenCalledTimes(1);
    const renamed = { ...lease, name: "Matter 1: home" } as MatterView;
    expect(iconNow(renamed, readIconPicks())).toBeUndefined();
    await pickIcons(itemsOf([renamed]));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(iconNow(renamed, readIconPicks())).toEqual({
      by: "life",
      key: "home",
    });
  } finally {
    ask.mockRestore();
  }
});

test("a key not offered, an id not asked and a matter the reply leaves out store nothing: the next pass asks again", async () => {
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    icons: [
      { icon: "folder", item: "i1" },
      { icon: "key", item: "i9" },
    ],
  });
  try {
    const one = view("Matter 1: folder");
    const two = view("Matter 22: key");
    expect((await pickIcons(itemsOf([one, two]))).picked).toBe(0);
    expect(readIconPicks().size).toBe(0);
    await pickIcons(itemsOf([one, two]), 1);
    expect(ask).toHaveBeenCalledTimes(2);
  } finally {
    ask.mockRestore();
  }
});

test("a pass makes at most `calls` calls of 40 matters", async () => {
  const ask = fakeModel();
  try {
    const many = Array.from({ length: 90 }, (_, i) => view(`Matter ${i}: key`));
    expect((await pickIcons(itemsOf(many), 2)).picked).toBe(80);
    expect(ask).toHaveBeenCalledTimes(2);
  } finally {
    ask.mockRestore();
  }
});

test("the watcher skips a locked memory and the daily cap, asks open matters, then skips the unchanged book", async () => {
  const locked = spyOn(
    await import("./memory-lock"),
    "isLocked"
  ).mockReturnValue(true);
  const book = spyOn(
    await import("./matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    view("Matter: key", { open: true }),
    view("Ended: gift", { open: false }),
  ]);
  const stamp = spyOn(
    await import("../core/files"),
    "readChangeStamp"
  ).mockReturnValue("before");
  const calls = spyOn(
    await import("./run-log"),
    "readCallsToday"
  ).mockResolvedValue(ICON_CALLS_A_DAY);
  const online = spyOn(models, "isOnline").mockResolvedValue(true);
  const ask = fakeModel();
  const people = {} as People;
  try {
    await pickIconsOnArrival(people, []);
    expect(book).not.toHaveBeenCalled();
    locked.mockReturnValue(false);
    await pickIconsOnArrival(people, []);
    expect(book).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    await pickIconsOnArrival(people, []);
    expect(book).toHaveBeenCalledTimes(1);
    stamp.mockReturnValue("changed");
    calls.mockResolvedValue(0);
    await pickIconsOnArrival(people, []);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readIconPicks().size).toBe(1);
    stamp.mockReturnValue("picked");
    await pickIconsOnArrival(people, []);
    expect(book).toHaveBeenCalledTimes(3);
    await pickIconsOnArrival(people, []);
    expect(book).toHaveBeenCalledTimes(3);
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    for (const mock of [locked, book, stamp, calls, online, ask]) {
      mock.mockRestore();
    }
  }
});

test("an ask gets its own icon; a your move card also its line as its title, a draft or a Life question none", async () => {
  const ask = fakeModel();
  try {
    const checks = [
      {
        group: "your move",
        question: "Book the flu jab this week: health",
        title: "Book the flu jab",
      },
      {
        group: "agent question",
        question: "Which one: car",
        title: "Pick a hire car",
      },
      {
        draft: { app: "whatsapp" },
        group: "agent question",
        question: "Send this?",
        title: "Ask: key",
      },
      { group: "same person", question: "Same person?", title: "Ask: key" },
    ] as never[];
    expect(askItemsOf(checks)).toHaveLength(2);
    expect((await pickIcons(askItemsOf(checks))).picked).toBe(2);
    // Only the step is asked for a line.
    expect(JSON.stringify(ask.mock.calls[0])).toContain('"wantsLine":true');
    const [step, question, draft, life] = withIconPicks(
      checks as { group: string; question: string; title: string }[] as never,
      readIconPicks()
    );
    expect(step).toMatchObject({
      icon: "health",
      title: "Line: Book the flu jab this week: health",
    });
    expect(question).toMatchObject({ icon: "car", title: "Pick a hire car" });
    expect(draft).not.toHaveProperty("icon");
    expect(life).not.toHaveProperty("icon");
  } finally {
    ask.mockRestore();
  }
});
