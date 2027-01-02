import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import type { AskOnceOptions } from "../../models/contract/model-call";
import * as models from "../../models/llm";
import type { LocalPhotoCall } from "../../models/providers/local-photo";
import {
  askItemsOf,
  ICON_PICKS,
  iconInputsOf,
  iconNow,
  matterItemOf,
  readIconPicks,
  withIconPicks,
} from "./icon-picks";
import { ICON_CALLS_A_DAY, pickIcons, pickIconsOnArrival } from "./pick-icons";

// Life's icon picks, on a made-up model: each item's text says the key it means ("Matter n: key"), a text naming none
// gets null; a step that wants a line gets "Line: <its words>".

afterEach(() => rmSync(ICON_PICKS, { force: true }));

type NamedMatter = Parameters<typeof matterItemOf>[0] & { id: string };

const view = (name: string, more: Partial<NamedMatter> = {}): NamedMatter => ({
  id: `matter_${name.length}`,
  name,
  ...more,
});

const IconInput = z.object({
  items: z.array(
    z.object({
      ask: z.string().optional(),
      id: z.string(),
      matter: z.string().optional(),
      wantsLine: z.literal(true).optional(),
    })
  ),
});

/** A made-up model: one pick per item shown, from its text; the asks recorded. */
function fakeModel() {
  function answer(o: LocalPhotoCall): Promise<string>;
  function answer(o: AskOnceOptions, retried?: boolean): Promise<unknown>;
  function answer(o: AskOnceOptions | LocalPhotoCall): Promise<unknown> {
    const { items } = IconInput.parse(o.input);
    return Promise.resolve({
      icons: items.map((i) => ({
        icon: (i.matter ?? i.ask ?? "").split(": ")[1] ?? null,
        item: i.id,
        ...(i.wantsLine ? { line: `Line: ${i.ask}` } : {}),
      })),
    });
  }
  return spyOn(models, "askOnce").mockImplementation(answer);
}

/** The matters' items, as the night and the watcher give them. */
const itemsOf = (views: NamedMatter[]) => views.map(matterItemOf);

test("a matter's text is asked once: picks and nones are stored and read back", async () => {
  const ask = fakeModel();
  try {
    const lease = view("Matter 1: key", {
      goal: { text: "A new lease" },
    });
    const vague = view("Follow up");
    const twin = { ...lease, id: "matter_twin" };
    expect((await pickIcons(itemsOf([lease, vague, twin]))).picked).toBe(2);
    expect(ask).toHaveBeenCalledTimes(1);
    // One call, the second of one text never shown; the fallback never offered.
    const shown = JSON.stringify(ask.mock.calls[0]);
    expect(shown).not.toContain('"key":"folder"');
    const picks = readIconPicks();
    expect(iconNow(lease, picks)).toEqual({ by: "life", key: "key" });
    expect(iconNow(twin, picks)).toEqual({ by: "life", key: "key" });
    expect(iconNow(vague, picks)).toBeUndefined();
    expect(picks.get(iconInputsOf(matterItemOf(vague)))?.icon).toBeNull();
    // Asked again only when its text changes.
    await pickIcons(itemsOf([lease, vague]));
    expect(ask).toHaveBeenCalledTimes(1);
    const renamed = { ...lease, name: "Matter 1: home" };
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
    await import("../store/memory-lock"),
    "isLocked"
  ).mockReturnValue(true);
  let reads = 0;
  const bookAt = (stamp: string) => ({
    readOpen: () => {
      reads += 1;
      return Promise.resolve([view("Matter: key")]);
    },
    stamp,
  });
  const calls = spyOn(
    await import("../runs/run-log"),
    "readCallsToday"
  ).mockResolvedValue(ICON_CALLS_A_DAY);
  const online = spyOn(models, "isModelProviderReachable").mockResolvedValue(
    true
  );
  const ask = fakeModel();
  try {
    await pickIconsOnArrival([], bookAt("before"));
    expect(reads).toBe(0);
    locked.mockReturnValue(false);
    await pickIconsOnArrival([], bookAt("before"));
    expect(reads).toBe(1);
    expect(ask).not.toHaveBeenCalled();
    await pickIconsOnArrival([], bookAt("before"));
    expect(reads).toBe(1);
    calls.mockResolvedValue(0);
    await pickIconsOnArrival([], bookAt("changed"));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readIconPicks().size).toBe(1);
    await pickIconsOnArrival([], bookAt("picked"));
    expect(reads).toBe(3);
    await pickIconsOnArrival([], bookAt("picked"));
    expect(reads).toBe(3);
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    for (const mock of [locked, calls, online, ask]) {
      mock.mockRestore();
    }
  }
});

test("an ask gets its own icon; a your move card also its line as its title, a draft or a Life question none", async () => {
  const ask = fakeModel();
  try {
    const checks = [
      {
        draft: undefined,
        group: "your move",
        question: "Book the flu jab this week: health",
        title: "Book the flu jab",
      },
      {
        draft: undefined,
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
      {
        draft: undefined,
        group: "same person",
        question: "Same person?",
        title: "Ask: key",
      },
    ];
    expect(askItemsOf(checks)).toHaveLength(2);
    expect((await pickIcons(askItemsOf(checks))).picked).toBe(2);
    // Only the step is asked for a line.
    expect(JSON.stringify(ask.mock.calls[0])).toContain('"wantsLine":true');
    const [step, question, draft, life] = withIconPicks(
      checks,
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
