import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock } from "../core/clock";
import { linesAndTailOf, linesOf, writeWhole } from "../core/files";
import { releasePath, takeOwned } from "../core/lock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LIFE_CODE_DIR, LIFE_STATE_DIR, OWNER_DATA_DIR } from "../core/paths";
import { isAppState, isOwnLife } from "../core/platform";
import { Settings, writeSettings } from "../core/settings";
import {
  appendMatterEvent,
  withSendersOf,
} from "../memory/matters/matter-events";
import { readMatters } from "../memory/matters/matter-store";
import { commitMemory, deletionsNow } from "../memory/memory-files";
import { LOCK } from "../memory/memory-lock";
import { messageSenderOf } from "../memory/message-by-id";
import { isDerivedRefOf } from "../memory/refs";
import { nameKey } from "../memory/units";
import { MatterEvent, type RawRef } from "../records/matter-event";
import type { GoogleCalendar } from "./google-calendar";

// This release's steps (.claude/rules/memory.md, "A rename or a new field backfills"). `migrateSettingsFile` drops
// retired settings keys before a command reads `settings.json` (`cli.ts`, skipped on the app's state from a checkout);
// `runReleaseMigrations` runs the memory steps only from the installed app's start (`cli.ts` `app` on the Mac,
// `windows/supervise.ts` on Windows, behind `IS_COMPILED_HELPER`), under memory's lock, before any helper starts. The
// settings lose `agents` (spoken asks PR 3, Direction's OK of 21 Nov
// 2026) and `notifications` (Life's own checks stop pushing, his yes of 25 Nov 2026, question 18) and `aura` (the halo removed, his yes of 9 Dec 2026); his "I don't care" on a name (`not-worth-naming`, by name) becomes his dismissal of that
// name's question (`decision-dismissed`, by its ref, 6 Dec 2026); Life's card events in his calendar take the decision tag (#2452,
// `migrateDecisionEventTags`, run by the appointments sync, not here); each message a matter cites takes its sender (#2532,
// `migrateMessageSenders`). Delete each once
// it has run on his install.

/** The settings' keys this release drops. */
const GONE = ["agents", "notifications", "aura"];

/**
 * The settings without the keys that went; a file with none of them comes back as it is. Never through the strict
 * parser: an old key would throw.
 */
export const settingsOf = (old: Record<string, unknown>) =>
  GONE.some((k) => k in old)
    ? Object.fromEntries(Object.entries(old).filter(([k]) => !GONE.includes(k)))
    : old;

/** Only the installed app (never a git checkout) running on his own Life (never a copy or demo) may move his live machine state. */
export const isAppOnOwnLife = (dir = OWNER_DATA_DIR, codeDir = LIFE_CODE_DIR) =>
  !existsSync(join(codeDir, ".git")) && isOwnLife(dir);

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
export function migrateSettingsFile(state = LIFE_STATE_DIR) {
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
  /** What it moves, for a checkout's refusal. */
  what: string;
}

/**
 * Rewrites `memory/<file>` in `dir` line for line (same count, same order, `writeWhole`) when a line is old, under
 * memory's lock, committed in his data repo before and after. Only the app does it on his own data: a checkout stops.
 */
async function rewriteMemoryLines(dir: string, step: MemoryStep) {
  const path = join(dir, "memory", step.file);
  const isDue = () =>
    existsSync(path) && linesAndTailOf(path).lines.some(step.isOld);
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
    const { lines, tail, wholeTail } = linesAndTailOf(path);
    if (isRepo) {
      await commitMemory(["memory"], step.before, dir);
    }
    // An unterminated tail stays unterminated: a whole row rewritten like the others, a torn one byte for byte.
    const out = lines.map(step.lineOf).join("\n");
    writeWhole(
      path,
      wholeTail
        ? out
        : Buffer.concat([Buffer.from(lines.length ? `${out}\n` : ""), tail])
    );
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
 * Attention matters are matters (his yes of 6 Dec 2026): his corrections' matter version keys read `matter:`
 * (`matterKeyLineOf`), and Life's state `watch/attention-seen.json` becomes `watch/matter-seen.json` (`state`, absent
 * for a replayed copy). The corrections step is committed before (the backup) and after, under memory's lock.
 */
