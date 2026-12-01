// The export copies Life cannot read yet: a WhatsApp copy in `imports/whatsapp/` the archive has no rows for, or an
// assistant's export copy, whose parse throws a shape report (`core/shape-report.ts`). Worked out at read and never
// stored: the shape report alone leaves, never a word of his. Cached an hour, like the integrations' reads.

import { existsSync } from "node:fs";
import { cached } from "../core/cached";
import { MIN } from "../core/clock";
import { digest } from "../core/hash";
import type { SourceName } from "../core/names";
import type { Shape, ShapeReport } from "../core/shape-report";
import { openReadOnly } from "../core/sqlite";
import { wallClockAt } from "../memory/zones";
import { ARCHIVE, archiveDb } from "../sources/archived";
import {
  type Assistant,
  exportsDir,
  unreadableCopiesOf,
} from "../sources/assistants";
import {
  parseWhatsappLines,
  readWhatsappCopy,
  whatsappCopiesDir,
  whatsappCopyFiles,
} from "../sources/whatsapp-copy";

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

const ASSISTANTS: Assistant[] = ["claude", "chatgpt"];

/** An export row keeps its copy in its ID, including when it landed in a native chat. */
function archivedWhatsappCopies(archive: string) {
  const path = archiveDb("whatsapp", archive);
  const db = existsSync(path) ? openReadOnly(path) : undefined;
  try {
    const rows = db
      ?.query<{ origin: string }, []>(
        "select distinct substr(id, 1, instr(id, '/') - 1) as origin from messages where id glob 'export:*/*'"
      )
      .all();
    return new Set(rows?.map((r) => r.origin));
  } catch {
    // A store being written or not yet shaped: read the copies as ones without rows.
    return new Set<string>();
  } finally {
    db?.close();
  }
}

/** The WhatsApp copies with no export rows whose reads yield a shape report. */
const pausedWhatsappCopies = (dirs: PausedImportDirs) => {
  let copies: ReturnType<typeof whatsappCopyFiles>;
  try {
    copies = whatsappCopyFiles(whatsappCopiesDir(dirs.data));
  } catch {
    // The directory is absent or cannot be listed; there is no identifiable copy to report.
    return [];
  }
  if (!copies.length) {
    return [];
  }
  const archived = archivedWhatsappCopies(dirs.archive ?? ARCHIVE);
  return copies.flatMap(({ id, path }) => {
    if (archived.has(`export:${id}`)) {
      return [];
    }
    const read = readWhatsappCopy(path, (text, at) =>
      parseWhatsappLines(text, wallClockAt(at))
    );
    return "report" in read ? [read] : [];
  });
};

/** The assistant export copies whose parse throws a shape report, as their one reader finds them (parsed once). */
const pausedAssistantCopies = (dirs: PausedImportDirs) =>
  ASSISTANTS.flatMap((source) =>
    unreadableCopiesOf(source, exportsDir(source, dirs.data)).map((copy) => ({
      ...copy,
      source,
    }))
  );

const readPausedImports = (dirs: PausedImportDirs): PausedImport[] => {
  const found = new Map<string, PausedImport>();
  const add = (source: SourceName, at: string, report: ShapeReport) => {
    const { fields } = report;
    const id = digest("sha256", JSON.stringify(fields), 12);
    const was = found.get(id)?.at ?? "";
    found.set(id, {
      at: at > was ? at : was,
      digest: id,
      report: fields,
      source,
    });
  };
  for (const { at, report } of pausedWhatsappCopies(dirs)) {
    add("whatsapp", at, report);
  }
  for (const { at, report, source } of pausedAssistantCopies(dirs)) {
    add(source, at, report);
  }
  return [...found.values()];
};

/**
 * Every export copy Life cannot read now, with its shape report: the WhatsApp copies the archive has no rows for and
 * the assistant copies whose parse throws one. Cached an hour.
 */
export const pausedImportsNow = (dirs: PausedImportDirs = {}) =>
  cached(`paused imports ${JSON.stringify(dirs)}`, 60 * MIN, () =>
    readPausedImports(dirs)
  );
