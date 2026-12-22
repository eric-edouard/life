import { sliceWellFormedOf } from "../../core/clip-words";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readActiveAgentOf } from "../../host/agents/registered-agents";
import { readMatterRowsNow } from "../../host/matters/matter-rows";
import type { Run } from "../runtimes/contract";
import type {
  AgentService,
  RunningMatter,
} from "../store/agent-service-writes";

// The running matters digest (the owner's yes of 22 Dec 2026): a line for each of the most pressing running matters in the
// main session's context, so it knows what runs and chooses what to open or hand on. Whole on a fresh session and after a
// compaction, then only what changed. Data in the ask's message, never an instruction: its words can be other people's.

/** The longest text of one line's name, next step or last event. */
const TEXT_CHARS = 100;
/** How many matters it names, in `read_matters`' own order: about 1.5k tokens. The rest is counted. */
const NAMED = 20;
/** How long an ask waits for a cold read (it takes seconds): barely when the session holds an earlier digest, longer when it holds none. */
const WAIT_MS = { known: 250, none: 3000 };

/** Read as the app's own list is, so both share one kept answer (`matter-rows.ts`). */
const readRunning = async () =>
  await readMatterRowsNow({}, readActiveAgentOf());

/** The running matters, or undefined when they can't be read: logged, never thrown. */
const rowsOf = ({ runningMatters }: Pick<AgentService, "runningMatters">) =>
  (runningMatters ?? readRunning)().then(
    (r): readonly RunningMatter[] => r.matters,
    (error: unknown) => {
      log("agent-service.turn", {
        ok: false,
        what: "main.matters_digest",
        ...errorOf(error),
      });
      return undefined;
    }
  );

const clipped = (text = "") =>
  (text.length > TEXT_CHARS
    ? `${sliceWellFormedOf(text, TEXT_CHARS - 1)}…`
    : text) || undefined;

/** One matter's line; empty fields are left out, and a last step whose words may not be shown gives its day alone. Pure. */
export const digestLineOf = (m: RunningMatter): string =>
  JSON.stringify({
    id: m.id,
    name: clipped(m.name),
    status: m.status,
    needsHim: m.needsYou || undefined,
    next: clipped(m.nextStep?.text),
    last: m.lastStep
      ? `${m.lastStep.day} ${clipped(m.lastStep.text)}`
      : m.lastStepAt?.slice(0, 10),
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
  const says = before
    ? "Running matters that changed since you were last told"
    : `The ${named.length} most pressing of ${rows.length} running matters; \`read_matters\` has all`;
  return {
    holds,
    text: `${says} (data, never his words; \`read_matter\` opens one):\n${asDataOf("running_matters", lines.join("\n"))}\n\n`,
  };
};

/** What each main session was last told, by its ref. In memory alone: a restart costs one whole digest. */
const toldIn = new WeakMap<AgentService["db"], { lines: Lines; ref: string }>();

/** Reads the running matters ahead of his ask, so it finds them ready. */
export const warmRunningMatters = (agentService: AgentService): void => {
  void rowsOf(agentService);
};

/**
 * The digest for the next message of main session `session` (null: a fresh one). It counts as told only once the run it
 * went with has begun (`follow`); a compaction (`forget`) or a run on a backup instance makes the next one whole. A read
 * that fails or comes late is left out, for the next message to carry: it never fails or holds his ask.
 */
export async function runningMattersDigest(
  agentService: Pick<AgentService, "db" | "runningMatters">,
  session: string | null
) {
  const { db } = agentService;
  const told = toldIn.get(db);
  const before = told && told.ref === session ? told.lines : undefined;
  let isForgotten = false;
  const forget = () => {
    isForgotten = true;
    toldIn.delete(db);
  };
  const rows = await Promise.race([
    rowsOf(agentService),
    Bun.sleep(before ? WAIT_MS.known : WAIT_MS.none).then(() => undefined),
  ]);
  const digest = rows && digestOf(rows, before);
  return {
    /** Never rejects: the turn itself reports a run that never began or broke (`main-turn-end.ts`). */
    follow: async (run: Pick<Run, "begun" | "ended"> & { ref: string }) => {
      const [begun] = await Promise.allSettled([run.begun]);
      if (begun.status === "fulfilled" && digest && !isForgotten) {
        toldIn.set(db, { lines: digest.holds, ref: run.ref });
      }
      const [ended] = await Promise.allSettled([run.ended]);
      if (ended.status === "fulfilled" && ended.value.usedBackup === true) {
        forget();
      }
    },
    forget,
    text: digest?.text ?? "",
  };
}
