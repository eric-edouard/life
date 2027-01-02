import type { Database } from "bun:sqlite";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

import {
  readJson,
  readJsonIfThere,
  stageBeside,
  whileBusy,
} from "../../core/files";
import { sha256Hasher, sha256Of } from "../../core/hash";
import {
  AGENT_SERVICE_STORE,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "../../core/paths";
import { SETTINGS } from "../../core/settings";
import { openReadOnly } from "../../core/sqlite";
import { ARCHIVED } from "../../memory/units/sources";
import {
  ARCHIVE,
  archiveCheckpointPath,
  archiveDb,
} from "../../sources/archive/archived";
import { storeFiles } from "../../voice-server/voice-store";
import { encryptPathsIfWindowsEncrypted } from "../platform/host-platform";
import { isEmpty } from "../setup/init";
import { migrateStagedRestore } from "../updates/startup-admission";
import { codeSavesPath } from "./code-saves";
import type { Manifest } from "./export";
import {
  EMBEDDED_T3_IN_EXPORT,
  FORMAT,
  isInProject,
  isMigrationBackupFile,
  linesIn,
  NEVER_RESTORED_PREFIXES,
  pathIn,
  readDataHead,
  rowsIn,
} from "./export";
import { rehomeRestoredAgentServiceNotes } from "./store-copies";

// A Life export (`stage`, export.ts) put back: a new install's data, state and archive, and the agent service's notes files at the
// paths its store names (refused over a different file there). All or nothing: refused at
// once over anything there (his data, an install's state, an archive that fails read-only content or media proof: the
// archive is never written to), every listed file checked, copied beside its place and counted, then moved in, his data
// last: his data there means a whole install (`isSetUp`). Files the manifest doesn't list are never copied. The manifest
// itself is trusted: this guards against a corrupt or changed copy, not someone forging both.

/** Where an import goes: this install's folders (a test gives its own). */
export interface Install {
  agentsRepo?: string;
  archive: string;
  data: string;
  state: string;
}
const HERE: Install = {
  archive: ARCHIVE,
  data: OWNER_DATA_DIR,
  state: LIFE_STATE_DIR,
};
type Part = "archive" | "data" | "state";

const short = (
  have: Record<string, number>,
  want: Record<string, number>,
  exact: boolean
) =>
  Object.entries(want)
    .filter(([t, n]) => (exact ? have[t] !== n : (have[t] ?? 0) < n))
    .map(([t]) => t);
const isPart = (value: string | undefined): value is Part =>
  value === "archive" || value === "data" || value === "state";
/** A manifest path's part (`data/x` is data's `x`; `notes/<asg>.md` an agent service notes file), and the path inside it; one that leaves its part is refused. */
const partOf = (p: string): { part: Part | "notes"; path: string } => {
  const [part, ...rest] = p.split("/");
  if (!(isPart(part) || part === "notes") || rest.includes("..")) {
    throw new Error(`${p} is no path of an export: nothing was changed`);
  }
  return { part, path: rest.join("/") };
};

/**
 * Puts project files in place, never over another file: made only where nothing is (`COPYFILE_EXCL`), one there with the
 * same bytes kept as it is. Any failure refuses the import and takes back the files this call made.
 */
// ponytail: a note edited between its hash and its removal is lost; a rename aside, then a check, if that bites.
export async function putRestoredFiles(
  places: readonly {
    from: string;
    sha256: string;
    to: string;
    isProject?: boolean;
  }[]
) {
  const made: (typeof places)[number][] = [];
  try {
    for (const n of places) {
      mkdirSync(dirname(n.to), { recursive: true });
      try {
        copyFileSync(n.from, n.to, constants.COPYFILE_EXCL);
        made.push(n);
      } catch (error) {
        if (
          !(
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "EEXIST"
          )
        ) {
          throw error;
        }
        if ((await sha256Of(n.to)) !== n.sha256) {
          throw new Error(
            `${n.to} holds ${n.isProject === true ? "another file" : "other notes"}: nothing was changed`,
            {
              cause: error,
            }
          );
        }
      }
    }
  } catch (error) {
    for (const n of made) {
      if ((await sha256Of(n.to).catch(() => null)) === n.sha256) {
        rmSync(n.to, { force: true });
      }
    }
    throw error;
  }
}

const quoteSql = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Type-preserving digest of one SQLite row across ordered column values, for read-only archive superset proof. */
function rowDigestOf(values: unknown[]) {
  const hash = sha256Hasher();
  for (const v of values) {
    if (v === null || v === undefined) {
      hash.update("N\0");
    } else if (v instanceof Uint8Array) {
      hash.update(`B:${v.byteLength}:`);
      hash.update(v);
      hash.update("\0");
    } else if (typeof v === "string") {
      const buf = Buffer.from(v, "utf8");
      hash.update(`S:${buf.byteLength}:`);
      hash.update(buf);
      hash.update("\0");
    } else if (
      typeof v === "number" ||
      typeof v === "boolean" ||
      typeof v === "bigint"
    ) {
      hash.update(`${typeof v}:${String(v)}\0`);
    } else {
      hash.update(`${typeof v}:${JSON.stringify(v)}\0`);
    }
  }
  return hash.digest("hex");
}

/** Proves read-only that `targetDb`'s `table` contains every exported row of `exportedDb`'s `table` by content digest. */
function proveArchiveTable(
  exportedDb: Database,
  targetDb: Database,
  relPath: string,
  table: string
) {
  const exportedCols = exportedDb
    .query<{ name: string }, []>(`pragma table_info(${quoteSql(table)})`)
    .all()
    .map((c) => c.name);
  const targetCols = new Set(
    targetDb
      .query<{ name: string }, []>(`pragma table_info(${quoteSql(table)})`)
      .all()
      .map((c) => c.name)
  );
  const mismatch = () =>
    new Error(
      `the archive's ${relPath} does not hold exported content (${table}): nothing was changed`
    );
  if (
    exportedCols.length === 0 ||
    exportedCols.some((c) => !targetCols.has(c))
  ) {
    throw mismatch();
  }
  const select = `select ${exportedCols.map(quoteSql).join(", ")} from ${quoteSql(table)}`;
  const need = new Map<string, number>();
  for (const row of exportedDb
    .query<Record<string, unknown>, []>(select)
    .iterate()) {
    const digest = rowDigestOf(exportedCols.map((c) => row[c]));
    need.set(digest, (need.get(digest) ?? 0) + 1);
  }
  if (need.size === 0) {
    return;
  }
  for (const row of targetDb
    .query<Record<string, unknown>, []>(select)
    .iterate()) {
    const digest = rowDigestOf(exportedCols.map((c) => row[c]));
    const left = need.get(digest);
    if (left === undefined) {
      continue;
    }
    if (left <= 1) {
      need.delete(digest);
      if (need.size === 0) {
        return;
      }
    } else {
      need.set(digest, left - 1);
    }
  }
  throw mismatch();
}

const readHomeserverGeneration = (
  stateDir: string,
  archiveDir: string | undefined,
  relPath: string
): string | undefined => {
  if (!relPath.endsWith(".sqlite")) {
    return undefined;
  }
  const bridge = relPath.slice(0, -".sqlite".length);
  const direct = readJson<{ homeserverId?: unknown }>(
    join(stateDir, `archive-${bridge}-gen.json`)
  );
  if (typeof direct?.homeserverId === "string" && direct.homeserverId !== "") {
    return direct.homeserverId;
  }
  if (archiveDir === undefined) {
    return undefined;
  }
  const scoped = readJson<{ homeserverId?: unknown }>(
    archiveCheckpointPath(`${bridge}-gen`, archiveDir)
  );
  return typeof scoped?.homeserverId === "string" && scoped.homeserverId !== ""
    ? scoped.homeserverId
    : undefined;
};

/** Proves read-only that a bridged archive's mutable `copied.stream` cursor is at or ahead of the export's (or reset on a newer homeserver generation). */
function proveCopiedCursor(
  exportedDb: Database,
  targetDb: Database,
  relPath: string,
  generations?: { exported?: string; target?: string }
) {
  const exported = exportedDb
    .query<{ n: number; stream: number | null }, []>(
      "select count(*) as n, max(stream) as stream from copied"
    )
    .get();
  if (!exported || exported.n === 0) {
    return;
  }
  const target = targetDb
    .query<{ stream: number | null }, []>(
      "select max(stream) as stream from copied"
    )
    .get();
  // A move onto a fresh homeserver resets `copied.stream` for the new generation while keeping all historical rows.
  const isGenerationReset =
    generations?.target !== undefined &&
    generations.target !== generations.exported;
  if (
    typeof exported.stream !== "number" ||
    typeof target?.stream !== "number" ||
    (target.stream < exported.stream &&
      !(isGenerationReset && target.stream >= 0))
  ) {
    throw new Error(
      `the archive's ${relPath} does not hold exported content (copied): nothing was changed`
    );
  }
}

/** Proves read-only that `gmail.sqlite`'s mutable `cursors` rows cover every exported account with monotonic `done`. */
function proveGmailCursors(
  exportedDb: Database,
  targetDb: Database,
  relPath: string
) {
  const exported = exportedDb
    .query<{ account: string; done: number }, []>(
      "select account, done from cursors"
    )
    .all();
  if (exported.length === 0) {
    return;
  }
  const target = new Map(
    targetDb
      .query<{ account: string; done: number }, []>(
        "select account, done from cursors"
      )
      .all()
      .map((r) => [r.account, r.done])
  );
  for (const row of exported) {
    const have = target.get(row.account);
    if (typeof have !== "number" || have < row.done) {
      throw new Error(
        `the archive's ${relPath} does not hold exported content (cursors): nothing was changed`
      );
    }
  }
}

/** Proves read-only that `targetPath` holds every exported row (and monotonic cursors) of `exportedPath`. */
function proveArchiveDb(
  exportedPath: string,
  targetPath: string,
  relPath: string,
  wantCounts: Record<string, number>,
  generations?: { exported?: string; target?: string }
) {
  if (!existsSync(targetPath)) {
    throw new Error(`the archive is missing ${relPath}: nothing was changed`);
  }
  const less = short(rowsIn(targetPath), wantCounts, false);
  if (less.length > 0) {
    throw new Error(
      `the archive's ${relPath} has fewer rows than exported (${less.join(", ")}): nothing was changed`
    );
  }
  const exportedDb = openReadOnly(exportedPath);
  const targetDb = openReadOnly(targetPath);
  try {
    for (const table of Object.keys(wantCounts)) {
      if (table === "copied") {
        proveCopiedCursor(exportedDb, targetDb, relPath, generations);
      } else if (table === "cursors") {
        proveGmailCursors(exportedDb, targetDb, relPath);
      } else {
        proveArchiveTable(exportedDb, targetDb, relPath, table);
      }
    }
  } finally {
    targetDb.close();
    exportedDb.close();
  }
}

/** Proves read-only that an occupied archive holds all exported DB content and required media files unchanged. */
async function proveOccupiedArchive(dir: string, m: Manifest, to: Install) {
  const toArchive = to.archive;
  const generationsOf = (relPath: string) => ({
    exported: readHomeserverGeneration(join(dir, "state"), undefined, relPath),
    target: readHomeserverGeneration(to.state, toArchive, relPath),
  });
  const checkedDbs = new Set<string>();
  for (const f of m.files) {
    const { part, path } = partOf(f.path);
    if (part !== "archive") {
      continue;
    }
    const exportedFile = join(dir, f.path);
    // Verify the exported file itself before comparing the occupied archive against it.
    if ((await sha256Of(exportedFile)) !== f.sha256) {
      throw new Error(`${f.path} is not as exported: nothing was changed`);
    }
    const wantCounts = m.counts.rows[f.path];
    if (wantCounts) {
      proveArchiveDb(
        exportedFile,
        join(toArchive, path),
        path,
        wantCounts,
        generationsOf(path)
      );
      checkedDbs.add(f.path);
      continue;
    }
    const targetFile = join(toArchive, path);
    if (!existsSync(targetFile)) {
      throw new Error(`the archive is missing ${path}: nothing was changed`);
    }
    if ((await sha256Of(targetFile)) !== f.sha256) {
      throw new Error(
        `the archive's ${path} does not match exported media: nothing was changed`
      );
    }
  }
  for (const [p, want] of Object.entries(m.counts.rows)) {
    const { part, path } = partOf(p);
    if (part === "archive" && !checkedDbs.has(p)) {
      proveArchiveDb(
        join(dir, p),
        join(toArchive, path),
        path,
        want,
        generationsOf(path)
      );
    }
  }
}

/**
 * Refuses at once when the import would write over something; whether the archive is there already (then kept, never
 * written to). A state file left by an earlier try that failed while moving in passes when it is the export's own.
 */
async function refusal(dir: string, m: Manifest, to: Install) {
  if (m.format !== FORMAT) {
    throw new Error(
      `an export of format ${m.format}: this Life reads ${FORMAT}`
    );
  }
  if (!isEmpty(to.data)) {
    throw new Error(`${to.data} is not empty: nothing was changed`);
  }
  // Even an install mark absent from the export must not already exist.
  for (const file of [
    SETTINGS,
    codeSavesPath(),
    codeSavesPath(undefined, "items"),
    ...Object.values(storeFiles()),
  ]) {
    const path = pathIn(LIFE_STATE_DIR, file);
    const at = join(to.state, path);
    if (existsSync(at) && !m.files.some((f) => f.path === `state/${path}`)) {
      throw new Error(`${at} holds another file: nothing was changed`);
    }
  }
  const there = ARCHIVED.some((s) => existsSync(archiveDb(s.name, to.archive)));
  if (!(there || isEmpty(to.archive))) {
    throw new Error(
      `${to.archive} holds files but no store: nothing was changed`
    );
  }
  if (there) {
    await proveOccupiedArchive(dir, m, to);
  }
  return there;
}

/** Counts what was copied aside (`at`): his data's lines and commit as exported, each store's rows exactly (a kept archive was checked by `refusal`). */
async function recount(m: Manifest, at: Install, kept: boolean) {
  const lines = linesIn(at.data);
  const lost = Object.entries(m.counts.lines).filter(
    ([p, n]) => lines[p] !== n
  );
  if (lost.length > 0 || (await readDataHead(at.data)) !== m.counts.head) {
    throw new Error(
      `his data is not as exported (${lost.map(([p]) => p).join(", ") || "its commit"}): nothing was changed`
    );
  }
  for (const [p, want] of Object.entries(m.counts.rows)) {
    const { part, path } = partOf(p);
    if (part === "notes") {
      throw new Error(`${p} is no path of an export: nothing was changed`);
    }
    const off =
      kept && part === "archive"
        ? []
        : short(rowsIn(join(at[part], path)), want, true);
    if (off.length > 0) {
      throw new Error(
        `${p} is not as exported (${off.join(", ")}): nothing was changed`
      );
    }
  }
}

/** Compare with the verified bytes we actually install, including migrated and relocated internal paths. */
async function putState(m: Manifest, staged: string, state: string) {
  const service = pathIn(LIFE_STATE_DIR, AGENT_SERVICE_STORE);
  rehomeRestoredAgentServiceNotes(join(staged, service), state);
  const files = [];
  for (const f of m.files) {
    const { part, path } = partOf(f.path);
    if (part !== "state") {
      continue;
    }
    const from = join(staged, path);
    const to = join(state, path);
    if (existsSync(to)) {
      if (path.startsWith("log/")) {
        // The running restore process itself appends to today's UTC log (`state/log/YYYY-MM-DD.jsonl`);
        // replace it with the exported log rather than aborting a same-day restore.
        files.push({ from, to, sha256: f.sha256, isProject: false });
        continue;
      }
      const expected = await sha256Of(from);
      if ((await sha256Of(to)) !== expected) {
        throw new Error(`${to} holds another file: nothing was changed`);
      }
      continue;
    }
    files.push({ from, to, sha256: f.sha256, isProject: isInProject(path) });
  }
  await putRestoredFiles(files.filter((f) => f.isProject));
  for (const f of files) {
    if (f.isProject) {
      continue;
    }
    mkdirSync(dirname(f.to), { recursive: true });
    whileBusy(() => renameSync(f.from, f.to));
  }
}

/**
 * Paths never restored even from older Format-1 exports: embedded T3 secrets/journals, `host-update/` decisions or
 * recovery state, migration backups, and startup locks.
 */
const isNeverRestored = (p: string) =>
  p === "state/host-migrations.lock" ||
  (p.startsWith("state/") && isMigrationBackupFile(p.slice("state/".length))) ||
  NEVER_RESTORED_PREFIXES.some(
    (prefix) => p === prefix || p.startsWith(`${prefix}/`)
  );

/** `m` without what is never restored: its files are neither checked, copied nor counted. */
const restorableOf = (m: Manifest): Manifest => ({
  ...m,
  counts: {
    ...m.counts,
    rows: Object.fromEntries(
      Object.entries(m.counts.rows).filter(([p]) => !isNeverRestored(p))
    ),
  },
  files: m.files.filter((f) => !isNeverRestored(f.path)),
});

/**
 * Puts the export in `dir` into this install, all or nothing (see above). Returns the manifest's `leftOut`: the
 * secrets, for the owner to give by hand (a project's files that could not be copied are its `projectFilesLeftOut`,
 * named at export and not returned here), and the embedded T3 server's folder an older export held, skipped (`notRestored`).
 */
export async function restore(
  dir: string,
  to: Install = HERE,
  options: {
    readArchiveSeq?: Parameters<
      typeof migrateStagedRestore
    >[0]["readArchiveSeq"];
    runAgentServiceMigrate?: Parameters<
      typeof migrateStagedRestore
    >[0]["runAgentServiceMigrate"];
    voiceArchivePath?: string;
  } = {}
) {
  const read = readJsonIfThere<Manifest>(join(dir, "manifest.json"));
  if (read === undefined) {
    throw new Error(`${join(dir, "manifest.json")} is missing`);
  }
  const m = restorableOf(read);
  const skipped = read.files.length - m.files.length;
  const kept = await refusal(dir, m, to);
  await using data = await stageBeside(to.data);
  await using state = await stageBeside(to.state);
  await using archive = kept ? undefined : await stageBeside(to.archive);
  const side = {
    archive: archive?.path ?? to.archive,
    data: data.path,
    state: state.path,
  };
  for (const f of m.files) {
    const { part, path } = partOf(f.path);
    if ((await sha256Of(join(dir, f.path))) !== f.sha256) {
      throw new Error(`${f.path} is not as exported: nothing was changed`);
    }
    if (part !== "notes" && !(kept && part === "archive")) {
      mkdirSync(dirname(join(side[part], path)), { recursive: true });
      const staged = join(side[part], path);
      cpSync(join(dir, f.path), staged);
      if ((await sha256Of(staged)) !== f.sha256) {
        throw new Error(
          `Staged copy of ${f.path} is not as exported: nothing was changed`
        );
      }
    }
  }
  await recount(m, side, kept);
  // Run supported forward migrations on isolated staged copies BEFORE rehoming agent-service notes or publishing.
  await migrateStagedRestore({
    dataDir: side.data,
    readArchiveSeq: options.readArchiveSeq,
    runAgentServiceMigrate: options.runAgentServiceMigrate,
    stateDir: side.state,
    voiceArchivePath: options.voiceArchivePath,
  });
  await putState(m, side.state, to.state);
  for (const p of kept
    ? ["data" as const]
    : ["archive" as const, "data" as const]) {
    // Empty, checked above: a folder that isn't fails here, it is never removed.
    if (existsSync(to[p])) {
      whileBusy(() => rmdirSync(to[p]));
    }
    whileBusy(() => renameSync(side[p], to[p]));
  }
  encryptPathsIfWindowsEncrypted([to.data, to.state, to.archive], {
    machineDir: to === HERE ? undefined : dirname(to.data),
  });
  return {
    files: m.files.length,
    /** A kept archive is never written to: what the export held beyond it (its media too) stayed out. */
    kept: kept ? to.archive : null,
    leftOut: m.leftOut,
    /** The embedded T3 server's folder an older export held: never restored (its secrets stay behind). */
    notRestored:
      skipped > 0 ? { files: skipped, folder: EMBEDDED_T3_IN_EXPORT } : null,
  };
}
