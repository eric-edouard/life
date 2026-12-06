import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { linesOf, writeWhole } from "../core/files";
import { releasePath, takeOwned } from "../core/lock";
import { log } from "../core/log";
import { LIFE_CODE_DIR, LIFE_STATE_DIR, OWNER_DATA_DIR } from "../core/paths";
import {
  APP_DATA,
  APP_MACHINE_DIR,
  isAppState,
  isOwnLife,
  WINDOWS,
} from "../core/platform";
import { exec } from "../core/proc";
import { stopRunning } from "../core/service";
import { isObject, Settings, writeSettings } from "../core/settings";
import {
  carryLegacyMarks,
  carryLegacyMatters,
} from "../memory/matters/matter-carry";
import {
  projectMatterLog,
  readMatterLog,
} from "../memory/matters/matter-events";
import { readMatters } from "../memory/matters/matter-store";
import { commitMemory, deletionsNow } from "../memory/memory-files";
import { LOCK } from "../memory/memory-lock";
import { nameKey } from "../memory/units";
import { matterLogMoveOf, readDeskWork } from "./matter-log-move";

// This release's steps (.claude/rules/memory.md, "A rename or a new field backfills"), run on every start before any command reads
// the settings or the corrections (`cli.ts`): the settings lose `agents` (spoken asks PR 3, Direction's OK of 21 Nov
// 2026) and `notifications` (Life's own checks stop pushing, his yes of 25 Nov 2026, question 18), and fold `lifelog`
// into `voice` (life#709); his "I don't care" on a name (`not-worth-naming`, by name) becomes his dismissal of that
// name's question (`decision-dismissed`, by its ref, 6 Dec 2026); a held matter's stored `probably_done` (its state, a step's
// ending) becomes `ending_unconfirmed`, apart from the read status "probably done" (his yes of 6 Dec 2026); voice's disk folders and watch store move from `lifelog*` to `Life/voice*` and
// `watch/voice.sqlite` (life#709 B4); matters move into the matter log (#2443, E1, `migrateMatterLog`), and the ones moved
// before it held their reading and marks take them (E2b-1, E2b-2, `enrichMatterLog`). Delete each once
// it has run on his install.

/** The settings' keys this release drops. */
const GONE = ["agents", "lifelog", "notifications"];

/**
 * The settings without the keys that went and with `lifelog.url` folded into `voice.url`; a file with none of them
 * comes back as it is. Never through the strict parser: an old key would throw.
 */
export function settingsOf(old: Record<string, unknown>) {
  if (!GONE.some((k) => k in old)) {
    return old;
  }
  const legacyUrl =
    isObject(old.lifelog) && typeof old.lifelog.url === "string"
      ? old.lifelog.url
      : undefined;
  const voice = isObject(old.voice) ? old.voice : undefined;
  const mergedVoice =
    legacyUrl && voice?.url === undefined
      ? { ...voice, url: legacyUrl }
      : voice;
  return Object.fromEntries(
    Object.entries({
      ...old,
      ...(mergedVoice ? { voice: mergedVoice } : {}),
    }).filter(([k]) => !GONE.includes(k))
  );
}

