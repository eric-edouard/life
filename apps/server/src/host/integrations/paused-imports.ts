// The export copies Life cannot read yet, as each source's export door finds them (`ExportDoor.paused`), each with its
// shape report (`core/shape-report.ts`). Worked out at read and never stored: the shape report alone leaves, never a
// word of his. Cached an hour, like the integrations' reads.

import { cached } from "../../core/cached";
import { MIN } from "../../core/clock";
import { digest } from "../../core/hash";
import type { Shape } from "../../core/shape-report";
import type { SourceName } from "../../core/source-name";
import { SOURCES } from "../../memory/units/sources";

/** One export copy that cannot be read now: its source, its shape report, the report's digest, and when it was copied. */
export interface PausedImport {
  /** When its copy was made (the latest, for a report two copies share): the caretaker's "anything new since". */
  at: string;
  /** A hash of the report's JSON: the caretaker's event id is `import-paused:<digest>`. */
  digest: string;
  report: Shape;
  source: SourceName;
}

/** Where the copies and the archive are read: his data's own places, unless a test names others. */
export interface PausedImportDirs {
  archive?: string;
  data?: string;
}

const readPausedImports = (dirs: PausedImportDirs): PausedImport[] => {
  const found = new Map<string, PausedImport>();
  for (const { exports, name } of SOURCES) {
    for (const { at, report } of exports?.paused?.(dirs) ?? []) {
      const { fields } = report;
      const id = digest("sha256", JSON.stringify(fields), 12);
      const was = found.get(id)?.at ?? "";
      found.set(id, {
        at: at > was ? at : was,
        digest: id,
        report: fields,
        source: name,
      });
    }
  }
  return [...found.values()];
};

/** Every export copy Life cannot read now, with its shape report, as each source's export door finds them. Cached an hour. */
export const pausedImportsNow = (dirs: PausedImportDirs = {}) =>
  cached(`paused imports ${JSON.stringify(dirs)}`, 60 * MIN, () =>
    readPausedImports(dirs)
  );
