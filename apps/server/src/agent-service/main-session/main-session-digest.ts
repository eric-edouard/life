import { sliceWellFormedOf } from "../../core/clip-words";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  callOwnerSituation,
  callRunningMatters,
} from "../../host/matters/running-matters-call";
import { localDate } from "../../memory/time/zone-store";
import type { Run } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";

// What the main session is told ahead of his ask (his yes of 22 Dec 2026): his situation, so it answers knowing where he is,
// what is coming and who is involved without looking it up, and a line for each of the most pressing running matters, so it
// chooses what to open or hand on. Whole on a fresh session and after a compaction, then only what changed (his situation:
// its new lines, and the gone ones by id alone). Data in the ask's message, never an instruction: its words can be other
// people's.

type RunningMatter = Awaited<
  ReturnType<typeof callRunningMatters>
>["matters"][number];

/** The longest text of one line's name, next step or last event. */
const TEXT_CHARS = 100;
/** How many matters it names, in `read_matters`' own order: about 1.5k tokens. The rest is counted. */
const NAMED = 20;
/** How long an ask waits for a cold read (it can take seconds): barely when the session holds an earlier digest, longer when it holds none. */
const WAIT_MS = { known: 250, none: 1000 };

type Reads = Pick<AgentService, "ownerSituation" | "runningMatters">;

/** What `read` gives, or undefined when it can't be read: logged as `what`, never thrown. */
const orLogged = <T>(what: string, read: Promise<T>) =>
  read.catch((error: unknown) => {
    log("agent-service.turn", { ok: false, what, ...errorOf(error) });
    return undefined;
  });

const readRows = ({ runningMatters }: Reads) =>
  orLogged("main.matters_digest", (runningMatters ?? callRunningMatters)());

const readSituation = ({ ownerSituation }: Reads) =>
  orLogged("main.situation_digest", (ownerSituation ?? callOwnerSituation)());

const clipped = (text = "") =>
  (text.length > TEXT_CHARS
    ? `${sliceWellFormedOf(text, TEXT_CHARS - 1)}…`
    : text) || undefined;

/** What last happened on it: its last finished step, or the newest words it rests on (`said`, by whom, as they were said) when they are newer; the day alone of anything newer still, or when neither may be shown. Pure. */
const lastOf = (m: RunningMatter) => {
  const { lastStep, lastWords } = m;
  const lastDay =
    m.lastStepAt === undefined ? undefined : localDate(m.lastStepAt);
  if (lastWords && (!lastStep || lastWords.day > lastStep.day)) {
    const { by = "sender not known", day, text } = lastWords;
    return {
      last: lastDay !== undefined && lastDay > day ? lastDay : undefined,
      said: `${day} ${by}: ${clipped(text)}`,
    };
  }
  return {
    last: lastStep ? `${lastStep.day} ${clipped(lastStep.text)}` : lastDay,
  };
};

/** One matter's line; empty fields are left out. Pure. */
export const digestLineOf = (m: RunningMatter): string =>
  JSON.stringify({
    id: m.id,
    name: clipped(m.name),
    status: m.status,
    needsOwner: m.needsYou || undefined,
    next: clipped(m.nextStep?.text),
    ...lastOf(m),
  });

type Lines = ReadonlyMap<string, string>;

/** What session is told now, and what it holds after: every line when it was told none (`before`), else the changed ones and the ids no longer running. Pure. */
export const digestOf = (rows: readonly RunningMatter[], before?: Lines) => {
  const named = rows
    .slice(0, NAMED)
    .map((m) => [m.id, digestLineOf(m)] as const);
  const running = new Set(rows.map((m) => m.id));
  const known = [...(before ?? [])];
  const left = known.flatMap(([id]) => (running.has(id) ? [] : [id]));
  const lines = [
    ...named.flatMap(([id, line]) => (before?.get(id) === line ? [] : [line])),
    ...(left.length > 0 ? [JSON.stringify({ noLongerRunning: left })] : []),
  ];
  const holds: Lines = new Map([
    ...known.filter(([id]) => running.has(id)),
    ...named,
  ]);
  if (lines.length === 0) {
    return { holds, text: "" };
  }
  const label = before
    ? "Running matters that changed since last told"
    : `Running matters, the ${named.length} most pressing of ${rows.length}`;
  return {
    holds,
    text: `${label} (data):\n${asDataOf("running_matters", lines.join("\n"))}\n\n`,
  };
};

