import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { readSettings, setSettings } from "../../core/settings";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import {
  communicationStylePath,
  readStyleOf,
} from "../communication-styles/communication-style-read";
import { readCorrections } from "../corrections/corrections";
import { deleteFromMemory } from "../delete-from-memory";
import { loadTruth } from "../identity/read-truth";
import {
  COMMUNICATION_STYLES,
  CORRECTIONS,
  MEMORY,
  PUBLICATIONS,
  UNITS,
} from "../store/memory-paths";
import { gather } from "./gather";
import { readUnitDays } from "./read-units";
import {
  hasReader,
  isDirect,
  kindOf,
  registerSource,
  sourceOf,
} from "./sources";
import { publishUnits, writeUnits } from "./unit-writer";

const DAY = "2026-10-14";
const BUILT = "2026-10-20T03:00:00.000Z";
const PLUGIN = "test-plugin-chat";
const PLUGIN_SOURCES_PATH = join(MEMORY, "plugin-sources.jsonl");

const pluginDescriptor = (
  name: string,
  kind: "chat" | "mail",
  label: string
): Descriptor => ({
  kind,
  label,
  name,
  onMap: false,
  read: () => [],
  silentAfter: 1,
});

const pluginUnit = (source: string, key = "room-1"): Unit => ({
  date: DAY,
  end: `${DAY}T10:05:00.000Z`,
  hash: "0123456789abcdef",
  id: "unit_0000000000a1",
  key,
  people: ["person:test-ana"],
  refs: [`m1@${DAY}T10:00:00.000Z`],
  schemaVersion: 1,
  source,
  start: `${DAY}T10:00:00.000Z`,
  stats: { chars: 18, fromMe: 1, items: 1 },
  title: "Plugin chat",
});

afterEach(() => {
  rmSync(PLUGIN_SOURCES_PATH, { force: true });
  rmSync(PUBLICATIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(UNITS, { force: true, recursive: true });
  rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });
});

test("gone plugin source keeps its unit and remembered kind across publish", async () => {
  const before = readSettings().sources;
  const unregister = registerSource(
    pluginDescriptor(PLUGIN, "mail", "Test Plugin Mail")
  );
  const unit = pluginUnit(PLUGIN);
  try {
    setSettings({ sources: [PLUGIN] });
    await writeUnits([DAY], [unit]);
    unregister();
    expect(() => kindOf(PLUGIN)).not.toThrow();
    expect(kindOf(PLUGIN)).toBe("mail");
    expect(sourceOf(PLUGIN).label).toBe("Test Plugin Mail");

    setSettings({ sources: [] });
    const truth = await loadTruth();
    const evidence = await gather(
      { from: DAY, to: DAY },
      { resolve: () => null, truth },
      { files: false }
    );
    await publishUnits(evidence);
    expect(readUnitDays([DAY])).toEqual([unit]);
  } finally {
    unregister();
    setSettings({ sources: before });
  }
});

test("gone plugin source with no remembered line reads as chat and damaged file never throws", () => {
  const unknown = "test-plugin-unknown";
  expect(() => kindOf(unknown)).not.toThrow();
  expect(kindOf(unknown)).toBe("chat");
  expect(hasReader(sourceOf(unknown))).toBe(false);

  // Directness follows the cannot-tell rule (`others <= 1`): a group with two others is not direct.
  expect(isDirect(unknown, "room-1", 0)).toBe(true);
  expect(isDirect(unknown, "room-1", 1)).toBe(true);
  expect(isDirect(unknown, "room-1", 2)).toBe(false);

  // A damaged line is skipped; a valid line after it still applies.
  mkdirSync(MEMORY, { recursive: true });
  writeFileSync(
    PLUGIN_SOURCES_PATH,
    `not json\n${JSON.stringify({ at: BUILT, kind: "mail", label: "Recovered", name: unknown })}\n`
  );
  expect(kindOf(unknown)).toBe("mail");
  expect(sourceOf(unknown).label).toBe("Recovered");
});

test("deleting words of a gone plugin unit removes them and hides its communication style", async () => {
  for (const remember of [true, false]) {
    rmSync(PLUGIN_SOURCES_PATH, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });

    const unregister = registerSource(
      pluginDescriptor(PLUGIN, "chat", "Test Plugin Chat")
    );
    const unit = pluginUnit(PLUGIN, "dm-ana");
    const stylePath = communicationStylePath("person:test-ana");
    writeJson(stylePath, {
      built: BUILT,
      inputs: "0123456789abcdef",
      lines: [
        {
          kind: null,
          quotes: [{ at: `${DAY}T10:00:00.000Z`, text: "secret beacon" }],
          text: "Short lines.",
          writer: "them",
        },
      ],
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: "person:test-ana",
      schemaVersion: 2,
    });
    try {
      await writeUnits([DAY], [unit]);
      if (!remember) {
        rmSync(PLUGIN_SOURCES_PATH, { force: true });
      }
      unregister();
      const target = unit.id;
      const ask = { refs: [target], said: "delete this" };
      const host = { addOnShownDerivedOf: () => Promise.resolve([]) };
      const preview = await deleteFromMemory(ask, host);
      if (!("confirm" in preview)) {
        throw new Error(
          `expected preview confirm, got ${JSON.stringify(preview)}`
        );
      }
      const done = await deleteFromMemory(
        { ...ask, confirm: preview.confirm },
        host
      );
      expect("deleted" in done || !("error" in done)).toBe(true);
      expect(readStyleOf("person:test-ana")).toBeUndefined();
      const deleted = readCorrections().find((c) => c.kind === "deleted");
      expect(deleted?.shown).toContain("communication-style:person:test-ana");
    } finally {
      unregister();
    }
  }
});