const readJsonObject = (path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

/** Takes lock file `lock`, waiting up to 10 s: the app starts several helpers at once. */
function waitFor(lock: string, what: string) {
  for (let i = 0; ; i += 1) {
    const owner = takeOwned(lock);
    if (owner) {
      return owner;
    }
    if (i >= 100) {
      throw new Error(`${what}: ${lock} held for 10 s`);
    }
    Bun.sleepSync(100);
  }
}

/** Rewrites the settings file in `state` when it holds a key that went, under a lock beside it, reading it again inside, so a helper never writes back a copy another changed since. */
function migrateSettingsFile(state: string) {
  const path = join(state, "settings.json");
  if (!existsSync(path) || isAppState(state)) {
    return;
  }
  const seen = readJsonObject(path);
  if (settingsOf(seen) === seen) {
    return;
  }
  const lock = `${path}.migrate.lock`;
  const owner = waitFor(lock, "settings step");
  try {
    const old = readJsonObject(path);
    const next = settingsOf(old);
    if (next !== old) {
      Settings.parse(next);
      writeSettings(path, next);
    }
  } finally {
    releasePath(lock, owner);
  }
}

const OLD_KIND = '"not-worth-naming"';

/** Whether a corrections line is his old "I don't care" on a name: by its parsed kind, never the words of a note. */
const isOldCorrection = (line: string) =>
  line.includes(OLD_KIND) && JSON.parse(line).kind === "not-worth-naming";

/**
 * One corrections line as it reads now: his "I don't care" on a name (`nameOrHandle`) becomes his dismissal of that
 * name's question, `name:<nameKey>` (`decisions.ts`), its time and note kept. Any other line comes back byte for byte. Pure.
 */
export function correctionLineOf(line: string) {
  if (!isOldCorrection(line)) {
    return line;
  }
  const { nameOrHandle, ...rest } = JSON.parse(line) as {
    nameOrHandle: string;
  };
  return JSON.stringify({
    ...rest,
    kind: "decision-dismissed",
    ref: `name:${nameKey(nameOrHandle) || nameOrHandle}`,
  });
}

/** One rewrite of a `memory/` file, line for line: which lines are old, what each becomes, and the commits' words. */
interface MemoryStep {
  /** Its data repo commits' words, before and after. */
  after: string;
  before: string;
  /** Under `memory/`. */
  file: string;
  isOld: (line: string) => boolean;
  lineOf: (line: string) => string;
  /** The file's new name under `memory/`, when the step renames it: every line moves, the old file goes. */
  to?: string;
  /** What it moves, for a checkout's refusal. */
  what: string;
}

/**
 * Rewrites `memory/<file>` in `dir` line for line (same count, same order, `writeWhole`) when a line is old, under
 * memory's lock, committed in his data repo before and after. Only the app does it on his own data: a checkout stops.
 */
/** A file's whole lines and its unterminated tail (a crash's), its whole JSON tail among the lines, so a rewrite keeps every byte it doesn't own. */
function linesAndTailOf(path: string) {
  const lines = linesOf(path);
  const text = readFileSync(path, "utf8");
  const tail = text.slice(text.lastIndexOf("\n") + 1);
  try {
    JSON.parse(tail);
    return { lines: [...lines, tail], tail: "", wholeTail: tail !== "" };
  } catch {
    return { lines, tail, wholeTail: false };
  }
}

async function rewriteMemoryLines(dir: string, step: MemoryStep) {
  const path = join(dir, "memory", step.file);
  const to = join(dir, "memory", step.to ?? step.file);
  const isDue = () =>
    existsSync(path) &&
    (step.to !== undefined || linesAndTailOf(path).lines.some(step.isOld));
  if (!isDue()) {
    return;
  }
  if (existsSync(join(LIFE_CODE_DIR, ".git")) && isOwnLife(dir)) {
    throw new Error(
      `${step.what}: only the new Life.app moves them (.claude/rules/memory.md, "A rename or a new field backfills")`
    );
  }
  const isRepo = existsSync(join(dir, ".git"));
  const owner = waitFor(LOCK, step.file);
  try {
    if (!isDue()) {
      return;
    }
    if (step.to && existsSync(to)) {
      throw new Error(`${step.what}: memory/${step.to} is already there`);
    }
    const { lines, tail, wholeTail } = linesAndTailOf(path);
    if (isRepo) {
      await commitMemory(["memory"], step.before, dir);
    }
    // Rewritten in place, then renamed at once: a stop between leaves one file, its lines read again the same. An
    // unterminated tail stays unterminated: a whole row rewritten like the others, a torn one byte for byte.
    const out = lines.map(step.lineOf).join("\n");
    writeWhole(
      path,
      wholeTail ? out : `${lines.length ? `${out}\n` : ""}${tail}`
    );
    if (step.to) {
      renameSync(path, to);
    }
    if (isRepo) {
      await commitMemory(["memory"], step.after, dir);
    }
  } finally {
    releasePath(LOCK, owner);
  }
}

/** His "I don't care" on a name becomes his dismissal of its question (`correctionLineOf`). */
export const migrateCorrections = (dir: string) =>
  rewriteMemoryLines(dir, {
    after: "Memory: I don't care on a name became a dismissed question",
    before: "Memory: before dismissed questions replace names not worth naming",
    file: "corrections.jsonl",
    isOld: isOldCorrection,
    lineOf: correctionLineOf,
    what: "his corrections hold `not-worth-naming`",
  });

/**
 * One matter version line as it reads now: its `nextLook` (was `nextCheck`), its `madeBy.prompt` `memory-matter-…`
 * (was `memory-attention-…`), by those fields alone, keys in their order; words anywhere else stay. Pure.
 */
export function matterVersionLineOf(line: string) {
  const m = JSON.parse(line) as Record<string, unknown> & {
    madeBy?: { prompt?: string };
  };
  const prompt = m.madeBy?.prompt;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(m).map(([k, v]) => {
        if (k === "nextCheck") {
          return ["nextLook", v];
        }
        return k === "madeBy" && prompt?.startsWith("memory-attention-")
          ? [
              k,
              {
                ...m.madeBy,
                prompt: prompt.replace("memory-attention-", "memory-matter-"),
              },
            ]
          : [k, v];
      })
    )
  );
}

