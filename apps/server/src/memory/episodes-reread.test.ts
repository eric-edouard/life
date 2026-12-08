import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readSettings, setSettings } from "../core/settings";
import { madeBy, unit, verdict } from "../test-data/record-fixtures";
import { EPISODES_PROMPT, episodes } from "./episodes";
import { gather } from "./gather";
import { appendVerdicts, EPISODES, MEMORY } from "./memory-files";
import { loadTruth } from "./read-truth";

// Regression case: empty-reread-keeps-day
test("empty-reread-keeps-day: a reread whose reply judges none of its new units fails and leaves the stored day as it was (#1852)", async () => {
  const { sources } = readSettings();
  const date = "2026-10-22";
  const a = unit({
    date,
    end: `${date}T09:00:00.000Z`,
    id: "unit_0000000000a1",
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  const oldMadeBy = { ...madeBy, prompt: "memory-episodes.v1" };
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
    units: [a.id],
    what: "Booked dinner.",
    within: null,
  })}\n`;
  const llm = await import("../models/llm");
  const ask = spyOn(llm, "askOnce").mockResolvedValue({});
  try {
    setSettings({ sources: [] });
    await Bun.write(path, previous);
    appendVerdicts([verdict(a, { madeBy: oldMadeBy })]);
    const evidence = {
      ...(await gather(
        { from: date, to: date },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [{ messages: [], text: "Booked dinner.", unit: a }],
    };
    expect(await episodes(evidence)).toMatchObject({ failed: 1, read: 0 });
    expect(await Bun.file(path).text()).toBe(previous);
    // Nor a reply judging only a unit it was shown as already judged.
    const b = { ...a, id: "unit_0000000000a2" };
    appendVerdicts([
      verdict(b, { madeBy: { ...madeBy, prompt: EPISODES_PROMPT } }),
    ]);
    ask.mockResolvedValue({
      verdicts: [{ id: b.id, importance: 2, reason: "r", type: "news" }],
    });
    const both = {
      ...evidence,
      built: [a, b].map((u) => ({ messages: [], text: "Booked.", unit: u })),
    };
    expect(await episodes(both)).toMatchObject({ failed: 1, read: 0 });
    expect(await Bun.file(path).text()).toBe(previous);
  } finally {
    ask.mockRestore();
    setSettings({ sources });
    rmSync(path, { force: true });
    rmSync(join(MEMORY, "verdicts.jsonl"), { force: true });
  }
});
