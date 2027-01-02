import {
  accessSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, sep } from "node:path";

import { STORE_VERSION } from "../../agent-service-reads/agent-service-shape";
import { ASK_FILES_DIR } from "../../agent-service-reads/ask-files";
import { CHAT_FILES } from "../../core/chat-file-token";
import { clock } from "../../core/clock";
import { isThere, writeJson } from "../../core/files";
import { DATA_GIT_FLAGS, dataGitEnvOf } from "../../core/git";
import { sha256Of } from "../../core/hash";
import { pathInside } from "../../core/path-inside";
import {
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  CHAT_FILTER_READINGS,
  CHAT_LEASES,
  MESSAGE_TRANSLATIONS,
  MESSAGE_TRANSLATIONS_WRITTEN,
  EMBEDDED_T3_BASE,
  EXPORT_UPLOADS_DIR,
  FIRST_MESSAGE_STATE,
  IMESSAGE_CLI_DIR,
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  VISUALS_STATE_DIR,
  PROJECT_WORK_FOLDERS,
  SIGN_IN_FILES,
} from "../../core/paths";
import { slashed } from "../../core/platform";
import { execOk } from "../../core/proc";
import { SECRET_DIRS, SECRETS } from "../../core/secret";
import { copyDb, openReadOnly } from "../../core/sqlite";
import { DERIVED_STORES } from "../../memory/derived-stores";
import { SEND_FILES_DIR } from "../../memory/owner-requests/requests-for-owner";
import { LOCK, locked } from "../../memory/store/memory-lock";
import { ARCHIVED } from "../../memory/units/sources";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { storeFiles, WATCH } from "../../voice-server/voice-store";
import { IMPORTS_DIR } from "../integrations/unfinished-imports";
import { DRAFT_FILES_DIR } from "../owner-requests/draft-files";
import { isEmpty } from "../setup/init";

// A whole copy of what Life holds, as a folder (`stage`): `bun life export <dir>`, the app's Export…, and the folder
// the nightly backup snapshots. `data/` his data repo, `state/` Life's state, `archive/` the archive's stores and
// media, `notes/` each agent service assignment's notes file kept outside Life's state (`<asg>.md`), and `manifest.json`: every file's size and sha256, and what each part holds (`inventory`). Secrets are never
// in it, only named (`leftOut`): what to give a new install by hand.

export const FORMAT = 1;

/** `p`'s path inside `dir` as an export names it: always with `/`, so an export made on one OS imports on another. */
export const pathIn = (dir: string, p: string) => slashed(relative(dir, p));

/**
 * In Life's state but never exported: rebuilt (every store memory derives, `DERIVED_STORES`, the chat files' cache, `chat-sync`'s changes and their stamp, what his chat filters made of each chat, the messages translated for him and their stamp, open-chat leases, `imessage-cli`), an unfinished import's unpacked export (`IMPORTS_DIR`: his file is still where he chose it), the watcher's folder (its store and `WATCH_READ_RECORDS` are copied on their own), the
 * secrets and the embedded T3 server's whole base folder (its settings, sign-ins, provider homes, journals; named in `leftOut`).
 */
/** Ephemeral updater, recovery, and migration-backup folders inside Life's state: never exported or restored. */
const HOST_UPDATE_STATE = join(LIFE_STATE_DIR, "host-update");
const MIGRATIONS_BACKUP_STATE = join(LIFE_STATE_DIR, "migrations-backup");
const INSTRUCTIONS_V1_BACKUP_STATE = join(
  LIFE_STATE_DIR,
  "instructions-v1-backup"
);

/**
 * What the watcher's folder remembers and nothing rebuilds: without them a restored Life reads a month of messages again,
 * judges every old step anew and sends old alerts twice. `seen-requests-for-owner.json` stays out: its ids are signed by
 * this install's key, so another would push every open card. The rest is this computer's own, or rebuilt.
 * shortcut: a wait's place in iMessage and Mail is this Mac's row number. Drop those two once a wait misses a reply that came during a move.
 */
const WATCH_READ_RECORDS = [
  "exact-alerts.json",
  "matter-episodes.json",
  "matter-seen.json",
  "matter-waits.json",
  "meaning-hits.jsonl",
  "owner-step-seen.json",
  "unsent-appointment-pushes.json",
];

