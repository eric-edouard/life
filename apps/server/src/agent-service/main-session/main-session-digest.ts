import { readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { openAssignments } from "../../agent-service-reads/agent-service-read";
import { sliceWellFormedOf } from "../../core/clip-words";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_MAIN_TOLD } from "../../core/paths";
import { writePrivate } from "../../core/secret";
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
import type { NotConnected } from "../../memory/units/not-connected";
import { notConnected } from "../../memory/units/not-connected";
import type { Run } from "../contracts/contract";
import type { AgentService } from "../store/agent-service-writes";
import { openItemsDigestOf } from "./main-session-open-items";
import type { ToldLines, ToldOpenItems } from "./main-session-open-items";
import {
  toldPrintOf,
  situationDigestOf,
  ToldSituation,
} from "./main-session-situation";

// What the main session is told ahead of his ask (his yes of 22 Dec 2026): his situation, so it answers knowing where he is,
// what is coming and who is involved without looking it up, a line for each of the most pressing running matters, so it
// chooses what to open or hand on, the newest chat messages (redacted, clipped, filtered by his own choices) and phone calls, his reminders
// and Life's questions still open. Whole on
// a fresh session and after a compaction, then only what changed (his situation: unchanged paragraphs by id; chats: those whose newest
// message id changed). Data in the ask's message, never an instruction: its words can be other people's.

/** The longest text of one line's name, next step or last event. */
const TEXT_CHARS = 100;
/** How many matters it names, in `read_matters`' own order: about 1.5k tokens. The rest is counted. */
const NAMED = 20;
/** How long an ask waits for each cold read (it can take seconds): barely when the session was told its like before, longer when it never was. */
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
    goal:
      m.goal?.text === m.name || m.goal?.text === m.nextStep?.text
        ? undefined
        : clipped(m.goal?.text),
    agent: m.agent,
    status: m.status,
    needsOwner: m.needsYou || undefined,
    next: clipped(m.nextStep?.text),
    ...lastOf(m),
  });

