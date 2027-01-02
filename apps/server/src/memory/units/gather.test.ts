import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { readSettings, setSettings } from "../../core/settings";
import { Correction } from "../../records/correction";
import type { FileEntry } from "../../records/file-entry";
import { ARCHIVE } from "../../sources/archive/archived";
import { copyWhatsapp } from "../../sources/whatsapp/whatsapp-copy";
import { whatsappFixture } from "../../test-data/store-fixtures";
import { loadTruth } from "../identity/read-truth";
import { CORRECTIONS, FILES, UNITS } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { gather } from "./gather";
import { readRawUnitDays, readUnitDays } from "./read-units";
import { publishUnits } from "./unit-writer";

// Midday in the test zone (Lagos), and still: a message minutes before "now" is on today's date whatever the real hour
// (they failed in the minutes after its midnight).
beforeEach(() => setSystemTime(new Date("2026-12-07T12:00:00.000Z")));
afterEach(() => setSystemTime());

const read = (ref: string): FileEntry => ({
  description: "a receipt for a made-up order",
  hash: "0123456789abcdef",
  ref,
  schemaVersion: 1,
  text: "MADE-UP SHOP, TOTAL 12.00",
});

test("a processing run shows a file he deleted as a tag, never its description", async () => {
  const before = readSettings().sources;
  const { add, now, source } = whatsappFixture();
  add(1, "P1", 1, null, 300, "Media/120@g.us/a/photo.jpg");
  copyWhatsapp(source, ARCHIVE, now);
  const entry = read("whatsapp:120@g.us/P1");
  writeFileSync(FILES, `${JSON.stringify(entry)}\n`);
  const day = localDate(new Date(now).toISOString());
  const window = { from: day, to: day };
  const run = async () =>
    await gather(
      window,
      { resolve: () => null, truth: await loadTruth() },
      { files: false }
    ).then((e) => e.built.map((b) => b.text).join("\n"));
  try {
    setSettings({ sources: ["whatsapp"] });
    if (entry.description === undefined) {
      throw new Error("expected file description");
    }
    expect(await run()).toContain(entry.description);
    // His word, as his door records it: the file's ref, `file:<ref>`.
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify(
        Correction.parse({
          at: new Date(now).toISOString(),
          kind: "deleted",
          refs: [`file:${entry.ref}`],
          said: "that goes",
          schemaVersion: 1,
          withSources: false,
        })
      )}\n`,
      { flag: "a" }
    );
    const after = await run();
    expect(after).not.toContain(entry.description);
    expect(after).toContain("[photo");
  } finally {
    setSettings({ sources: before });
    rmSync(FILES, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(ARCHIVE, { force: true, recursive: true });
  }
});

// Regression case: deleted-unit-never-rebuilt (the chat's words came back from its source, for the next model step to read).
test("deleted-unit-never-rebuilt: a chat-day he deleted whole is not gathered again, and its row stays out of every read", async () => {
  const before = readSettings().sources;
  const { add, now, source } = whatsappFixture();
  add(1, "P1", 0, "Made-up words about the harbour", 300);
  copyWhatsapp(source, ARCHIVE, now);
  const day = localDate(new Date(now).toISOString());
  const run = async () =>
    await gather(
      { from: day, to: day },
      { resolve: () => null, truth: await loadTruth() },
      { files: false }
    );
  try {
    setSettings({ sources: ["whatsapp"] });
    const first = await run();
    expect(first.built.map((b) => b.text).join("\n")).toContain("harbour");
    await publishUnits(first);
    const ids = first.built.map((b) => b.unit.id);
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify(
        Correction.parse({
          at: new Date(now).toISOString(),
          kind: "deleted",
          refs: ids,
          said: "that goes",
          schemaVersion: 1,
          withSources: false,
        })
      )}\n`
    );
    const after = await run();
    expect(after.built).toEqual([]);
    await publishUnits(after);
    expect(readUnitDays([day])).toEqual([]);
    expect(readRawUnitDays([day]).map((u) => u.id)).toEqual(ids);
  } finally {
    setSettings({ sources: before });
    rmSync(CORRECTIONS, { force: true });
    rmSync(ARCHIVE, { force: true, recursive: true });
    rmSync(UNITS, { force: true, recursive: true });
  }
});