const KEPT_OUT = [
  WATCH,
  ...DERIVED_STORES.flatMap((s) => s.paths),
  CHAT_FILES,
  SIGN_IN_FILES,
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  CHAT_FILTER_READINGS,
  CHAT_LEASES,
  MESSAGE_TRANSLATIONS,
  MESSAGE_TRANSLATIONS_WRITTEN,
  IMESSAGE_CLI_DIR,
  FIRST_MESSAGE_STATE,
  VISUALS_STATE_DIR,
  SEND_FILES_DIR,
  EMBEDDED_T3_BASE,
  HOST_UPDATE_STATE,
  MIGRATIONS_BACKUP_STATE,
  INSTRUCTIONS_V1_BACKUP_STATE,
  EXPORT_UPLOADS_DIR,
  IMPORTS_DIR,
  ...Object.values(SECRETS),
  ...Object.values(SECRET_DIRS),
].map((p) => pathIn(LIFE_STATE_DIR, p));
/** The embedded T3 server's base folder as an export names it: never copied, never restored from any export. */
export const EMBEDDED_T3_IN_EXPORT = `state/${pathIn(LIFE_STATE_DIR, EMBEDDED_T3_BASE)}`;
/** State prefixes never restored even from older Format-1 exports (so old update decisions or recovery state never replay). */
export const NEVER_RESTORED_PREFIXES = [
  EMBEDDED_T3_IN_EXPORT,
  `state/${pathIn(LIFE_STATE_DIR, SECRET_DIRS.activityBindings)}`,
  `state/${pathIn(LIFE_STATE_DIR, SECRET_DIRS.browserProfiles)}`,
  `state/${pathIn(LIFE_STATE_DIR, SECRET_DIRS.pluginChat)}`,
  `state/${pathIn(LIFE_STATE_DIR, HOST_UPDATE_STATE)}`,
  `state/${pathIn(LIFE_STATE_DIR, MIGRATIONS_BACKUP_STATE)}`,
  `state/${pathIn(LIFE_STATE_DIR, INSTRUCTIONS_V1_BACKUP_STATE)}`,
] as const;
/** Temporary migration backup files at Life's own designated state locations (never inside project/data/archive folders). */
export const isMigrationBackupFile = (p: string): boolean =>
  /^(?:settings\.json\.before-(?:flash|conversion)-[^/]+|agent-service\/agent-service-before-[^/]+)$/u.test(
    p
  );
/** Whether `p`, a path in Life's state, is kept out or inside a kept-out folder. */
const isKeptOut = (p: string) =>
  isMigrationBackupFile(p) ||
  KEPT_OUT.some((k) => p === k || p.startsWith(`${k}/`));
/** One-off projects' work folders (`projects/<id>/`), inside Life's state. */
const PROJECTS_IN_STATE = pathIn(LIFE_STATE_DIR, PROJECT_WORK_FOLDERS);
/** Inside a project's work folder, never exported: its `.git` (history is not backed up: life#1607), its secret files (any name starting `.env`) and its installed packages and build caches (its agent reinstalls packages after a restore; the owner, 28 Nov 2026). */
const PROJECT_KEPT_OUT = /(^|\/)(node_modules|\.git|\.cache|\.env[^/]*)(\/|$)/;
/** Life's own leftovers, never exported; a project's or a draft's files of these names are its own, and kept. */
const KEPT_OUT_END = [".bak", ".lock", ".tmp"];
/** Whether the state file `from`, outside any project, is Life's own leftover or half uploaded: a draft's file has the name he gave it. */
const isLeftover = (from: string): boolean => {
  if (from.startsWith(join(DRAFT_FILES_DIR, sep))) {
    return false;
  }
  return (
    KEPT_OUT_END.some((e) => from.endsWith(e)) ||
    (from.startsWith(join(ASK_FILES_DIR, sep)) && from.endsWith(".part"))
  );
};
/** A store's files beside it: its copy (`copyDb`) is one whole file, and a rollback journal left beside it would be rolled onto that copy at its first open. */
const DB_SIDE_FILES = ["-wal", "-shm", "-journal"];
// SQLite file format sections 3 and 4.1. A project may also have a plain file named like a journal.
const WAL_MAGIC: ReadonlySet<number> = new Set([0x37_7f_06_82, 0x37_7f_06_83]);
const JOURNAL_MAGIC = 0xd9_d5_05_f9_20_a1_63_d7n;
const HEADER_SIZE = 16;
const readHeader = (file: string, size = HEADER_SIZE): Buffer => {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(size);
    readSync(fd, head, 0, head.length, 0);
    return head;
  } finally {
    closeSync(fd);
  }
};
const isProjectJournal = (file: string): boolean => {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() !== true) {
    return false;
  }
  accessSync(file, constants.R_OK);
  if (file.endsWith("-wal")) {
    return (
      stat.size >= WAL_HEADER && WAL_MAGIC.has(readHeader(file).readUInt32BE())
    );
  }
  return isRollbackJournal(file, stat.size);
};