/** What session is told now, and what it holds after: every line when it was told none (`before`), else the changed ones and the ids no longer running. Pure. */
export const digestOf = (
  rows: readonly RunningMatter[],
  before?: ToldLines
) => {
  const named = rows
    .slice(0, NAMED)
    .map((m) => [m.id, digestLineOf(m)] as const);
  const running = new Set(rows.map((m) => m.id));
  const known = [...(before ?? [])];
  const left = known.flatMap(([id]) => (running.has(id) ? [] : [id]));
  const lines = [
    ...named.flatMap(([id, line]) =>
      before?.get(id) === toldPrintOf(line) ? [] : [line]
    ),
    ...(left.length > 0 ? [JSON.stringify({ noLongerRunning: left })] : []),
  ];
  const holds: ToldLines = new Map([
    ...known.filter(([id]) => running.has(id)),
    ...named.map(([id, line]) => [id, toldPrintOf(line)] as const),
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
  const head = isDelta
    ? "Latest chat messages since last told"
    : `Latest chat messages, up to ${LATEST_CHAT_MAX} chats, newest first`;
  const label = `${head} (data; one may be what this ask is about: judge whether it is, and if so say it briefly. The owner's standing instructions on this win. "…" marks cut text; a chat without words has not been screened yet; open the chat to read it${moreNote})`;
  if (latest.chats.length === 0) {
    return `${label}.\n\n`;
  }
  return `${label}:\n${asDataOf("latest_messages", latest.chats.map(latestChatLineOf).join("\n"))}\n\n`;
};

/** The phone calls the session was not told of yet: label + data-tagged JSON lines, or empty. Pure. */
export const latestCallsTextOf = (
  calls: LatestMessages["calls"],
  isDelta: boolean
): string =>
  calls.length === 0
    ? ""
    : `${isDelta ? "Phone calls since last told" : "Phone calls of the last 24 hours"}, newest first (data; who and how long, never what was said or whether it settled anything):\n${asDataOf("latest_calls", calls.map((c) => JSON.stringify(c)).join("\n"))}\n\n`;

/** Told lines' fingerprints by id, in a JSON file's shape. */
const Prints = z.array(z.tuple([z.string(), z.string()]));

/** Unconnected Life sources, fingerprinted so fresh/compacted sessions hear them once and warm sessions hear only changes. Pure. */
const notConnectedDigestOf = (
  missing: readonly NotConnected[],
  before: string | undefined
) => {
  const json = JSON.stringify(missing);
  const print = toldPrintOf(json);
  if (before === print) {
    return { holds: print, text: "" };
  }
  if (missing.length === 0) {
    return {
      holds: print,
      text:
        before === undefined
          ? ""
          : "All Life sources (messages, mail, calendar) are now connected.\n\n",
    };
  }
  const head =
    before === undefined
      ? "Not connected on this Life"
      : "Not connected on this Life (changed since last told)";
  return {
    holds: print,
    text: `${head} (data; a step needing one waits for the owner to connect it; each \`connectAt\` opens that page in Life):\n${asDataOf("not_connected", json)}\n\n`,
  };
};

/** What the main session was last told, by its ref. On disk, for a restart resumes the same session, which still holds it. */
const Told = z.object({
  chats: z.record(z.string(), z.string()).optional(),
  /** The session's newest compaction when it was told (`Runtime.session`): after another one, it holds a summary of this. */
  compaction: z.string().optional(),
  lines: Prints.optional(),
  notConnected: z.string().optional(),
  open: z
    .object({ questions: Prints, reminders: Prints, skills: Prints })
    .optional(),
  ref: z.string(),
  situation: ToldSituation.optional(),
});

type Told = z.infer<typeof Told>;

/** The record of session `session`, or undefined when nothing readable says what it was told. */
const readTold = (session: string | null) => {
  try {
    const told = Told.parse(
      JSON.parse(readFileSync(AGENT_SERVICE_MAIN_TOLD, "utf8"))
    );
    return told.ref === session ? told : undefined;
  } catch {
    return undefined;
  }
};

/** What session `session` was last told and still holds; without a record, after another compaction or one unknown (null), the next digest is whole. */
const toldTo = (session: string | null, compaction?: string | null) => {
  const told = readTold(session);
  if (!told || compaction === null || told.compaction !== compaction) {
    return undefined;
  }
  return {
    ...told,
    lines: told.lines && new Map(told.lines),
    open: told.open && {
      questions: new Map(told.open.questions),
      reminders: new Map(told.open.reminders),
      skills: new Map(told.open.skills),
    },
  };
};

const logUnkept = (error: unknown) =>
  log("agent-service.turn", {
    ok: false,
    what: "main.told",
    ...errorOf(error),
  });

/** Never throws: it runs inside his ask. */
const forgetTold = () => {
  try {
    rmSync(AGENT_SERVICE_MAIN_TOLD, { force: true });
  } catch (error) {
    logUnkept(error);
  }
};

/** Never throws. An older record left behind would claim what the session was not told: none makes the next digest whole. */
const keepTold = (told: Told) => {
  try {
    writePrivate(AGENT_SERVICE_MAIN_TOLD, JSON.stringify(told));
  } catch (error) {
    forgetTold();
    logUnkept(error);
  }
};

/** Reads the running matters ahead of his ask, so it finds them ready. */
export const warmRunningMatters = (agentService: AgentService): void => {
  void readRows(agentService);
};

/**
 * The digest for the next message of main session `session` (null: a fresh one), whose newest compaction is `compaction`
 * (null: unknown). It counts as told only once the run it went with has begun (`follow`); another compaction since, inside
 * an ask or between two, or a run on a backup instance (`forget`) makes the next one whole. A read
 * that fails or comes late is left out, for the next message to carry: it never fails or holds his ask.
 */
export async function mainSessionDigest(
  agentService: Pick<AgentService, "db"> & Reads,
  session: string | null,
  compaction?: string | null
) {
  const { db } = agentService;
  const before = toldTo(session, compaction);
  let isForgotten = false;
  let isSteered = false;
  let inFlight = 0;
  const forget = () => {
    isForgotten = true;
    forgetTold();
  };
  // By what each read told, not by whether any did: one left out of a whole digest is still the session's first.
  const inTime = <T>(read: Promise<T>, isTold: boolean) =>
    Promise.race([
      read,
      Bun.sleep(isTold ? WAIT_MS.known : WAIT_MS.none).then(() => undefined),
    ]);
  const [rows, situation, latest] = await Promise.all([
    inTime(readRows(agentService), before?.lines !== undefined),
    inTime(readSituation(agentService), before?.situation !== undefined),
    inTime(
      readLatestMessages(agentService, before?.chats),
      before?.chats !== undefined
    ),
  ]);
  // A resumed session whose lists are not known may hold older ones: an empty list is said too.
  const open = openItemsDigestOf(
    db,
    before?.open ?? (session === null ? undefined : "restated")
  );
  let currentOpen: typeof open.holds | undefined = open.holds;
  const clearOpenOnDisk = (ref: string) => {
    if (isForgotten) {
      return;
    }
    const kept = readTold(ref);
    if (kept) {
      keepTold({ ...kept, open: undefined });
    }
  };
  const invalidateOpenItems = (ref: string) => {
    isSteered = true;
    currentOpen = undefined;
    clearOpenOnDisk(ref);
  };
  const missing = notConnectedDigestOf(notConnected(), before?.notConnected);
  const page = situation && situationDigestOf(situation, before?.situation);
  const agentByMatter = rows
    ? new Map(
        openAssignments(db).flatMap((s) =>
          s.matter_id !== null ? ([[s.matter_id, s.agent_id]] as const) : []
        )
      )
    : undefined;
  const digest =
    rows &&
    digestOf(
      rows.matters.map((m) => ({
        ...m,
        agent: m.agent ?? agentByMatter?.get(m.id),
      })),
      before?.lines
    );
  const latestText = latest
    ? latestMessagesTextOf(latest, before?.chats !== undefined) +
      latestCallsTextOf(latest.calls, before?.chats !== undefined)
    : "";
  return {
    /** Holds open-items restatement on disk while a steer is in flight; overlapping steers invalidate delta tracking. */
    beginSteer: (ref: string) => {
      inFlight += 1;
      if (inFlight > 1) {
        isSteered = true;
        currentOpen = undefined;
      }
      clearOpenOnDisk(ref);
    },
    /** Never rejects: the turn itself reports a run that never began or broke (`main-turn-end.ts`). */
    follow: async (run: Pick<Run, "begun" | "ended"> & { ref: string }) => {
      const [begun] = await Promise.allSettled([run.begun]);
      if (begun.status === "fulfilled" && !isForgotten) {
        const lines = digest?.holds ?? before?.lines;
        keepTold({
          chats: latest?.seen ?? before?.chats,
          compaction: compaction ?? undefined,
          lines: lines && [...lines],
          notConnected: missing.holds,
          open: isSteered || inFlight > 0 ? undefined : currentOpen,
          ref: run.ref,
          situation: page ? page.holds : before?.situation,
        });
      }
      const [ended] = await Promise.allSettled([run.ended]);
      if (ended.status === "fulfilled" && ended.value.usedBackup === true) {
        forget();
      }
    },
    forget,
    /** Running matter `id`'s name, from the rows this digest read: current, his hidden sources and deletions out; none for another ref. */
    matterNameOf: (id: string | undefined) =>
      rows?.matters.find((m) => m.id === id)?.name,
    /** The running turn's current open-items fingerprints, or undefined while a steer is in flight or after invalidation. */
    openItems: (): ToldOpenItems | undefined =>
      inFlight > 0 || isSteered || currentOpen === undefined
        ? undefined
        : {
            questions: new Map(currentOpen.questions),
            reminders: new Map(currentOpen.reminders),
            skills: new Map(currentOpen.skills),
          },
    /** Advances the open-items fingerprints after a clean mid-turn steer delivered their delta. */
    recordOpenItems: (ref: string, holds: typeof open.holds) => {
      inFlight = Math.max(0, inFlight - 1);
      if (!isForgotten && !isSteered && inFlight === 0) {
        currentOpen = holds;
        const kept = readTold(ref);
        if (kept) {
          keepTold({ ...kept, open: holds });
        }
        return;
      }
      invalidateOpenItems(ref);
    },
    /** A steer failed or landed unsure: what the session holds is no longer known, so the next steer or digest gives open items whole. */
    restateOpenItems: (ref: string) => {
      inFlight = Math.max(0, inFlight - 1);
      invalidateOpenItems(ref);
    },
    text: `${page?.text ?? ""}${digest?.text ?? ""}${latestText}${open.text}${missing.text}`,
  };
}