const OLD_KEY = "attention:";
const matterKeyOf = (key: string) =>
  key.startsWith(OLD_KEY) ? `matter:${key.slice(OLD_KEY.length)}` : key;

/**
 * One corrections line as it reads now: a deletion's matter version keys (`shown`, `keptMatterVersions`) read
 * `matter:<id>:<rev>` (were `attention:`). Any other line, and every other field, comes back as it was. Pure.
 */
export function matterKeyLineOf(line: string) {
  if (!line.includes(`"${OLD_KEY}`)) {
    return line;
  }
  const c = JSON.parse(line) as {
    keptMatterVersions?: { key: string }[];
    kind: string;
    shown?: string[];
  };
  if (c.kind !== "deleted") {
    return line;
  }
  return JSON.stringify({
    ...c,
    ...(c.keptMatterVersions
      ? {
          keptMatterVersions: c.keptMatterVersions.map((k) => ({
            ...k,
            key: matterKeyOf(k.key),
          })),
        }
      : {}),
    ...(c.shown ? { shown: c.shown.map(matterKeyOf) } : {}),
  });
}

/**
 * Attention matters are matters (his yes of 6 Dec 2026): `memory/attention-matters.jsonl` becomes
 * `memory/matter-versions.jsonl` line for line (`matterVersionLineOf`), his corrections' matter version keys follow
 * (`matterKeyLineOf`), and Life's state `watch/attention-seen.json` becomes `watch/matter-seen.json` (`state`, absent
 * for a replayed copy). Each memory step is committed before (the backup) and after, under memory's lock.
 */
export async function migrateMatterNames(dir: string, state?: string) {
  await rewriteMemoryLines(dir, {
    after: "Memory: attention matters are matter versions",
    before:
      "Memory: before attention-matters.jsonl becomes matter-versions.jsonl",
    file: "attention-matters.jsonl",
    isOld: () => true,
    lineOf: matterVersionLineOf,
    to: "matter-versions.jsonl",
    what: "his memory holds `attention-matters.jsonl`",
  });
  await rewriteMemoryLines(dir, {
    after: "Memory: a deletion's matter version keys read matter:",
    before: "Memory: before a deletion's attention keys read matter:",
    file: "corrections.jsonl",
    isOld: (l) => matterKeyLineOf(l) !== l,
    lineOf: matterKeyLineOf,
    what: "his corrections hold `attention:` keys",
  });
  // Life's own marks of what it showed: the app's alone, and a newer `matter-seen.json` wins over an old one left.
  const seen = state && join(state, "watch", "attention-seen.json");
  const seenTo = state && join(state, "watch", "matter-seen.json");
  if (
    seen &&
    seenTo &&
    isAppOnOwnLife(dir) &&
    existsSync(seen) &&
    !existsSync(seenTo)
  ) {
    renameSync(seen, seenTo);
  }
}

