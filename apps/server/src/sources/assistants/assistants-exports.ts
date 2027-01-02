import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { MIN } from "../../core/clock";
import { sha256Hasher } from "../../core/hash";
import { log } from "../../core/log";
import { OWNER_DATA_DIR } from "../../core/paths";
import { ShapeReport, shapeOf } from "../../core/shape-report";
import type { ExportDoor, JudgedImportPlan } from "../shared/contract";
import type { Assistant, Conversation } from "./assistants-parse";
import { formatOf, kept, parsedExport, pruned } from "./assistants-parse";
import { PART, readAssistantRecords } from "./assistants-records";

// His assistant exports as copies in his data: where they are kept, read back, and the door a new one comes in by.

/** Where an assistant's export copies are kept in his data. */
export const exportsDir = (source: Assistant, data = OWNER_DATA_DIR) =>
  join(data, "imports", source);

/** An export copy's file: `conversations.json`, or `conversations.<12 hex of its bytes>.json` for a later one. */
const COPY = /^conversations(\.[0-9a-f]{12})?\.json$/;

/** Whether an export copy is kept, from its file alone: a check that never parses an export, so it never throws. */
export const hasExportCopy = (source: Assistant, dir = exportsDir(source)) =>
  existsSync(dir) && readdirSync(dir).some((f) => COPY.test(f));

