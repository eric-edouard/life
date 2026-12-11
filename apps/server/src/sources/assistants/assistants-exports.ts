import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { writeWhole } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { OWNER_DATA_DIR } from "../../core/paths";
import { ShapeReport, shapeOf } from "../../core/shape-report";
import type { ExportDoor, JudgedImportPlan } from "../shared/contract";
import type { Assistant, Conversation } from "./assistants-parse";
import { formatOf, kept, parsedExport, pruned } from "./assistants-parse";

// His assistant exports as copies in his data: where they are kept, read back, and the door a new one comes in by.

/** Where an assistant's export copies are kept in his data. */
export const exportsDir = (source: Assistant, data = OWNER_DATA_DIR) =>
  join(data, "imports", source);

/** An export copy's file: `conversations.json`, or `conversations.<12 hex of its bytes>.json` for a later one. */
const COPY = /^conversations(\.[0-9a-f]{12})?\.json$/;

/** Whether an export copy is kept, from its file alone: a check that never parses an export, so it never throws. */
export const hasExportCopy = (source: Assistant, dir = exportsDir(source)) =>
  existsSync(dir) && readdirSync(dir).some((f) => COPY.test(f));

/** A file of a ChatGPT export too large for one: `conversations-000.json`, `-001`… */
const PART = /^conversations-\d+\.json$/;

/** An export folder's conversation files: its `conversations.json`, else a large ChatGPT export's parts by their number; none for anything else. */
function exportFilesOf(folder: string) {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    return [];
  }
  if (existsSync(join(folder, "conversations.json"))) {
    return ["conversations.json"];
  }
  return readdirSync(folder)
    .filter((f) => PART.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** An export folder's conversations as JSON, and the one file kept of them (`copy`): its `conversations.json`, or its parts joined. */
function exportJsonOf(folder: string, files = exportFilesOf(folder)) {
  if (files[0] === "conversations.json") {
    const copy = readFileSync(join(folder, files[0]));
    return { copy, json: JSON.parse(copy.toString("utf8")) as unknown };
  }
  const json = files.flatMap((f): unknown =>
    JSON.parse(readFileSync(join(folder, f), "utf8"))
  );
  return { copy: Buffer.from(JSON.stringify(json)), json };
}

/** An export folder's conversations: which assistant's they are, his messages only, and the one file kept of them (`copy`). */
export function readAssistantExport(folder: string) {
  const { copy, json } = exportJsonOf(folder);
  const source = formatOf(json);
  if (!source) {
    throw new Error(`${folder} is neither a claude.ai nor a ChatGPT export`);
  }
  return { conversations: parsedExport(source, json), copy, source };
}

const sameAssistantMessages = (a: Conversation | undefined, b: Conversation) =>
  a?.messages.length === b.messages.length &&
  b.messages.every(
    (m, i) => m.id === a.messages[i]?.id && m.text === a.messages[i]?.text
  );

/** Plans what importing `folder` into assistant `name` would change, merged across existing export copies. */
function planAssistantExport(
  name: Assistant,
  folder: string
): JudgedImportPlan {
  const { conversations, copy, source } = readAssistantExport(folder);
  if (source !== name) {
    throw new Error(`${folder} is a ${source} export, not ${name}`);
  }
  const copies = exportCopiesOf(source);
  const have = copies.find(
    (c) =>
      statSync(c.path).size === copy.length && readFileSync(c.path).equals(copy)
  );
  // Without the copy holding these bytes, so a rerun after a crash plans the same changes again.
  const others = copies.filter((c) => c !== have);
  const before = latestVersions(others);
  const after = latestVersions([
    ...others,
    exportCopyOf(have?.path ?? "", conversations),
  ]);
  const merged = pruned([...after.values()].map((v) => v.latest));
  const changed = [...after]
    .filter(
      ([id, v]) => !sameAssistantMessages(before.get(id)?.latest, v.latest)
    )
    .map(([id, v]) => ({ before: before.get(id)?.latest, now: v.latest }));
  return { after, changed, have: Boolean(have), merged, source };
}

/**
 * An assistant's export through `import`: a folder holding its conversations in its own format. Kept as a copy of its
 * own beside the older ones, never replacing or merging one; the import's judging (`memory/intake/imports.ts`) runs before.
 * ponytail: each check parses the export again (a one-off command); keep one parse if a large export is slow.
 */
export const assistantExportDoor = (name: Assistant): ExportDoor => ({
  isExport(folder) {
    const files = exportFilesOf(folder);
    return (
      files.length > 0 && formatOf(exportJsonOf(folder, files).json) === name
    );
  },
  judgeable: {
    isKeptText: kept,
    plan: (folder) => planAssistantExport(name, folder),
  },
  keep(folder) {
    const { copy } = exportJsonOf(folder);
    const dir = exportsDir(name);
    mkdirSync(dir, { recursive: true });
    const file = hasExportCopy(name, dir)
      ? `conversations.${digest("sha256", copy, 12)}.json`
      : "conversations.json";
    writeWhole(join(dir, file), copy);
    return {};
  },
  paused: (dirs) => unreadableCopiesOf(name, exportsDir(name, dirs.data)),
});

export interface Copy {
  conversations: Conversation[];
  path: string;
  updatedAt: string;
}

/** An export copy from its conversations: its update time is the newest any holds, which is where copy order starts. */
export const exportCopyOf = (
  path: string,
  conversations: Conversation[]
): Copy => ({
  conversations,
  path,
  updatedAt:
    conversations
      .map((c) => c.updatedAt)
      .sort()
      .at(-1) ?? "",
});

const memo = new Map<string, Copy & { mtime: number }>();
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

/**
 * The export copies kept for an assistant, in copy order, each with his messages and update times. Each is parsed once
 * per process (and again only when its file changes): a unit's `readBuiltFor` reads its source again. A copy whose
 * structure is not recognized is skipped, never a failed night: nothing is stored, and the next process (an update)
 * reads it again, so a fixed parser resumes it by itself.
 */
export function exportCopiesOf(source: Assistant, dir = exportsDir(source)) {
  if (!existsSync(dir)) {
    return [];
  }
  return inCopyOrder(
    readdirSync(dir)
      .filter((f) => COPY.test(f))
      .flatMap((f): Copy[] => {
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
          const copy = {
            ...exportCopyOf(
              path,
              parsedExport(source, JSON.parse(readFileSync(path, "utf8")))
            ),
            mtime: mtimeMs,
          };
          memo.set(path, copy);
          return [copy];
        } catch (error) {
          unreadable.set(path, {
            mtime: mtimeMs,
            report: reportUnknownCopy(source, f, error),
          });
          return [];
        }
      })
  );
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