/** A JSON object with key `from` renamed `to`, in its place: every other key, and their order, kept. Pure. */
const renamedKeyOf = (o: Record<string, unknown>, from: string, to: string) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k === from ? to : k, v])
  );

/** One corrections line as it reads now: his dismissal of one of Life's questions is kind `decision-dismissed` (was `check-dismissed`), by its parsed kind alone. Pure. */
export function dismissedLineOf(line: string) {
  if (!line.includes('"check-dismissed"')) {
    return line;
  }
  const c = JSON.parse(line) as { kind: string };
  return c.kind === "check-dismissed"
    ? JSON.stringify({ ...c, kind: "decision-dismissed" })
    : line;
}

/** One ledger line as it reads now: his complaint's `decision` (was `card`), the decision on his screen when he complained, in its place, and a complaint about an agent's question of kind `agent question` (was `decision`). Pure. */
export function complaintLineOf(line: string) {
  if (!line.includes('"complaint"')) {
    return line;
  }
  const a = JSON.parse(line) as {
    after?: { complaint?: Record<string, unknown> };
  };
  const c = a.after?.complaint;
  if (!(c && ("card" in c || c.kind === "decision"))) {
    return line;
  }
  const named = renamedKeyOf(c, "card", "decision");
  return JSON.stringify({
    ...a,
    after: {
      ...a.after,
      complaint:
        named.kind === "decision"
          ? { ...named, kind: "agent question" }
          : named,
    },
  });
}

/** One complaint record row as it reads now: a complaint about an agent's question is kind `agent question` (was `decision`). Pure. */
export const complaintRowLineOf = (line: string) =>
  line.includes('"kind":"decision"')
    ? JSON.stringify({ ...JSON.parse(line), kind: "agent question" })
    : line;

/**
 * A check and a card are a decision (his yes of 6 Dec 2026): his dismissals of Life's questions read
 * `decision-dismissed` (`dismissedLineOf`), his complaints' `card` reads `decision` and a complaint about an agent's
 * question is kind `agent question` (`complaintLineOf`), in the complaint record too (`complaintRowLineOf`). Line for line, under memory's lock, committed before (the
 * backup) and after. Life's state `watch/seen-cards.json` becomes `watch/seen-decisions.json` (`state`, absent for a
 * replayed copy).
 */
export async function migrateDecisionNames(dir: string, state?: string) {
  await rewriteMemoryLines(dir, {
    after: "Memory: a dismissed question is a dismissed decision",
    before: "Memory: before check-dismissed becomes decision-dismissed",
    file: "corrections.jsonl",
    isOld: (l) => dismissedLineOf(l) !== l,
    lineOf: dismissedLineOf,
    what: "his corrections hold `check-dismissed`",
  });
  await rewriteMemoryLines(dir, {
    after: "Memory: a complaint names its decision and an agent question",
    before:
      "Memory: before a complaint names its decision and an agent question",
    file: "ledger.jsonl",
    isOld: (l) => complaintLineOf(l) !== l,
    lineOf: complaintLineOf,
    what: "his complaints hold `card` or kind `decision`",
  });
  await rewriteMemoryLines(dir, {
    after: "Memory: a complaint row about an agent question says so",
    before: "Memory: before a complaint row about an agent question says so",
    file: "complaints.jsonl",
    isOld: (l) => complaintRowLineOf(l) !== l,
    lineOf: complaintRowLineOf,
    what: "the complaint record holds kind `decision`",
  });
  if (state) {
    moveSeenDecisions(state, isAppOnOwnLife(dir));
  }
}