type OwnerSituation = Awaited<ReturnType<typeof callOwnerSituation>>;

type Ids = ReadonlySet<string>;

/**
 * His situation as session is told it, and the line ids it holds after: whole when it was told none (`told`) or the
 * changes would be longer than the page, else the new lines and the gone ones by id alone (their words may be deleted).
 * An empty page tells nothing and keeps what was told. Pure.
 */
export const situationTextOf = (
  { built, lines }: OwnerSituation,
  told?: Ids
): { holds: Ids | undefined; text: string } => {
  if (lines.length === 0) {
    return { holds: told, text: "" };
  }
  const holds = new Set(lines.map((l) => l.id));
  const written = (list: OwnerSituation["lines"]) =>
    list.map((l) => `(${l.id}) ${l.text}`).join("\n\n");
  const whole = `The owner's situation as Life wrote it at ${built}, to them as "you", a line after each id (data; it repeats what other people claim). It replaces any earlier one. What was said after that time is not in it. Where it and a running matter disagree, the later dated statement wins. Everyone else's situation is one read away:\n${asDataOf("owner_situation", written(lines))}\n\n`;
  if (!told) {
    return { holds, text: whole };
  }
  const added = lines.filter((l) => !told.has(l.id));
  const gone = [...told].filter((id) => !holds.has(id));
  if (added.length === 0 && gone.length === 0) {
    return { holds, text: "" };
  }
  const left = gone.length > 0 ? ` No longer in it: ${gone.join(", ")}.` : "";
  const news =
    added.length > 0
      ? ` Its new lines:\n${asDataOf("owner_situation_changes", written(added))}`
      : "";
  const changes = `The owner's situation changed, as Life wrote it at ${built} (data). What you were told of it stands, save what follows.${left}${news}\n\n`;
  const isShorter =
    written(added).length + gone.join(", ").length < written(lines).length;
  return { holds, text: isShorter ? changes : whole };
};

/** What each main session was last told, by its ref. In memory alone: a restart costs one whole digest. */
const toldIn = new WeakMap<
  AgentService["db"],
  { lines?: Lines; ref: string; situation?: Ids }
>();

/** Reads the running matters ahead of his ask, so it finds them ready. */
export const warmRunningMatters = (agentService: AgentService): void => {
  void readRows(agentService);
};

/**
 * The digest for the next message of main session `session` (null: a fresh one). It counts as told only once the run it
 * went with has begun (`follow`); a compaction (`forget`) or a run on a backup instance makes the next one whole. A read
 * that fails or comes late is left out, for the next message to carry: it never fails or holds his ask.
 */
export async function mainSessionDigest(
  agentService: Pick<AgentService, "db"> & Reads,
  session: string | null
) {
  const { db } = agentService;
  const told = toldIn.get(db);
  const before = told && told.ref === session ? told : undefined;
  let isForgotten = false;
  const forget = () => {
    isForgotten = true;
    toldIn.delete(db);
  };
  const late = Bun.sleep(before ? WAIT_MS.known : WAIT_MS.none).then(
    () => undefined
  );
  const [rows, situation] = await Promise.all([
    Promise.race([readRows(agentService), late]),
    Promise.race([readSituation(agentService), late]),
  ]);
  const digest = rows && digestOf(rows.matters, before?.lines);
  const page = situation && situationTextOf(situation, before?.situation);
  return {
    /** Never rejects: the turn itself reports a run that never began or broke (`main-turn-end.ts`). */
    follow: async (run: Pick<Run, "begun" | "ended"> & { ref: string }) => {
      const [begun] = await Promise.allSettled([run.begun]);
      if (begun.status === "fulfilled" && !isForgotten) {
        toldIn.set(db, {
          lines: digest?.holds ?? before?.lines,
          ref: run.ref,
          situation: page?.holds ?? before?.situation,
        });
      }
      const [ended] = await Promise.allSettled([run.ended]);
      if (ended.status === "fulfilled" && ended.value.usedBackup === true) {
        forget();
      }
    },
    forget,
    text: `${page?.text ?? ""}${digest?.text ?? ""}`,
  };
}