export async function migrateMatterNames(dir: string, state?: string) {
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

/** A stored draft's one file as it was stamped: `{mime, name, path, sha256, size}`. */
const OLD_FILE = '"file":{"mime"';

interface DraftLine {
  file?: unknown;
  files?: unknown[];
}
const withFilesOf = ({ file, ...d }: DraftLine) =>
  file === undefined ? d : { ...d, files: [file] };

/** One matter log line as it reads now: each message it cites with its sender (`withSendersOf`); any other line byte for byte. */
export function senderLineOf(line: string, senderOf = messageSenderOf) {
  if (!line.includes('"msg:')) {
    return line;
  }
  const e = JSON.parse(line) as object;
  const next = withSendersOf(e, senderOf);
  return Bun.deepEquals(next, e) ? line : JSON.stringify(next);
}

/**
 * Each message a matter cites carries its sender (`senderLineOf`; his yes of 8 Dec 2026, #2532), so its card names who
 * wrote it without reading a store.
 */
// ponytail: a message that can't be opened (its source off, deleted) keeps its ref without a sender and is read again
// on each start; mark the step done if that ever costs.
export const migrateMessageSenders = (dir: string) =>
  rewriteMemoryLines(dir, {
    after: "Memory: the messages a matter cites carry their senders",
    before: "Memory: before the messages a matter cites take their senders",
    file: "matter-log.jsonl",
    isOld: (l) => senderLineOf(l) !== l,
    lineOf: senderLineOf,
    what: "his matters cite messages without their senders",
  });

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
 * A card is a decision (his yes of 9 Dec 2026, #2452): each of Life's events written on his answer to one
 * (`decision-event-calendar.ts`) still stamped `lifeOutput=card` takes `lifeDecision` (was `lifeCard`) and
 * `lifeOutput=decision`, nothing else of it changed; `lifeCard` is emptied (gog cannot remove a property). Found by
 * that private property alone, so no other event is touched; none left, it changes nothing. One that fails keeps its
 * stamp for the next run. Run by the app's appointments sync, under its lock (`appointments-calendar.ts`), never on
 * start: it calls Google. The count rewritten.
 */
export async function migrateDecisionEventTags(
  cal: Pick<GoogleCalendar, "list" | "retag">
) {
  const step = "calendar.migrate.decision_tags";
  const old = (
    await cal.list(
      "2000-01-01T00:00:00Z",
      "2100-01-01T00:00:00Z",
      "lifeOutput=card"
    )
  ).filter((e) => e.props.lifeOutput === "card");
  if (old.length === 0) {
    return 0;
  }
  log("run.start", { events: old.length, step });
  const done = await Promise.allSettled(
    old.map((e) =>
      cal.retag(e.id, {
        lifeCard: "",
        lifeDecision: e.props.lifeCard ?? "",
        lifeOutput: "decision",
      })
    )
  );
  for (const r of done) {
    if (r.status === "rejected") {
      log("run.error", { ...errorOf(r.reason), step });
    }
  }
  const rewritten = done.filter((r) => r.status === "fulfilled").length;
  log("run.end", { events: old.length, rewritten, step });
  return rewritten;
}

/**
 * Runs one-time data repair `step` on the memory at `dir` when its done marker in `state` (`migrations/<name>.done`)
 * does not exist yet: zero-cost check at start (reads neither the log nor corrections). Under memory's lock (checked
 * again inside it), committed before (the backup, `before`) and after (`after`); refused from a checkout on his own
 * data: only the app does it there. Writes the marker once done.
 */
async function onMemoryOnce<T>(
  dir: string,
  state: string,
  what: { after: string; before: string; name: string; why: string },
  step: () => T
) {
  const marker = join(state, "migrations", `${what.name}.done`);
  const isDue = () => !existsSync(marker);
  if (!isDue()) {
    return;
  }
  if (existsSync(join(LIFE_CODE_DIR, ".git")) && isOwnLife(dir)) {
    throw new Error(
      `${what.why}: only the new Life.app does it (.claude/rules/memory.md, "A rename or a new field backfills")`
    );
  }
  const isRepo = existsSync(join(dir, ".git"));
  const owner = waitFor(LOCK, what.name);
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
    mkdirSync(dirname(marker), { recursive: true });
    writeWhole(marker, `${clock().toISOString()}\n`);
    return done;
  } finally {
    releasePath(LOCK, owner);
  }
}

type MatterPin = Extract<MatterEvent, { kind: "pin" }>["pin"];

type LegacyMatter = ReturnType<typeof readMatters>[number];
type EmitEvent = (
  draft: Parameters<typeof appendMatterEvent>[0]
) => MatterEvent | undefined;

const FIX_3A_DAY = "2026-12-06";

function pinFromCorrectionOf(c: Record<string, unknown>) {
  switch (c.kind) {
    case "matter-direction":
      return c.goal ? { field: "goal", value: c.goal } : undefined;
    case "matter-icon":
      return { field: "icon", value: c.icon };
    case "matter-important":
      return { field: "important", value: c.important };
    case "matter-project":
      return { field: "projects", value: [c.project] };
    default:
      return;
  }
}

const jsonObjectsOf = (file: string): Record<string, unknown>[] =>
  existsSync(file)
    ? linesOf(file).flatMap((l) => {
        try {
          return [JSON.parse(l) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
    : [];

const correctionMatchesMatter = (c: Record<string, unknown>, m: LegacyMatter) =>
  c.matter === m.id ||
  (c.matter === undefined &&
    Array.isArray(c.steps) &&
    c.steps.some((r) => m.steps.some((s) => s.ref === r)));

function pinsOfClosedMatter(
  m: LegacyMatter,
  corrections: readonly Record<string, unknown>[]
): MatterPin[] {
  const pins = new Map<string, MatterPin>();
  if (m.feedback) {
    pins.set("feedback", { field: "feedback", value: m.feedback });
  }
  if (m.rejectedClosures?.length) {
    pins.set("rejectedClosures", {
      field: "rejectedClosures",
      value: m.rejectedClosures,
    });
  }
  for (const c of corrections) {
    if (!correctionMatchesMatter(c, m)) {
      continue;
    }
    const parsed = MatterEvent.safeParse({
      at: m.at,
      by: "owner",
      id: "mev_000000000000",
      kind: "pin",
      matterId: m.id,
      pin: pinFromCorrectionOf(c),
    });
    if (parsed.success && parsed.data.kind === "pin") {
      pins.set(parsed.data.pin.field, parsed.data.pin);
    }
  }
  return [...pins.values()];
}

const rawByOf = (refs: readonly RawRef[]) =>
  refs.some((r) => !isDerivedRefOf(r.ref)) ? "code" : "owner";

function emitStepsOfClosedMatter(
  m: LegacyMatter,
  primary: RawRef,
  refAt: (ref: string, at: string) => RawRef,
  emit: EmitEvent
) {
  for (const s of m.steps) {
    const stepRefs = [
      refAt(s.ref, m.at),
      ...(!isDerivedRefOf(primary.ref) && primary.ref !== s.ref
        ? [primary]
        : []),
    ].slice(0, 6);
    const by = rawByOf(stepRefs);
    const step = emit({
      at: m.at,
      by,
      ...(s.due ? { due: s.due } : {}),
      kind: "step",
      matterId: m.id,
      owes: "owner",
      refs: stepRefs,
      ...(s.kind ? { stepKind: s.kind } : {}),
      text: s.ref.slice(0, 200),
    });
    if (step && (s.ending === "done" || s.ending === "dismissed")) {
      emit({
        at: m.closedAt ?? m.at,
        by,
        ending: s.ending === "done" ? "done" : "dropped",
        kind: "step_ended",
        matterId: m.id,
        refs: stepRefs,
        step: step.id,
      });
    }
  }
}

function recloseMatterInLog(
  m: LegacyMatter,
  corrections: readonly Record<string, unknown>[],
  emit: EmitEvent
) {
  const sourceRefs: RawRef[] = m.sources.map((s) => ({
    at: s.at,
    ref: s.sourceRef,
    ...(s.channel ? { channel: s.channel } : {}),
    ...(s.quote ? { quote: s.quote } : {}),
  }));
  const byRef = new Map(sourceRefs.map((r) => [r.ref, r]));
  const refAt = (ref: string, at: string): RawRef =>
    byRef.get(ref) ?? { at, ref };
  const sorted = sourceRefs.toSorted(
    (a, b) => Date.parse(a.at) - Date.parse(b.at)
  );
  const primary = sorted.find((r) => !isDerivedRefOf(r.ref)) ??
    (m.primarySource ? refAt(m.primarySource, m.at) : undefined) ??
    sorted[0] ?? { at: m.at, ref: m.id };
  const orderedSources = [
    ...sourceRefs.filter((r) => !isDerivedRefOf(r.ref)),
    ...sourceRefs.filter((r) => isDerivedRefOf(r.ref)),
  ].slice(0, 6);
  const opened = emit({
    at: m.at,
    by: isDerivedRefOf(primary.ref) ? "owner" : "code",
    deadline: m.deadline,
    delivery: m.delivery,
    evidence: m.evidence,
    goal: m.goal,
    impact: m.impact,
    kind: "opened",
    materialChange: m.materialChange,
    matterId: m.id,
    matterKey: m.matterKey,
    nextLook: m.nextLook,
    origin: "inferred",
    people: m.people,
    policyHash: m.policyHash,
    primary,
    projects: m.projects,
    title: m.title,
  });
  if (!opened) {
    return false;
  }
  if (orderedSources.length > 0) {
    emit({
      areas: m.areas,
      at: m.at,
      by: rawByOf(orderedSources),
      deadline: m.deadline,
      delivery: m.delivery,
      evidence: m.evidence,
      impact: m.impact,
      kind: "revised",
      materialChange: m.materialChange,
      matterId: m.id,
      matterKey: m.matterKey,
      nextLook: m.nextLook,
      nextStep: m.nextStep,
      policyHash: m.policyHash,
      refs: orderedSources,
      title: m.title,
      unknowns: m.unknowns,
    });
  }
  emitStepsOfClosedMatter(m, primary, refAt, emit);
  for (const pin of pinsOfClosedMatter(m, corrections)) {
    emit({ at: m.at, by: "owner", kind: "pin", matterId: m.id, pin });
  }
  return Boolean(
    emit({
      at: m.closedAt ?? m.at,
      by: "owner",
      ending: m.state === "done" ? "done" : "dropped",
      kind: "closed",
      matterId: m.id,
      refs: (m.closingRefs ?? [])
        .slice(0, 6)
        .map((ref) => refAt(ref, m.closedAt ?? m.at)),
    })
  );
}

/**
 * Fix 3A data repair (#2881, PR 4a): re-closes the matters closed on 6 Dec 2026 in the legacy versions file that the
 * 6 Dec migration left out of `matter-log.jsonl`, appending the narrow events that bring each in as a closed matter
 * with its last version's state, steps, and his marks. Runs once per install behind its done marker in `state`.
 */
export function repairFix3aCloses(dir: string, state = LIFE_STATE_DIR) {
  return onMemoryOnce(
    dir,
    state,
    {
      after: "Memory: re-closed 6 Dec matters in the matter log",
      before: "Memory: before re-closing 6 Dec matters in the matter log",
      name: "fix-3a-closes",
      why: "his 6 Dec closed matters move into the matter log",
    },
    () => {
      const memory = join(dir, "memory");
      const logFile = join(memory, "matter-log.jsonl");
      const versionsFile = join(memory, "matter-versions.jsonl");
      const byKind: Record<string, number> = {};
      if (!(existsSync(logFile) && existsSync(versionsFile))) {
        return { appended: 0, byKind, matters: 0 };
      }
      const inLog = new Set(
        jsonObjectsOf(logFile).flatMap((o) =>
          typeof o.matterId === "string" ? [o.matterId] : []
        )
      );
      const corrFile = join(memory, "corrections.jsonl");
      const d = deletionsNow(corrFile);
      const missing = readMatters(d, undefined, versionsFile).filter(
        (m) =>
          (m.state === "done" || m.state === "dismissed") &&
          m.at.startsWith(FIX_3A_DAY) &&
          !inLog.has(m.id)
      );
      if (missing.length === 0) {
        return { appended: 0, byKind, matters: 0 };
      }
      const corrections = jsonObjectsOf(corrFile);
      let appended = 0;
      let matters = 0;
      const emit: EmitEvent = (draft) => {
        const res = appendMatterEvent(draft, { d, file: logFile });
        if ("event" in res && res.event) {
          appended += 1;
          byKind[res.event.kind] = (byKind[res.event.kind] ?? 0) + 1;
          return res.event;
        }
      };
      for (const m of missing) {
        if (recloseMatterInLog(m, corrections, emit)) {
          matters += 1;
        }
      }
      const done = { appended, byKind, matters };
      log("run.end", { step: "memory.repair.fix_3a_closes", ...done });
      return done;
    }
  );
}

/** Every step of this release, run only by the installed app at its start (`cli.ts` `app`, `windows/supervise.ts`), before any helper starts. */
export async function runReleaseMigrations(
  state = LIFE_STATE_DIR,
  dir = OWNER_DATA_DIR
) {
  migrateSettingsFile(state);
  await migrateCorrections(dir);
  await migrateMatterNames(dir, state);
  await migrateDecisionNames(dir, state);
  await migrateDraftFiles(dir);
  await migrateMessageSenders(dir);
  await repairFix3aCloses(dir, state);
}