/** Life's own marks of what it pushed move to `seen-decisions.json`: the app's alone (`isApp`), and a newer one there wins over the old one left. */
export function moveSeenDecisions(state: string, isApp: boolean) {
  const seen = join(state, "watch", "seen-cards.json");
  const seenTo = join(state, "watch", "seen-decisions.json");
  if (isApp && existsSync(seen) && !existsSync(seenTo)) {
    renameSync(seen, seenTo);
  }
}

/** One matter line as it reads now: a held state or ending `ending_unconfirmed` (ran 5 Dec 2026, kept for the replay's older copies), each step of kind `fact` kind `news` (the only `"kind":"fact"` a line holds). Pure. */
export const stepKindLineOf = (line: string) =>
  line
    .replace(/"(state|ending)":"probably_done"/g, '"$1":"ending_unconfirmed"')
    .replaceAll('"kind":"fact"', '"kind":"news"');

/** A matter's step of news is kind `news`, as every reader names it (`stepKindLineOf`; his yes of 6 Dec 2026). */
export const migrateStepKinds = (dir: string) =>
  rewriteMemoryLines(dir, {
    after: "Memory: a matter's step of news is kind news",
    before: "Memory: before news replaces fact as a step kind",
    file: "matter-versions.jsonl",
    isOld: (l) => stepKindLineOf(l) !== l,
    lineOf: stepKindLineOf,
    what: "his matters hold step kind `fact`",
  });

/** A stored draft's one file as it was stamped: `{mime, name, path, sha256, size}`. */
const OLD_FILE = '"file":{"mime"';

interface DraftLine {
  file?: unknown;
  files?: unknown[];
}
const withFilesOf = ({ file, ...d }: DraftLine) =>
  file === undefined ? d : { ...d, files: [file] };

/**
 * One decisions line as it reads now: an `asked` card's draft, and each of a batch's, holding one stamped `file`
 * holds it as `files: [file]` (life#2215, his yes of 4 Dec 2026). Any other line comes back byte for byte; a recent
 * message's `file` (its `kind`, `name`, `size`) stays.
 */
export function draftFilesLineOf(line: string) {
  if (!line.includes(OLD_FILE)) {
    return line;
  }
  const d = JSON.parse(line) as {
    draft?: DraftLine;
    kind: string;
  };
  if (d.kind !== "asked") {
    return line;
  }
  return JSON.stringify({
    ...d,
    ...(d.draft ? { draft: withFilesOf(d.draft) } : {}),
  });
}

/** Every card's draft holding one `file` holds `files` (`draftFilesLineOf`). */
export const migrateDraftFiles = (dir: string) =>
  rewriteMemoryLines(dir, {
    after: "Memory: a draft's file became its files",
    before: "Memory: before a draft's file becomes its files",
    file: "decisions.jsonl",
    isOld: (l) => draftFilesLineOf(l) !== l,
    lineOf: draftFilesLineOf,
    what: "his cards hold a draft's single `file`",
  });

/**
 * Runs `step` on the memory at `dir` once `isDue`, under memory's lock (checked again inside it), committed before (the
 * backup, `before`) and after (`after`); refused from a checkout on his own data: only the app does it there.
 */
