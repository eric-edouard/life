import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { clock, iso } from "../../core/clock";
import { CHARS_PER_TOKEN } from "../../core/engine";
import { held, releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { listUsdOf } from "../../core/prices";
import { readBackfillEngine } from "../../core/settings";
import {
  exportSourceOf,
  keepJudgeableExport,
  readImportCounts,
} from "../../memory/intake/imports";
import { lockedWhenFree } from "../../memory/store/memory-lock";
import { billingBasisOf, llmFor, providerOf } from "../../models/llm";
import {
  assistantLabelOf,
  ExportRefused,
  exportRefusalOf,
  unpackExport,
} from "../../sources/assistants/assistants-unpack";
import type { ImportPreview } from "../../wire/overview";
import type {
  ImportedAssistant,
  UnfinishedImport,
} from "../integrations/unfinished-imports";
import {
  ASSISTANTS,
  forgetUnfinishedImport,
  IMPORT_LOCK,
  IMPORTS_DIR,
  readUnfinishedImport,
  recordUnfinishedImport,
  runningImport,
  UNPACKED,
} from "../integrations/unfinished-imports";
import { importData } from "./import-data";

// Importing a ChatGPT or Claude export from a file he chose: unpacked into Life's own state, counted, then judged under
// memory's lock. What stops it (a kill, an update, an empty quota) leaves its record and its unpacked export, and
// Continue judges only what is left (`imported.jsonl` holds what is done).

const PRIVATE_DIR = 0o700;
/** Beside an unpacked folder: held by the process using it, so another one's cleanup leaves it alone. */
const lockOf = (folder: string) => join(IMPORTS_DIR, `${folder}.lock`);

function removeUnpacked(folder: string) {
  rmSync(join(IMPORTS_DIR, folder), { force: true, recursive: true });
  rmSync(lockOf(folder), { force: true });
}

/** Removes the folders imports left behind: only ones an import unpacked, that no process uses and no unfinished import needs. */
function removeLeftovers() {
  const needed = new Set(
    ASSISTANTS.map((a) => readUnfinishedImport(a)?.folder)
  );
  for (const name of readdirSync(IMPORTS_DIR)) {
    const folder = name.replace(/\.lock$/, "");
    if (UNPACKED.test(folder) && !needed.has(folder) && !held(lockOf(folder))) {
      removeUnpacked(folder);
    }
  }
}

/** Unpacks the export at `path` into a new folder of the imports'; a refused one leaves nothing. */
async function unpacked(path: string, asked?: ImportedAssistant) {
  mkdirSync(IMPORTS_DIR, { mode: PRIVATE_DIR, recursive: true });
  removeLeftovers();
  const folder = `unpacked-${randomBytes(6).toString("hex")}`;
  takeOwned(lockOf(folder));
  try {
    const dir = join(IMPORTS_DIR, folder);
    mkdirSync(dir, { mode: PRIVATE_DIR });
    const source = await unpackExport(path, dir, asked);
    return { counts: countsOf(dir), folder, source };
  } catch (error) {
    removeUnpacked(folder);
    throw error;
  }
}

/** Reads the export whole: a broken one is refused here, before anything of it is kept. */
function countsOf(dir: string) {
  try {
    return readImportCounts(dir);
  } catch (error) {
    throw exportRefusalOf(error);
  }
}

/** The plan an engine's calls are part of, as he knows it. */
const PLANS: Partial<Record<string, string>> = {
  claude: "Claude",
  codex: "ChatGPT",
};
/**
 * What each call reads beside the conversations (the prompt, who he is), and what the model writes per conversation, its
 * thinking included. ponytail: estimates, shown as "About"; recalibrate from a real import's `model.run` lines.
 */
const CALL_CHARS = 5000;
const WRITTEN_TOKENS = 150;

/** What judging uses, from the engine's own price; "Unknown" where Life has no price for the model it would run. */
export function importUsageOf(
  { calls, due, gistChars }: { calls: number; due: number; gistChars: number },
  llm = llmFor("fast", readBackfillEngine())
) {
  if (due === 0) {
    return "Nothing";
  }
  if (billingBasisOf(llm.engine) !== "meteredUsageCost") {
    const plan = PLANS[llm.engine];
    return plan !== undefined ? `Included in your ${plan} plan` : "Unknown";
  }
  const { pricedAs } = providerOf(llm.engine);
  // A route names its model first: only the model the price is for is priced.
  const usd =
    pricedAs !== undefined && llm.model.startsWith(`${pricedAs}@`)
      ? listUsdOf(pricedAs, iso(clock().getTime()).slice(0, 10), {
          cached: 0,
          input: (gistChars + calls * CALL_CHARS) / CHARS_PER_TOKEN,
          output: due * WRITTEN_TOKENS,
        })
      : undefined;
  if (usd === undefined) {
    return "Unknown";
  }
  return usd < 0.01 ? "Less than $0.01" : `About $${usd.toFixed(2)}`;
}

/** What the export at `path` would bring, or why it can't be imported; nothing is kept and no model is called. */
export async function previewAssistantImport(
  path: string,
  asked?: ImportedAssistant
): Promise<ImportPreview> {
  try {
    const { counts, folder, source } = await unpacked(path, asked);
    removeUnpacked(folder);
    return {
      can: "import",
      file: basename(path),
      known: counts.known,
      new: counts.new,
      source,
      usage: importUsageOf(counts),
    };
  } catch (error) {
    if (error instanceof ExportRefused) {
      return { can: "not", refused: error.message };
    }
    throw error;
  }
}

/** Runs `run` as the one import going on; refused in words while another is. */
async function alone<T>(source: ImportedAssistant, run: () => Promise<T>) {
  mkdirSync(IMPORTS_DIR, { mode: PRIVATE_DIR, recursive: true });
  const owner = takeOwned(IMPORT_LOCK, source);
  if (owner === null) {
    const running = runningImport();
    throw new ExportRefused(
      `Life is already importing${running !== null ? ` ${assistantLabelOf(running)}` : ""}. Try again when it is done.`
    );
  }
  try {
    return await run();
  } finally {
    releasePath(IMPORT_LOCK, owner);
  }
}

const unreadWordsOf = (n: number) =>
  `Life couldn’t read ${n} ${n === 1 ? "conversation" : "conversations"}. Everything else is imported.`;

/**
 * Judges what is left of `record`'s export once memory is free, and ends the import when nothing is. What the model
 * never answers for doesn't keep it open: a run whose calls all worked and judged nothing more is the last one, as is
 * the second in a row that judged nothing because calls failed (the first may be a lost connection). It then ends with
 * how many it couldn't read (`note`); they stay unjudged, so another import of his asks for them again.
 */
async function judgeRest(started: UnfinishedImport) {
  const dir = join(IMPORTS_DIR, started.folder);
  const source = exportSourceOf(dir);
  if (!source) {
    throw new ExportRefused(
      "Life can’t read this export any more. Add the file again."
    );
  }
  let record = started;
  let first: number | undefined;
  const end: { isRead: boolean } = { isRead: false };
  const save = (change: Partial<UnfinishedImport>) => {
    record = { ...record, ...change };
    try {
      recordUnfinishedImport(record);
    } catch (error) {
      // The count alone is late: what is judged is in memory already.
      log("run.error", { ...errorOf(error), step: "import.progress" });
    }
  };
  const result = await lockedWhenFree(() =>
    importData(
      dir,
      source,
      (left) => {
        first ??= left;
        const total = Math.max(record.total, left);
        save({ done: total - left, total });
      },
      (run) => {
        const left = "unjudged" in run ? run.unjudged : 0;
        const isStalled = left > 0 && left === first;
        end.isRead =
          left === 0 || (isStalled && (run.failed === 0 || record.hasStalled));
        save({ hasStalled: isStalled });
        return end.isRead;
      }
    )
  );
  const isOver = end.isRead && result.failed === 0;
  if (isOver) {
    forgetUnfinishedImport(record.source);
    removeUnpacked(record.folder);
    removeLeftovers();
  }
  const unread = "unjudged" in result ? result.unjudged : 0;
  return {
    ...result,
    isOver,
    note: isOver && unread > 0 ? unreadWordsOf(unread) : undefined,
  };
}

/** Keeps the copy of a paused import that stopped before it had one; an export Life can't read any more has none to keep. */
async function keepPaused({ folder }: UnfinishedImport) {
  await lockedWhenFree(() => {
    try {
      keepJudgeableExport(join(IMPORTS_DIR, folder));
    } catch (error) {
      log("run.error", {
        ...errorOf(exportRefusalOf(error)),
        step: "import.replace",
      });
    }
    return Promise.resolve();
  });
}

/** Imports the export at `path`. It waits for memory while the night or the watcher holds it. */
export async function importAssistantExport(
  path: string,
  asked?: ImportedAssistant
) {
  const source = asked ?? (await previewedSource(path));
  return await alone(source, async () => {
    const { counts, folder } = await unpacked(path, source);
    const record: UnfinishedImport = {
      done: 0,
      folder,
      hasStalled: false,
      source,
      startedAt: iso(clock().getTime()),
      total: counts.due,
    };
    // It takes the place of one that stopped partway: this import also judges what that one's kept copy still holds.
    const paused = readUnfinishedImport(source);
    if (paused) {
      try {
        await keepPaused(paused);
      } catch (error) {
        removeUnpacked(folder);
        throw error;
      }
    }
    recordUnfinishedImport(record);
    if (paused) {
      removeUnpacked(paused.folder);
    }
    return await judgeRest(record);
  });
}

/** Whose export `path` is, when he didn't say: the import's lock names its source. */
async function previewedSource(path: string): Promise<ImportedAssistant> {
  const { folder, source } = await unpacked(path);
  removeUnpacked(folder);
  return source;
}

/** Goes on with `source`'s import that stopped partway. */
export async function continueAssistantImport(source: ImportedAssistant) {
  return await alone(source, async () => {
    const record = readUnfinishedImport(source);
    if (!record) {
      throw new ExportRefused(
        `No ${assistantLabelOf(source)} import is waiting to continue.`
      );
    }
    return await judgeRest(record);
  });
}

/** Whether `path` is a .zip by its first bytes, whatever its name. */
export const isZipFile = async (path: string) =>
  existsSync(path) &&
  (await Bun.file(path)
    .slice(0, 2)
    .text()
    .catch(() => "")) === "PK";
