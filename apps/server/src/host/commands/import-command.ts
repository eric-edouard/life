import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  dryImportFolder,
  exportSourceOf,
  extractZipExport,
  isMemoryImport,
  keepExport,
  NOT_AN_EXPORT,
} from "../../memory/intake/imports";
import { lockedWhenFree } from "../../memory/store/memory-lock";
import {
  ExportRefused,
  openZipArchive,
} from "../../sources/assistants/assistants-unpack";
import {
  continueAssistantImport,
  importAssistantExport,
  isZipFile,
  previewAssistantImport,
} from "../backups/assistant-import";
import { importData } from "../backups/import-data";
import { restore } from "../backups/restore";
import type { ImportedAssistant } from "../integrations/unfinished-imports";
import { ASSISTANTS } from "../integrations/unfinished-imports";
import { isSetUp } from "../setup/init";

// `bun life import`: every export comes in here. A Life export is restored; an assistant's goes through
// `backups/assistant-import.ts` (counted, judged, continued); any other goes to its source's own door.

const USAGE = `usage: bun life import <file or folder> [--dry] [--source ${ASSISTANTS.join("|")}] | --continue <${ASSISTANTS.join("|")}>`;
export const IMPORT_OPTIONS = [
  "--dry",
  "--source <assistant>",
  "--continue <assistant>",
] as const;
interface ImportOptions {
  continue?: string;
  dry?: boolean;
  source?: string;
}

const assistantOf = (name: string | undefined): ImportedAssistant | undefined =>
  ASSISTANTS.find((a) => a === name);

const say = (words: string) => process.stdout.write(`${words}\n`);

function requireSetUp() {
  if (!isSetUp()) {
    throw new ExportRefused(
      "Start Life first (or import a Life export): an export of his goes into a set-up Life"
    );
  }
}

/** Runs one assistant import to its end: 0 done, 1 stopped partway (Continue goes on). */
async function judged(run: () => Promise<{ isOver: boolean }>) {
  requireSetUp();
  const { isOver, ...summary } = await run();
  say(JSON.stringify(summary));
  return isOver ? 0 : 1;
}

async function restored(dir: string, isDry: boolean) {
  if (isDry) {
    throw new ExportRefused(
      "--dry counts an assistant export; a Life export is checked as it is imported"
    );
  }
  const r = await restore(dir);
  say(
    `Life: ${r.files} files imported, checked and counted.${typeof r.kept === "string" && r.kept.length > 0 ? ` The archive at ${r.kept} was kept as it was.` : ""}${r.notRestored ? ` Never restored: ${r.notRestored.files} files of ${r.notRestored.folder} (the embedded T3 server's folder).` : ""} Give by hand: ${Object.values(r.leftOut).flat().join("; ")}`
  );
  return 0;
}

async function runImport(
  path: string | undefined,
  opts: ImportOptions
): Promise<number> {
  const named = opts.continue ?? opts.source;
  const asked = assistantOf(named);
  const isDry = opts.dry === true;
  if (named !== undefined && (asked === undefined || asked === "")) {
    throw new ExportRefused(USAGE);
  }
  if (
    opts.continue !== undefined &&
    asked !== undefined &&
    asked !== "" &&
    path === undefined &&
    !isDry
  ) {
    return await judged(() => continueAssistantImport(asked));
  }
  if (path === undefined || opts.continue !== undefined) {
    throw new ExportRefused(USAGE);
  }
  if (
    (asked === undefined || asked === "") &&
    existsSync(join(path, "manifest.json"))
  ) {
    return await restored(path, isDry);
  }
  const source =
    asked !== undefined && asked !== "" ? undefined : exportSourceOf(path);
  const isZip =
    asked === undefined && source === undefined && (await isZipFile(path));
  if (isZip) {
    const dir = mkdtempSync(join(tmpdir(), "life-wa-zip-"));
    try {
      const found = await extractZipExport(path, dir, {
        openZip: openZipArchive,
      });
      if (found !== null) {
        if (isDry) {
          return await dryImportFolder(found.path, found.source);
        }
        requireSetUp();
        if (!isMemoryImport(found.source)) {
          return (await keepExport(found.path, found.source)).isRefused ? 2 : 0;
        }
        const summary = await lockedWhenFree(() =>
          importData(found.path, found.source)
        );
        say(JSON.stringify(summary));
        return summary.failed > 0 ? 1 : 0;
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
  if (
    (asked !== undefined && asked !== "") ||
    source?.exports.judgeable !== undefined ||
    isZip
  ) {
    if (!isDry) {
      return await judged(() => importAssistantExport(path, asked));
    }
    say(JSON.stringify(await previewAssistantImport(path, asked)));
    return 0;
  }
  if (!source) {
    throw new ExportRefused(NOT_AN_EXPORT);
  }
  if (isDry) {
    return await dryImportFolder(path, source);
  }
  requireSetUp();
  if (!isMemoryImport(source)) {
    return (await keepExport(path, source)).isRefused ? 2 : 0;
  }
  const summary = await lockedWhenFree(() => importData(path, source));
  say(JSON.stringify(summary));
  return summary.failed > 0 ? 1 : 0;
}

/** Refused in words with exit 2; what broke or stopped partway is logged, with exit 1. */
export async function importCommand(
  path: string | undefined,
  opts: ImportOptions
): Promise<number> {
  try {
    return await runImport(path, opts);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    if (error instanceof ExportRefused) {
      return 2;
    }
    log("run.error", { ...errorOf(error), step: "import" });
    return 1;
  }
}