async function onMemoryOnce<T>(
  dir: string,
  isDue: () => boolean,
  what: { after: string; before: string; why: string },
  step: () => T
) {
  if (!isDue()) {
    return;
  }
  if (existsSync(join(LIFE_CODE_DIR, ".git")) && isOwnLife(dir)) {
    throw new Error(
      `${what.why}: only the new Life.app does it (.claude/rules/memory.md, "A rename or a new field backfills")`
    );
  }
  const isRepo = existsSync(join(dir, ".git"));
  const owner = waitFor(LOCK, "matter-log.jsonl");
  try {
    if (!isDue()) {
      return;
    }
    if (isRepo) {
      await commitMemory(["memory"], what.before, dir);
    }
    const done = step();
    if (isRepo) {
      await commitMemory(["memory"], what.after, dir);
    }
    return done;
  } finally {
    releasePath(LOCK, owner);
  }
}

/**
 * Matters move into the matter log (#2443, E1; his yes of 6 Dec 2026): every live matter of `matter-versions.jsonl`
 * that passes the admission bar or that he touched, carrying a watch, a step he owes or a live lease
 * (`carryLegacyMatters`), with his pins and the desk's open waits as watches; the rest stays read-only history, that
 * file never rewritten. Once (due while the log holds no `legacy` event). What it did, in counts, or undefined when not due.
 */
// ponytail: a memory none of whose matters moves stays due, a cheap no-op each start; mark it done if that ever costs.
export function migrateMatterLog(dir: string, state = LIFE_STATE_DIR) {
  const memory = join(dir, "memory");
  const file = join(memory, "matter-log.jsonl");
  const legacyFile = join(memory, "matter-versions.jsonl");
  return onMemoryOnce(
    dir,
    () =>
      existsSync(legacyFile) &&
      !(
        existsSync(file) && readMatterLog(file).some((e) => e.kind === "legacy")
      ),
    {
      after: "Memory: matters moved into the matter log",
      before: "Memory: before matters move into the matter log",
      why: "his matters move into the matter log",
    },
    () => {
      const corrections = join(memory, "corrections.jsonl");
      const d = deletionsNow(corrections);
      const matters = readMatters(d, undefined, legacyFile);
      const desk = readDeskWork(state);
      const outcomes = carryLegacyMatters({
        corrections,
        d,
        decisions: join(memory, "decisions.jsonl"),
        desk,
        file,
        matters,
      });
      const done = matterLogMoveOf(matters, outcomes, desk.leases, file, d);
      log("run.end", { step: "memory.migrate.matter_log", ...done });
      return done;
    }
  );
}

/** The ids of the log's matters with no full reading yet (no key: moved before E2b-2) that `matter-versions.jsonl` holds. */
function unreadMatterIdsOf(memory: string) {
  const file = join(memory, "matter-log.jsonl");
  const legacyFile = join(memory, "matter-versions.jsonl");
  if (!(existsSync(file) && existsSync(legacyFile))) {
    return new Set<string>();
  }
  const d = deletionsNow(join(memory, "corrections.jsonl"));
  const legacy = new Set(
    readMatters(d, undefined, legacyFile).map((m) => m.id)
  );
  return new Set(
    projectMatterLog(d, undefined, file)
      .matters.filter((m) => !m.matterKey && legacy.has(m.id))
      .map((m) => m.id)
  );
}

/**
 * The log's matters moved in before it held a matter's whole reading and marks (#2443, E2b-1, E2b-2) take them from
 * their latest legacy version (`carryLegacyMarks`): one `revised` (its title, evidence, impact, delivery, deadline,
 * areas, next step, open premises, sources with their quotes, key, rules and material change), when it was last shown
 * (`notified`), his feedback and the closures he rejected; no opening written again. Due while one lacks its key. The
 * count of events written.
 */
// ponytail: a matter whose version cites no raw record takes no `revised` and keeps it due, a cheap no-op each start.
export function enrichMatterLog(dir: string) {
  const memory = join(dir, "memory");
  return onMemoryOnce(
    dir,
    () => unreadMatterIdsOf(memory).size > 0,
    {
      after: "Memory: the matter log holds each matter's reading",
      before: "Memory: before the matter log takes each matter's reading",
      why: "the matter log takes each matter's reading",
    },
    () => {
      const file = join(memory, "matter-log.jsonl");
      const d = deletionsNow(join(memory, "corrections.jsonl"));
      const ids = unreadMatterIdsOf(memory);
      const written = readMatters(
        d,
        undefined,
        join(memory, "matter-versions.jsonl")
      )
        .filter((m) => ids.has(m.id))
        .flatMap((m) => carryLegacyMarks(m, { d, file }));
      const done = { matters: ids.size, revised: written.length };
      log("run.end", { step: "memory.migrate.matter_reading", ...done });
      return done;
    }
  );
}

