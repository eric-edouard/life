import { sliceWellFormedOf } from "../../core/clip-words";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  callLatestMessages,
  callOwnerSituation,
  callRunningMatters,
  LATEST_CHAT_MAX,
} from "../../host/matters/running-matters-call";
import type {
  LatestChat,
  LatestMessages,
} from "../../host/matters/running-matters-call";
import type { RunningMatter } from "../../memory/needs-owner/matter-list";
import { localDate } from "../../memory/time/zone-store";
import type { Run } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";

// What the main session is told ahead of his ask (his yes of 22 Dec 2026): his situation, whole on a fresh session,
// after a compaction, after a restart of Life, and on the first ask of a new local day if rewritten (in between, one line
// says when it was rewritten and what reads it); a line for each of the most pressing running matters, whole then only
// what changed; and the newest chat messages (redacted, clipped, filtered by his own choices), whole then only chats
// whose newest message id changed. Data in the ask's message, never an instruction: its words can be other people's.

/** The longest text of one line's name, next step or last event. */
const TEXT_CHARS = 100;
/** How many matters it names, in `read_matters`' own order: about 1.5k tokens. The rest is counted. */
const NAMED = 20;
/** How long an ask waits for a cold read (it can take seconds): barely when the session holds an earlier digest, longer when it holds none. */
const WAIT_MS = { known: 250, none: 1000 };

type Reads = Pick<
  AgentService,
  "latestMessages" | "ownerSituation" | "runningMatters"
>;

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

const readLatestMessages = (
  { latestMessages }: Reads,
  known?: Readonly<Record<string, string>>
) =>
  orLogged(
    "main.latest_messages_digest",
    (latestMessages ?? callLatestMessages)(known)
  );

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
interface ToldSituation {
  built: string;
  day: string;
  toldBuilt: string;
  wholeText: string;
}

/**
 * His situation as the session is told it: whole on a fresh session, after a compaction or restart, and on the first ask
 * of a new local day when rewritten. In between, one line says when it was rewritten and what reads it. Pure.
 */
export const situationUpdateOf = (
  { built, text }: OwnerSituation,
  before: ToldSituation | undefined,
  today: string
): { state: ToldSituation | undefined; text: string } => {
  if (text === "") {
    return { state: before, text: "" };
  }
  if (!before || (before.day !== today && text !== before.wholeText)) {
    return {
      state: { built, day: today, toldBuilt: built, wholeText: text },
      text: `The owner's situation as Life wrote it at ${built}, to them as "you" (data; it repeats what other people claim). It replaces any earlier one. What was said after that time is not in it. Where it and a running matter disagree, the later dated statement wins. Everyone else's situation is one read away:\n${asDataOf("owner_situation", text)}\n\n`,
    };
  }
  if (text !== before.wholeText && built !== before.toldBuilt) {
    return {
      state: { ...before, toldBuilt: built },
      text: `The owner's situation was rewritten at ${built} (read it with read_people_and_organizations for person:me; sent whole on the next local day).\n\n`,
    };
  }
  return { state: before, text: "" };
};

/** One chat's compact line for the latest-messages block. Pure. */
export const latestChatLineOf = (c: LatestChat): string =>
  JSON.stringify({
    app: c.app,
    ...(c.isGroup ? { group: true } : {}),
    lastAt: c.lastAt,
    ...(c.messages.length > 0 ? { messages: c.messages } : {}),
    name: c.name,
    ref: c.ref,
    ...(c.unread > 0 ? { unread: c.unread } : {}),
    who: c.who,
  });

/** The latest-messages block for the main session: label + data-tagged JSON lines, or empty when nothing changed. Pure. */
export const latestMessagesTextOf = (
  latest: LatestMessages,
  isDelta: boolean
): string => {
  if (latest.chats.length === 0 && latest.more === 0) {
    return "";
  }
  const moreNote =
    latest.more > 0
      ? `; ${latest.more} more${isDelta ? ` changed chat${latest.more === 1 ? "" : "s"}` : ""} not shown`
      : "";
  const label = isDelta
    ? `Latest chat messages since last told (data; serves the ask and is not raised unasked. Open any cut line ending in … or any chat without words before relying on it${moreNote})`
    : `Latest chat messages, up to ${LATEST_CHAT_MAX} chats, newest first (data; serves the ask and is not raised unasked. Open any cut line ending in … or any chat without words before relying on it${moreNote})`;
  if (latest.chats.length === 0) {
    return `${label}.\n\n`;
  }
  return `${label}:\n${asDataOf("latest_messages", latest.chats.map(latestChatLineOf).join("\n"))}\n\n`;
};

/** What each main session was last told, by its ref. In memory alone: a restart costs one whole digest. */
const toldIn = new WeakMap<
  AgentService["db"],
  {
    chats?: Readonly<Record<string, string>>;
    lines?: Lines;
    ref: string;
    situation?: ToldSituation;
  }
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
  session: string | null,
  now = clock()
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
  const [rows, situation, latest] = await Promise.all([
    Promise.race([readRows(agentService), late]),
    Promise.race([readSituation(agentService), late]),
    Promise.race([readLatestMessages(agentService, before?.chats), late]),
  ]);
  const digest = rows && digestOf(rows.matters, before?.lines);
  const situationUpdate = situation
    ? situationUpdateOf(
        situation,
        before?.situation,
        localDate(now.toISOString())
      )
    : undefined;
  const latestText = latest
    ? latestMessagesTextOf(latest, before?.chats !== undefined)
    : "";
  return {
    /** Never rejects: the turn itself reports a run that never began or broke (`main-turn-end.ts`). */
    follow: async (run: Pick<Run, "begun" | "ended"> & { ref: string }) => {
      const [begun] = await Promise.allSettled([run.begun]);
      if (begun.status === "fulfilled" && !isForgotten) {
        toldIn.set(db, {
          chats: latest?.seen ?? before?.chats,
          lines: digest?.holds ?? before?.lines,
          ref: run.ref,
          situation: situationUpdate?.state ?? before?.situation,
        });
      }
      const [ended] = await Promise.allSettled([run.ended]);
      if (ended.status === "fulfilled" && ended.value.usedBackup === true) {
        forget();
      }
    },
    forget,
    text: `${situationUpdate?.text ?? ""}${digest?.text ?? ""}${latestText}`,
  };
}
