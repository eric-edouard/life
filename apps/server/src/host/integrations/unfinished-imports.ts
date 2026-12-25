import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import { held } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { SourceName } from "../../core/source-name";
import { SOURCES } from "../../memory/units/sources";

// Where an import of a judgeable assistant export stands, while it runs and after it stopped partway: one small file per
// assistant beside its unpacked export, gone once the import ends (`host/backups/assistant-import.ts` alone writes them).

/** The assistants whose exports he can import (every source whose export door is judgeable). */
export const ASSISTANTS: readonly SourceName[] = SOURCES.filter(
  (s) => s.exports?.judgeable !== undefined
).map((s) => s.name);
export type ImportedAssistant = SourceName;
const ASSISTANT_SET: ReadonlySet<string> = new Set(ASSISTANTS);

/** The imports' folder in Life's state: their records, their lock and the exports they unpacked. */
export const IMPORTS_DIR = join(LIFE_STATE_DIR, "imports");
/** Held for a whole import, its source as its note: one runs at a time. */
export const IMPORT_LOCK = join(IMPORTS_DIR, "import.lock");
/** A folder an import unpacked an export into: nothing else in `IMPORTS_DIR` is ever removed. */
export const UNPACKED = /^unpacked-[0-9a-f]{12}$/;

const UnfinishedImport = z.strictObject({
  /** The first and last day to collect when it ends, those of an import it took the place of included. */
  days: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).optional(),
  /** Conversations judged so far. */
  done: z.number().int().min(0),
  /** The unpacked export's folder, by name. */
  folder: z.string().regex(UNPACKED),
  source: z
    .string()
    .refine((s): s is ImportedAssistant => ASSISTANT_SET.has(s)),
  startedAt: z.iso.datetime(),
  /** Conversations this import judges in all. */
  total: z.number().int().min(0),
});
export type UnfinishedImport = z.infer<typeof UnfinishedImport>;

const recordOf = (source: ImportedAssistant) =>
  join(IMPORTS_DIR, `${source}.json`);

/** The import of `source` that hasn't ended; none once its export is gone. */
export function readUnfinishedImport(
  source: ImportedAssistant
): UnfinishedImport | undefined {
  const { data } = UnfinishedImport.safeParse(readJson(recordOf(source)));
  return data && existsSync(join(IMPORTS_DIR, data.folder)) ? data : undefined;
}
export const recordUnfinishedImport = (record: UnfinishedImport) =>
  writeJson(recordOf(record.source), record);
export const forgetUnfinishedImport = (source: ImportedAssistant) =>
  rmSync(recordOf(source), { force: true });

/** The assistant whose export is being imported now, by any process; null when none is. */
export const runningImport = () =>
  ASSISTANTS.find((a) => a === held(IMPORT_LOCK)?.note) ?? null;

/**
 * Where `source`'s import stands: `running` or `paused` (it stopped partway: Continue goes on), with how many
 * conversations are judged of how many; null when there is none. Cheap: two small files.
 */
export function assistantImportNow(
  source: ImportedAssistant
): { done: number; state: "paused" | "running"; total: number } | null {
  const isRunning = runningImport() === source;
  const record = readUnfinishedImport(source);
  return record
    ? {
        done: record.done,
        state: isRunning ? "running" : "paused",
        total: record.total,
      }
    : null;
}