// Voice disk layout (life#709 B4): moves `APP_DATA/lifelog` -> `APP_MACHINE_DIR/voice`, `APP_DATA/lifelog-quiet` ->
// `APP_MACHINE_DIR/voice-quiet`, and `watch/lifelog.sqlite` -> `watch/voice.sqlite` via atomic same-volume renames.
// Never copies-then-deletes, never overwrites an existing target, and refuses while LifelogHost is running.

const VOICE_JOBS = [
  "voice-server",
  "voice-quiet",
  "voice-identity",
  "voice-embedder",
];
const SQLITE_SIDE_FILES = ["", "-wal", "-shm"];

/** Options for `migrateVoiceDisk` (tests pass temporary folders and stubs). */
export interface VoiceDiskMove {
  appData?: string;
  canMoveFolders?: boolean;
  isHostRunning?: () => Promise<boolean>;
  machineDir?: string;
  state?: string;
  stopJob?: (name: string, o?: { keepPlist?: boolean }) => Promise<void>;
}

/** Only the installed app (never a git checkout) running on his own Life (never a copy or demo) may move his live machine state. */
export const isAppOnOwnLife = (dir = OWNER_DATA_DIR, codeDir = LIFE_CODE_DIR) =>
  !existsSync(join(codeDir, ".git")) && isOwnLife(dir);

const isLifelogHostRunning = async () =>
  WINDOWS ? false : (await exec(["pgrep", "-x", "LifelogHost"])).code === 0;

/** Atomic same-volume rename, never copy-then-delete. */
function atomicMove(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EXDEV") {
      throw new Error(
        `cannot move ${from} to ${to} across volumes; move it by hand`,
        { cause: e }
      );
    }
    throw e;
  }
}

/** Rewrites `from` -> `to` in an owner-only file (`server.env`), keeping mode 0600 on every byte. */
function rewriteOwnerOnly(path: string, from: string, to: string) {
  if (!existsSync(path)) {
    return false;
  }
  const text = readFileSync(path, "utf8");
  const next = text.replaceAll(from, to);
  if (next === text) {
    return false;
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, next, { mode: 0o600 });
  if (!WINDOWS) {
    chmodSync(tmp, 0o600);
  }
  renameSync(tmp, path);
  return true;
}

/** Renames a SQLite file together with any WAL/SHM companions present beside it. */
function moveSqliteWithSides(from: string, to: string) {
  for (const suffix of SQLITE_SIDE_FILES) {
    if (existsSync(`${from}${suffix}`)) {
      atomicMove(`${from}${suffix}`, `${to}${suffix}`);
    }
  }
}

/** Refuses if any planned move already has a target on disk, so nothing is overwritten. */
function assertNoDiskConflicts(pairs: [boolean, string, string][]) {
  const conflicts = pairs
    .filter(([planned, , to]) => planned && existsSync(to))
    .map(([, from, to]) => `${from} and ${to}`);
  if (conflicts.length > 0) {
    throw new Error(
      `both old and new voice paths exist (${conflicts.join("; ")}); move nothing`
    );
  }
}