/** An export folder's conversation files: its `conversations.json`, else a large ChatGPT export's parts by their number; none for anything else. */
export function exportFilesOf(folder: string) {
  if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return [];
  }
  if (existsSync(join(folder, "conversations.json"))) {
    return ["conversations.json"];
  }
  return readdirSync(folder)
    .filter((f) => PART.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Whose export a folder holds, from its first conversation; none for anything else. */
export const firstFormat = (folder: string): Assistant | undefined => {
  for (const file of exportFilesOf(folder)) {
    const records = readAssistantRecords(join(folder, file));
    try {
      const first = records.next();
      if (first.done !== true) {
        return formatOf([first.value]);
      }
    } finally {
      records.return(undefined);
    }
  }
  return undefined;
};

interface ReadExport {
  conversations: Conversation[];
  hash: string;
  source: Assistant;
}

const exportRecords = function* exportRecords(
  paths: string[],
  write: (part: Buffer | string) => void
): Generator {
  write("[");
  let separator = "";
  for (const path of paths) {
    const records = readAssistantRecords(path);
    for (const record of records) {
      write(separator + JSON.stringify(record));
      separator = ",";
      yield record;
    }
  }
  write("]");
};

/** A single file keeps its exact bytes. Numbered parts keep the canonical JSON of the joined array. */
const readExport = (
  paths: string[],
  source: Assistant,
  isJoined: boolean,
  fd?: number
): ReadExport => {
  const hash = sha256Hasher();
  const write = (part: Buffer | string): void => {
    hash.update(part);
    if (fd !== undefined) {
      writeFileSync(fd, part);
    }
  };
  const conversations: Conversation[] = [];
  const [first] = paths;
  const records =
    isJoined || first === undefined || first === ""
      ? exportRecords(paths, write)
      : readAssistantRecords(first, write);
  for (const record of records) {
    const parsed = parsedExport(source, [record]);
    if (fd === undefined) {
      conversations.push(...parsed);
    }
  }
  return { conversations, hash: hash.digest("hex"), source };
};

export const readAssistantExport = (
  folder: string,
  fd?: number
): ReadExport => {
  const source = firstFormat(folder);
  if (!source) {
    throw new Error(`${folder} is neither a claude.ai nor a ChatGPT export`);
  }
  const files = exportFilesOf(folder);
  return readExport(
    files.map((f) => join(folder, f)),
    source,
    files[0] !== "conversations.json",
    fd
  );
};

const HASH_LENGTH = 12;
const PRIVATE_MODE = 0o600;
const checkedHash = (
  folder: string,
  fd: number,
  name: Assistant,
  expected?: string
): string => {
  const { hash, source } = readAssistantExport(folder, fd);
  if (source !== name || (expected !== undefined && hash !== expected)) {
    throw new Error("Assistant export changed since planning");
  }
  return hash;
};
const keepCopy = (folder: string, name: Assistant, expected?: string): void => {
  const dir = exportsDir(name);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(temp, "wx", PRIVATE_MODE);
  try {
    const hash = checkedHash(folder, fd, name, expected);
    const file = hasExportCopy(name, dir)
      ? `conversations.${hash.slice(0, HASH_LENGTH)}.json`
      : "conversations.json";
    // A collision or concurrent import must never replace an existing copy.
    linkSync(temp, join(dir, file));
  } finally {
    closeSync(fd);
    rmSync(temp, { force: true });
  }
};

const sameAssistantMessages = (a: Conversation | undefined, b: Conversation) =>
  a?.messages.length === b.messages.length &&
  b.messages.every((m, i) => {
    const prev = a.messages[i];
    return prev !== undefined && m.id === prev.id && m.text === prev.text;
  });

/** Plans what importing `folder` into assistant `name` would change, merged across existing export copies. */
function planAssistantExport(
  name: Assistant,
  folder: string
): JudgedImportPlan {
  const { conversations, hash, source } = readAssistantExport(folder);
  if (source !== name) {
    throw new Error(`${folder} is a ${source} export, not ${name}`);
  }
  const copies = exportCopiesOf(source);
  const have = copies.find((c) => c.hash === hash);
  // Without the copy holding these bytes, so a rerun after a crash plans the same changes again.
  const others = copies.filter((c) => c !== have);
  const before = latestVersions(others);
  const after = latestVersions([
    ...others,
    exportCopyOf(have?.path ?? "", conversations, hash),
  ]);
  const merged = pruned([...after.values()].map((v) => v.latest));
  const changed = [...after]
    .filter(
      ([id, v]) => !sameAssistantMessages(before.get(id)?.latest, v.latest)
    )
    .map(([id, v]) => ({ before: before.get(id)?.latest, now: v.latest }));
  return {
    after,
    changed,
    isHeld: have !== undefined,
    merged,
    source,
    keep(): void {
      if (have === undefined) {
        keepCopy(folder, name, hash);
      }
    },
  };
}

/**
 * An assistant's export through `import`: a folder holding its conversations in its own format. Kept as a copy of its
 * own beside the older ones, never replacing or merging one; the import's judging (`memory/intake/imports.ts`) runs before.
 */
export const assistantExportDoor = (name: Assistant): ExportDoor => ({
  isExport(folder): boolean {
    try {
      return firstFormat(folder) === name;
    } catch (error) {
      if (error instanceof ShapeReport || error instanceof SyntaxError) {
        return false;
      }
      throw error;
    }
  },
  judgeable: {
    isKeptText: kept,
    plan: (folder) => planAssistantExport(name, folder),
  },
  keep(folder) {
    keepCopy(folder, name);
    return {};
  },
  paused: (dirs) => unreadableCopiesOf(name, exportsDir(name, dirs.data)),
});

export interface Copy {
  conversations: Conversation[];
  hash: string;
  path: string;
  updatedAt: string;
}

/** An export copy from its conversations: its update time is the newest any holds, which is where copy order starts. */
export const exportCopyOf = (
  path: string,
  conversations: Conversation[],
  hash: string
): Copy => ({
  hash,
  conversations,
  path,
  updatedAt:
    conversations
      .map((c) => c.updatedAt)
      .sort()
      .at(-1) ?? "",
});

const MEMO_IDLE_MS = 3 * MIN;
const memo = new Map<string, Copy & { mtime: number }>();
let memoIdleTimer: ReturnType<typeof setTimeout> | undefined;
const touchMemo = () => {
  clearTimeout(memoIdleTimer);
  if (memo.size === 0) {
    memoIdleTimer = undefined;
    return;
  }
  memoIdleTimer = setTimeout(() => {
    memo.clear();
    memoIdleTimer = undefined;
  }, MEMO_IDLE_MS);
  memoIdleTimer.unref();
};

const pruneMissing = (dir: string, present: ReadonlySet<string>) => {
  for (const path of memo.keys()) {
    if (dirname(path) === dir && !present.has(path)) {
      memo.delete(path);
    }
  }
  for (const path of unreadable.keys()) {
    if (dirname(path) === dir && !present.has(path)) {
      unreadable.delete(path);
    }
  }
};
/** Oldest first by the newest update each copy holds, never by name: the one definition of copy order. */
const inCopyOrder = (copies: Copy[]) =>
  [...copies].sort(
    (a, b) =>
      a.updatedAt.localeCompare(b.updatedAt) || a.path.localeCompare(b.path)
  );

/** The copies Life cannot read, by path: their mtime and shape. Skipped as they are, read again when the file or Life changes. */
const unreadable = new Map<string, { mtime: number; report: ShapeReport }>();

/** One copy Life does not recognize, said once and skipped: its shape alone (its own words never reach the log). */
function reportUnknownCopy(
  source: Assistant,
  file: string,
  error: unknown
): ShapeReport {
  const shape =
    error instanceof ShapeReport
      ? error.fields
      : shapeOf("assistant-export").fields;
  const report = shapeOf(shape.format, {
    ...shape,
    files: [file, ...shape.files],
  });
  log("run.error", { ...report.fields, source, step: "import.shape" });
  return report;
}

/** The shape reports of an assistant's copies Life cannot read now, each with when it was copied (`exportCopiesOf` finds them as it reads). */
function unreadableCopiesOf(source: Assistant, dir = exportsDir(source)) {
  exportCopiesOf(source, dir);
  return [...unreadable]
    .filter(([path]) => path.startsWith(join(dir, "/")))
    .map(([, { mtime, report }]) => ({
      at: new Date(mtime).toISOString(),
      report,
    }));
}

/** Filesystem/OS error codes that indicate a read failure rather than an unrecognized export format. */
const IO_ERROR_CODES = new Set([
  "EACCES",
  "EBUSY",
  "EIO",
  "EISDIR",
  "EMFILE",
  "ENFILE",
  "ENOENT",
  "ENOSPC",
  "EPERM",
  "EROFS",
]);

export const isIoError = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  IO_ERROR_CODES.has(error.code);

/**
 * The export copies kept for an assistant, in copy order, each with his messages and update times. Each is parsed once
 * per process (and again only when its file changes): a unit's `readBuiltFor` reads its source again. A copy whose
 * structure is not recognized is skipped, never a failed night: nothing is stored, and the next process (an update)
 * reads it again, so a fixed parser resumes it by itself. Filesystem I/O errors are rethrown rather than recorded as
 * shape reports.
 */
export function exportCopiesOf(source: Assistant, dir = exportsDir(source)) {
  if (!existsSync(dir)) {
    pruneMissing(dir, new Set());
    touchMemo();
    return [];
  }
  const files = readdirSync(dir).filter((f) => COPY.test(f));
  pruneMissing(dir, new Set(files.map((f) => join(dir, f))));
  const copies = inCopyOrder(
    files.flatMap((f): Copy[] => {
      const path = join(dir, f);
      const { mtimeMs } = statSync(path);
      const hit = memo.get(path);
      if (hit?.mtime === mtimeMs) {
        return [hit];
      }
      if (unreadable.get(path)?.mtime === mtimeMs) {
        return [];
      }
      try {
        const { conversations, hash } = readExport([path], source, false);
        const copy = {
          ...exportCopyOf(path, conversations, hash),
          mtime: mtimeMs,
        };
        memo.set(path, copy);
        return [copy];
      } catch (error) {
        if (isIoError(error)) {
          throw error;
        }
        unreadable.set(path, {
          mtime: mtimeMs,
          report: reportUnknownCopy(source, f, error),
        });
        return [];
      }
    })
  );
  touchMemo();
  return copies;
}

/**
 * Each conversation once: its latest version (the export says it was updated last; a tie goes to the later copy) with
 * the path of the copy holding it, and its first version. Where it sits is where the oldest copy holding it has it,
 * new ones following in their copy's order, so one copy reads exactly as itself.
 */
export function latestVersions(copies: Copy[]) {
  const versions = new Map<
    string,
    { first: Conversation; latest: Conversation; path: string }
  >();
  for (const { conversations, path } of inCopyOrder(copies)) {
    for (const c of conversations) {
      const have = versions.get(c.id);
      if (!have || c.updatedAt >= have.latest.updatedAt) {
        versions.set(c.id, { first: have?.first ?? c, latest: c, path });
      }
    }
  }
  return versions;
}