const WAL_HEADER = 32;
const JOURNAL_HEADER = 28;
const SECTOR_OFFSET = 20;
const PAGE_OFFSET = 24;
const MIN_BLOCK = 512;
const MAX_BLOCK = 65_536;
const isRollbackJournal = (file: string, size: number): boolean => {
  if (size < JOURNAL_HEADER) {
    return size === 0;
  }
  const head = readHeader(file, JOURNAL_HEADER);
  const magic = head.readBigUInt64BE();
  // Before sync SQLite zeros the magic but writes sector and page sizes.
  return (
    (magic === JOURNAL_MAGIC || magic === 0n) &&
    isBlockSize(head.readUInt32BE(SECTOR_OFFSET)) &&
    isBlockSize(head.readUInt32BE(PAGE_OFFSET))
  );
};

const isBlockSize = (size: number): boolean =>
  size >= MIN_BLOCK && size <= MAX_BLOCK && Number.isInteger(Math.log2(size));

// A transaction can start and roll back entirely during cpSync. Only an
// unchanged upload with no journal observations can keep its raw bytes.
const LIVE_STORE = "live";
type ProjectStores = Map<string, string>;
const readFileStamp = (path: string): string => {
  const f = lstatSync(path, { bigint: true });
  if (!f.isFile()) {
    throw new Error("Project store replaced during backup");
  }
  return [f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join("/");
};

const observeStore = (base: string, stores: ProjectStores): void => {
  if (isProjectJournal(`${base}-wal`) || isProjectJournal(`${base}-journal`)) {
    stores.set(base, LIVE_STORE);
  } else if (!stores.has(base)) {
    stores.set(base, readFileStamp(base));
  }
};

const isDbSideFile = (
  from: string,
  isProject: boolean,
  stores: ProjectStores
): boolean =>
  DB_SIDE_FILES.some((e) => {
    if (!from.endsWith(e)) {
      return false;
    }
    const base = from.slice(0, -e.length);
    if (lstatSync(base, { throwIfNoEntry: false })?.isFile() !== true) {
      return false;
    }
    if (
      isProject &&
      isDb(base) &&
      isProjectJournal(e === "-shm" ? `${base}-wal` : from)
    ) {
      stores.set(base, LIVE_STORE);
      return true;
    }
    return !isProject;
  });

/** Whether `file` is a SQLite database, by its header: a live store (WAL) is copied by SQLite, whatever its name. */
const isDb = (file: string): boolean =>
  readHeader(file).toString("latin1") === "SQLite format 3\0";

/** Whether the state file `p` (inside Life's state) is in a one-off project's work folder. */
export const isInProject = (p: string) => p.startsWith(`${PROJECTS_IN_STATE}/`);

const isReadable = (from: string): boolean => {
  try {
    accessSync(from, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const stageFile = (
  from: string,
  isProject: boolean,
  stores: ProjectStores
): "skip" | "copy" => {
  if (
    isDbSideFile(from, isProject, stores) ||
    (!isProject && isLeftover(from))
  ) {
    return "skip";
  }
  if (isProject && isDb(from)) {
    observeStore(from, stores);
  }
  return "copy";
};

/**
 * What staging does with the state file `p` (inside Life's state), read from disk: never a kept-out one or a store's
 * side file (`skip`), nor Life's own leftovers; in a project's work folder, only folders and plain files it can read,
 * a link or a file gone meanwhile skipped (a link could carry a secret file out), anything else (a socket, a pipe, an
 * unreadable file, which would stop the whole backup) left out and named (`name`).
 */
function readStaging(p: string, from: string, stores: ProjectStores) {
  const isProject = isInProject(p);
  if (
    isKeptOut(p) ||
    (isProject && PROJECT_KEPT_OUT.test(p.slice(PROJECTS_IN_STATE.length)))
  ) {
    return "skip";
  }
  const f = lstatSync(from, { throwIfNoEntry: false });
  if (!f || f.isSymbolicLink()) {
    return "skip";
  }
  if (isProject && !((f.isFile() || f.isDirectory()) && isReadable(from))) {
    return "name";
  }
  return f.isFile() ? stageFile(from, isProject, stores) : "copy";
}

/** Every file under `dir`, its path relative to `dir` (links, symlinked folders and files gone mid-walk are skipped). */
export const filesUnder = (
  dir: string,
  list?: (root: string) => string[]
): string[] => {
  if (list) {
    return list(dir)
      .filter(
        (p) =>
          lstatSync(join(dir, p), { throwIfNoEntry: false })?.isFile() ?? false
      )
      .map(slashed);
  }
  const out: string[] = [];
  const walk = (base: string, rel: string): void => {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = join(base, entry.name);
      if (entry.isDirectory()) {
        walk(full, nextRel);
      } else if (entry.isFile()) {
        out.push(nextRel);
      }
    }
  };
  walk(dir, "");
  return out;
};

/** Lines per JSONL file of a data folder (its repo's own files aside). */
export const linesIn = (data: string) =>
  Object.fromEntries(
    filesUnder(data)
      .filter((p) => p.endsWith(".jsonl") && !p.startsWith(".git"))
      .map((p) => [
        p,
        readFileSync(join(data, p), "utf8").split("\n").filter(Boolean).length,
      ])
  );

/** Rows per table of one SQLite file. */
export function rowsIn(path: string) {
  const db = openReadOnly(path);
  try {
    return Object.fromEntries(
      db
        .query<{ name: string }, []>(
          "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'"
        )
        .all()
        .map(({ name }) => [
          name,
          db
            .query<{ n: number }, []>(
              `select count(*) as n from "${name.replaceAll('"', '""')}"`
            )
            .get()?.n ?? 0,
        ])
    );
  } finally {
    db.close();
  }
}

/** A data folder's commit, or null when it is no repo. */
export const readDataHead = async (data: string) =>
  existsSync(join(data, ".git"))
    ? (
        await execOk(
          ["git", "-C", data, ...DATA_GIT_FLAGS, "rev-parse", "HEAD"],
          {
            env: dataGitEnvOf(),
          }
        )
      ).trim()
    : null;

/** The files he attached to his asks and drafts, inside Life's state: his bytes as they are, a broken database too. */
const HIS_FILES_IN_STATE = [ASK_FILES_DIR, DRAFT_FILES_DIR].map((dir) =>
  pathIn(LIFE_STATE_DIR, dir)
);

/** Whether `p` inside a staged folder is a Life SQLite store (never owner `data/`, `archive/media/`, `state/projects/`, or a file he attached). */
const isLifeStorePath = (p: string): boolean =>
  (p.startsWith("state/") &&
    !p.startsWith(`state/${PROJECTS_IN_STATE}/`) &&
    !HIS_FILES_IN_STATE.some((dir) => p.startsWith(`state/${dir}/`))) ||
  (p.startsWith("archive/") && !p.startsWith("archive/media/"));

/** What a staged folder holds: lines per JSONL file of his data, rows per table of each Life store, the data's commit. */
async function inventory(
  dir: string,
  projectRows: Map<string, ReturnType<typeof rowsIn>>
) {
  return {
    head: await readDataHead(join(dir, "data")),
    lines: linesIn(join(dir, "data")),
    rows: Object.fromEntries([
      ...projectRows,
      ...filesUnder(dir)
        .filter((p) => isLifeStorePath(p) && isDb(join(dir, p)))
        .map((p) => [p, rowsIn(join(dir, p))] as const),
    ]),
  };
}
export type Manifest = Awaited<ReturnType<typeof stage>>;
/** A staged file as the manifest lists it (restore checks `sha256`; `mtime` only spares the next staging a hash). */
interface StagedFile {
  mtime: number;
  path: string;
  sha256: string;
  size: number;
}

const ENV_KEY = /^([A-Z0-9_]+)=/;
/** What a new install is given by hand, named only (never their values): the manifest's `leftOut`. */
function givenByHand() {
  const env = join(LIFE_CODE_DIR, ".env");
  return {
    codex:
      "Codex's login, on another Mac (`codex login`, for the codex engine)",
    embeddedT3: `the embedded T3 server's base folder (${EMBEDDED_T3_IN_EXPORT}: its settings, sign-ins, provider homes, journals), never copied: Life rewrites its settings at launch and its providers sign in again`,
    env: existsSync(env)
      ? readFileSync(env, "utf8")
          .split("\n")
          .flatMap((l) => ENV_KEY.exec(l)?.[1] ?? [])
      : [],
    keychain:
      "every item of the service Life (an older Life kept secrets there; nothing writes one now)",
    secrets:
      "the secret files (SECRETS and SECRET_DIRS: Life's own sign-in, backup/chat-file/local/Mac-link/push-id keys, the agent service's key, the bridges' account, double-puppet registration and sign-in forms, gog's keyring password, 1Password, voice's secrets, the live voice keys, the web address keys, and the sign-in keys: OpenRouter's is made again by `life sign-in openrouter`): apps pair again and the bridges' account logs in again, unless they are copied by hand",
  };
}

/**
 * Where Life's state sits inside his data (`state`'s path under `data`), else null. Refused when they are one folder:
 * the data's copy would carry the state's secrets past the state's filter (SECURITY.md).
 */
export function stateInDataOf(data: string, state: string) {
  const inData = pathInside(data, state);
  if (inData === "") {
    throw new Error(
      `${state} is Life's data folder too: an export would carry its secrets; nothing was staged`
    );
  }
  return inData;
}

interface ProjectCopies {
  omitted: string[];
  rows: Map<string, ReturnType<typeof rowsIn>>;
  stores: ProjectStores;
}

const snapshotProject = (from: string, staged: string): void => {
  if (DB_SIDE_FILES.some((e) => existsSync(staged + e))) {
    throw new Error("A project file conflicts with a live store's journal");
  }
  rmSync(staged);
  copyDb(from, staged);
};

const stageProjectStore = (
  from: string,
  staged: string,
  copies: ProjectCopies
): void => {
  const path = `state/${pathIn(LIFE_STATE_DIR, from)}`;
  try {
    const before = copies.stores.get(from);
    observeStore(from, copies.stores);
    if (
      before === readFileStamp(from) &&
      copies.stores.get(from) !== LIVE_STORE
    ) {
      return;
    }
    snapshotProject(from, staged);
    copies.rows.set(path, rowsIn(staged));
  } catch {
    rmSync(staged, { force: true });
    copies.omitted.push(path);
  }
};

function stageStores(dir: string, copies: ProjectCopies): void {
  // A kept-out store there was copied under the lock, as it stays.
  const state = join(dir, "state");
  for (const p of filesUnder(state).filter(
    (f) =>
      !isKeptOut(f) &&
      (isInProject(f) || isLifeStorePath(`state/${f}`)) &&
      isDb(join(state, f))
  )) {
    const staged = join(state, p);
    const from = join(LIFE_STATE_DIR, p);
    if (isInProject(p)) {
      stageProjectStore(from, staged, copies);
    } else {
      rmSync(staged);
      copyDb(from, staged);
    }
  }
}

// A restore never carries an install ID nor links two installations; his Off stays off.
const omitConsent = (path: string): void => {
  if (!isThere(path)) {
    return;
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null) {
    return;
  }
  const record: Record<string, unknown> = { ...parsed };
  const { reporting, ...rest } = record;
  if (typeof reporting === "object" && reporting !== null) {
    // His Off is kept; an ID never is: a restore mints its own.
    const offs = Object.fromEntries(
      Object.entries(reporting).filter(([, consent]) => consent === false)
    );
    writeJson(
      path,
      Object.keys(offs).length > 0 ? { ...rest, reporting: offs } : rest
    );
  }
};

const stageState = (dir: string): ProjectCopies => {
  const copies: ProjectCopies = {
    stores: new Map(),
    omitted: [],
    rows: new Map(),
  };
  cpSync(LIFE_STATE_DIR, join(dir, "state"), {
    filter: (from) => {
      const p = pathIn(LIFE_STATE_DIR, from);
      try {
        const staging = readStaging(p, from, copies.stores);
        if (staging !== "name") {
          return staging === "copy";
        }
      } catch (error) {
        if (!isInProject(p)) {
          throw error;
        }
      }
      copies.omitted.push(`state/${p}`);
      return false;
    },
    preserveTimestamps: true,
    recursive: true,
  });
  omitConsent(join(dir, "state", "settings.json"));
  stageStores(dir, copies);
  return copies;
};

/**
 * Stages everything Life holds in `dir` (made, never one with anything in it), consistent: his data cloned under
 * memory's lock (an APFS clone, in ms), with `underLock` run there too (a question-case snapshot copies the kept-out
 * stores beside it, which stay as they are copied), each store copied whole by SQLite, the watcher's cursor before its
 * store (the watcher writes it after, so a restored store never lags its cursor). Throws when the lock is held. A file
 * of the same path, size and mtime as in `previous` (the last staging's manifest) keeps its hash, as restic trusts the
 * same: the folder clones keep mtimes, the stores' copies are new files and always hashed.
 */
export async function stage(
  dir: string,
  archive = ARCHIVE,
  previous: StagedFile[] = [],
  underLock: () => void = () => undefined
) {
  if (!isEmpty(dir)) {
    throw new Error(`${dir} is not empty`);
  }
  const inData = stateInDataOf(OWNER_DATA_DIR, LIFE_STATE_DIR);
  mkdirSync(join(dir, "archive"), { recursive: true });
  const watch = join(dir, "state", relative(LIFE_STATE_DIR, WATCH));
  mkdirSync(watch, { recursive: true });
  // Before the data: a message marked read whose matter the copy misses would never be read again.
  for (const name of WATCH_READ_RECORDS) {
    if (existsSync(join(WATCH, name))) {
      cpSync(join(WATCH, name), join(watch, name), {
        preserveTimestamps: true,
      });
    }
  }
  const cloned = await locked(() => {
    // Life's state inside his data (a test run's is): it goes to state/, through its filter, never with the data.
    cpSync(OWNER_DATA_DIR, join(dir, "data"), {
      preserveTimestamps: true,
      recursive: true,
      verbatimSymlinks: true,
      ...(inData !== null &&
        inData !== "" && {
          filter: (from: string) => pathIn(OWNER_DATA_DIR, from) !== inData,
        }),
    });
    underLock();
    return Promise.resolve(true);
  });
  if (cloned === null) {
    throw new Error("a run holds memory's lock: try again when it is done");
  }
  rmSync(join(dir, "data", basename(LOCK)), { force: true });
  const { omitted: projectFilesLeftOut, rows } = stageState(dir);
  const { cursor, file } = storeFiles();
  if (existsSync(cursor)) {
    cpSync(cursor, join(watch, basename(cursor)), { preserveTimestamps: true });
  }
  if (existsSync(file)) {
    copyDb(file, join(watch, basename(file)));
  }
  for (const db of ARCHIVED.map((s) => archiveDb(s.name, archive)).filter(
    existsSync
  )) {
    copyDb(db, join(dir, "archive", basename(db)));
  }
  if (existsSync(join(archive, "media"))) {
    cpSync(join(archive, "media"), join(dir, "archive", "media"), {
      preserveTimestamps: true,
      recursive: true,
    });
  }
  const before = new Map(previous.map((f) => [f.path, f]));
  const files: StagedFile[] = [];
  for (const path of filesUnder(dir)) {
    const { mtimeMs: mtime, size } = statSync(join(dir, path));
    const was = before.get(path);
    const sha256 =
      was?.size === size && was.mtime === mtime
        ? was.sha256
        : await sha256Of(join(dir, path));
    files.push({ mtime, path, sha256, size });
  }
  const manifest = {
    counts: await inventory(dir, rows),
    createdAt: clock().toISOString(),
    files,
    format: FORMAT,
    ...(process.env.LIFE_VERSION === undefined
      ? {}
      : { hostVersion: process.env.LIFE_VERSION }),
    leftOut: givenByHand(),
    /** A project's files that could not be copied (a socket, an unreadable file, a store that won't open or count). */
    projectFilesLeftOut,
    storeVersions: { agentService: STORE_VERSION },
  };
  writeFileSync(
    join(dir, "manifest.json"),
    `${JSON.stringify(manifest, undefined, 2)}\n`
  );
  return manifest;
}