/** Ensures LifelogHost is not running and boots out all voice launchd jobs (keeping plists for `voice start --refresh`) before renaming live folders. */
async function stopVoiceBeforeMove(o: VoiceDiskMove) {
  const checkHost = o.isHostRunning ?? isLifelogHostRunning;
  if (await checkHost()) {
    throw new Error(
      "LifelogHost is still running; quit it before moving voice's folders"
    );
  }
  if (!WINDOWS) {
    const stop = o.stopJob ?? stopRunning;
    for (const job of VOICE_JOBS) {
      // Keep each plist intact so `life voice start --refresh` sees `hasVoiceJobs() === true` and restarts them.
      // biome-ignore lint/performance/noAwaitInLoops: stop each launchd job before moving open files
      await stop(job, { keepPlist: true });
    }
  }
}

/**
 * Moves voice's legacy folders (`APP_DATA/lifelog`, `APP_DATA/lifelog-quiet`) and watch store (`watch/lifelog.sqlite`)
 * into `APP_MACHINE_DIR/voice*` and `watch/voice.sqlite`. Runs only once per machine under its own lock, only from
 * the installed app on his own Life (never from a dev checkout or a copy/demo). Returns what moved, or null when nothing old remained.
 */
export async function migrateVoiceDisk(o: VoiceDiskMove = {}) {
  const appData = o.appData ?? APP_DATA;
  const machineDir = o.machineDir ?? APP_MACHINE_DIR;
  const state = o.state ?? LIFE_STATE_DIR;
  const canMoveFolders = o.canMoveFolders ?? isAppOnOwnLife();
  const canMoveWatch = !isAppState(state);

  const oldVoice = join(appData, "lifelog");
  const newVoice = join(machineDir, "voice");
  const oldQuiet = join(appData, "lifelog-quiet");
  const newQuiet = join(machineDir, "voice-quiet");
  const oldWatch = join(state, "watch", "lifelog.sqlite");
  const newWatch = join(state, "watch", "voice.sqlite");

  const pending = () => ({
    quiet: canMoveFolders && existsSync(oldQuiet),
    voice: canMoveFolders && existsSync(oldVoice),
    watch: canMoveWatch && existsSync(oldWatch),
  });
  const initial = pending();
  if (!(initial.voice || initial.quiet || initial.watch)) {
    return null;
  }

  mkdirSync(machineDir, { recursive: true });
  const lock = join(machineDir, "voice-disk.migrate.lock");
  const owner = waitFor(lock, "voice disk step");
  try {
    const plan = pending();
    if (!(plan.voice || plan.quiet || plan.watch)) {
      return null;
    }
    assertNoDiskConflicts([
      [plan.voice, oldVoice, newVoice],
      [plan.quiet, oldQuiet, newQuiet],
      [plan.watch, oldWatch, newWatch],
    ]);
    if (plan.voice || plan.quiet) {
      await stopVoiceBeforeMove(o);
    }
    let serverEnv = false;
    if (plan.voice) {
      atomicMove(oldVoice, newVoice);
      serverEnv = rewriteOwnerOnly(
        join(newVoice, "server.env"),
        oldVoice,
        newVoice
      );
    }
    if (plan.quiet) {
      atomicMove(oldQuiet, newQuiet);
    }
    if (plan.watch) {
      moveSqliteWithSides(oldWatch, newWatch);
    }
    return { ...plan, serverEnv };
  } finally {
    releasePath(lock, owner);
  }
}

/** Every step of this release, on every start (`cli.ts`), before any command reads the settings or his memory. */
export async function migrateSettings(
  state = LIFE_STATE_DIR,
  dir = OWNER_DATA_DIR
) {
  migrateSettingsFile(state);
  await migrateCorrections(dir);
  await migrateMatterNames(dir, state);
  await migrateStepKinds(dir);
  await migrateDecisionNames(dir, state);
  await migrateDraftFiles(dir);
  await migrateMatterLog(dir, state);
  await enrichMatterLog(dir);
  const moved = await migrateVoiceDisk({
    canMoveFolders: isAppOnOwnLife(dir),
    state,
  });
  if (moved) {
    log("run.end", { moved, step: "voice.migrate.disk" });
  }
}
