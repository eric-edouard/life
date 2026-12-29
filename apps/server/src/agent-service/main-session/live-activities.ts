import { z } from "zod";

import { firstThreadEntryOfTurn } from "../../agent-service-reads/agent-reads";
import {
  isHandedWorkRunning,
  threadEntriesShownOf,
  threadEntryProgressOf,
} from "../../agent-service-reads/thread-reads";
import { clock, HOUR, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { WAKE_TOLERANCE_MS } from "../../core/quiet";
import { askIdOf } from "../../host/acts/asks";
import { agentWorkOf, clippedLineOf } from "../../host/agents/agent-work";
import {
  ASK_UUID,
  isGoneOf,
  spokenAsksOf,
  threadErrorOf,
} from "../../host/life-thread/life-thread";
import { faceIdOutcomeOf } from "../../host/owner-requests/face-id-check";
import { deletionsNow } from "../../memory/corrections/corrections";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../memory/reads/hidden-visibility";
import type { LiveActivityUpdate } from "../../phone-push/voice-server-push";
import {
  LIVE_ACTIVITY_LIMITS,
  notifyLiveActivity,
} from "../../phone-push/voice-server-push";
import { presentThreadFailure } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor } from "../store/agent-service-writes";
import {
  liveActivityRowsOf,
  liveActivityThreadEntryOf,
} from "../store/thread-writes";
import type { Ask } from "./main-session-prompt";
import { turnsIn } from "./main-session-turn-state";
import { usageContextOf } from "./main-turn-end";

// The Live Activity on his phone: what Life is doing about the newest thing he asked, by voice or typed in the app. Life
// alone composes it, from its own store, and says when it is over; the voice server delivers it. Each ask with an
// activity has a stored row (a cursor, `live_activity:<ref>`) until its end was taken, so a restart, a failed post, an
// agent's step, a Face ID card and an ended hand-over all reach it the same way: one tick phase that posts what changed.
// Its words leave the Mac (the owner's rulings of 21 and 22 Dec 2026; SECURITY.md, "What leaves the Mac").

type Store = AgentService["db"];

const ROW = "live_activity:";
/** Longest an activity lives: iOS ends one after 8 hours. */
const LIVES_FOR_MS = 8 * HOUR;
/** How long the answer leads before the agents still at work do. */
const ANSWER_LEADS_MS = 5 * MIN;
/** How long work just handed over counts as running before its turn opens. */
const HAND_OVER_MS = 2 * MIN;
/** A failed post waits this long, unless there is something new to say. */
const RETRY_MS = 30 * SECOND;
/** A step this soon after the last push may wait: Apple's budget is for news. */
const STEPS_APART_MS = 10 * SECOND;
/** What a pendant press shows in place of words: it may do anything, and what was heard may be someone else's. */
const PRESS_RECEIVED = "Pendant button pressed";
/** The agents drawn: the pill stacks three rings. */
const AGENTS_SHOWN = 3;

const Row = z.object({
  ask: z.union([
    z.object({ wakeStart: z.string() }).strict(),
    z.object({ askedAt: z.string(), id: z.string() }).strict(),
  ]),
  entry: z.number(),
});
type Row = z.infer<typeof Row>;

const rowsOf = (db: Store) =>
  liveActivityRowsOf(db, ROW).flatMap(({ name, value }) => {
    const row = Row.safeParse(JSON.parse(value));
    return row.success ? [{ name, value, ...row.data }] : [];
  });

/** How his phone names the ask's activity: by the wake it belongs to, else, typed in the app, by its own key. */
function activityAskOf(ask: Ask): Row["ask"] | undefined {
  const { key, press } = ask;
  if (press && key === askIdOf(`press:${press.id}`)) {
    return ASK_UUID.test(press.id)
      ? { askedAt: press.at, id: press.id }
      : undefined;
  }
  const wakeStart =
    ask.wakeStart ??
    (key === undefined
      ? undefined
      : spokenAsksOf([{ askKey: key }]).get(key)?.rootWakeStart);
  if (wakeStart !== undefined) {
    return { wakeStart };
  }
  return ask.inApp === true && key !== undefined && ASK_UUID.test(key)
    ? { askedAt: clock().toISOString(), id: key.toLowerCase() }
    : undefined;
}

/**
 * Entry `entry` of `ask` moves an activity from now on, if his phone shows one for it: a wake's follow-up takes over
 * its wake's, never an older entry. Nothing for an ask from another app or Siri.
 */
export function trackLiveActivity(db: Store, ask: Ask, entry: number) {
  const named = activityAskOf(ask);
  if (!named) {
    return;
  }
  const same =
    "wakeStart" in named
      ? rowsOf(db).find(
          (r) =>
            "wakeStart" in r.ask &&
            Math.abs(
              Date.parse(r.ask.wakeStart) - Date.parse(named.wakeStart)
            ) <= WAKE_TOLERANCE_MS
        )
      : undefined;
  if (same && same.entry > entry) {
    return;
  }
  saveCursor(
    db,
    same?.name ?? `${ROW}${"id" in named ? named.id : named.wakeStart}`,
    JSON.stringify({ ask: same?.ask ?? named, entry })
  );
}

/** The first line of an answer as he reads it: its words without Markdown's marks or a link's address, never code or a table. */
const firstLineOf = (answer: string): string | undefined => {
  // A line of its own on both sides: a list's item holds its nested list.
  const line = (words: string): string => `\n${words}\n`;
  return Bun.markdown
    .render(answer, {
      code: () => "\n",
      heading: line,
      listItem: line,
      paragraph: line,
      table: () => "\n",
    })
    .split("\n")
    .find((words) => words.trim() !== "");
};

type EntryRow = NonNullable<ReturnType<typeof liveActivityThreadEntryOf>>;

/** Where entry `e` stands, as the thread shows it: its answer's first line, its end, or its latest step. */
function phaseOf(
  db: Store,
  e: EntryRow,
  now: Date
): LiveActivityUpdate["phase"] {
  const answer = e.answer?.trim();
  // One that ended with no words of its own shows the answer his other message of the turn got.
  const holder =
    answer === "" ? threadEntriesShownOf(db, [e.id])[0]?.reply?.id : undefined;
  const shared =
    holder === undefined || holder === e.id
      ? undefined
      : liveActivityThreadEntryOf(db, holder);
  if (answer !== undefined && !(answer === "" && shared)) {
    const firstLine = LIVE_ACTIVITY_LIMITS.wordsOf(firstLineOf(answer));
    return {
      answered: {
        entry: e.id,
        ...(firstLine === undefined ? {} : { firstLine }),
      },
    };
  }
  const failure = presentThreadFailure(
    threadErrorOf(db, e, now),
    usageContextOf()
  );
  const line = LIVE_ACTIVITY_LIMITS.wordsOf(failure?.text);
  if (line !== undefined) {
    return {
      entryEnded: {
        canContinue: failure?.canContinue ?? false,
        entry: e.id,
        line,
      },
    };
  }
  if (shared) {
    const phase = phaseOf(db, shared, now);
    if ("answered" in phase) {
      return { answered: { ...phase.answered, entry: e.id } };
    }
    if ("entryEnded" in phase) {
      return { entryEnded: { ...phase.entryEnded, entry: e.id } };
    }
    return { answering: { ...phase.answering, entry: e.id } };
  }
  const progress = threadEntryProgressOf(db, e.id);
  const step = progress
    ? LIVE_ACTIVITY_LIMITS.wordsOf(`${progress.verb} ${progress.what}`)
    : undefined;
  return {
    answering: { entry: e.id, ...(step === undefined ? {} : { step }) },
  };
}

/** Whether the turn that answers entry `e` waits on his Face ID now: a card it asked is still open. */
function needsFaceId(db: Store, e: EntryRow, now: Date) {
  const turn = e.turn_id === null ? undefined : turnsIn(db).get(e.turn_id);
  return (turn?.acts ?? []).some((act) => {
    if (act.kind !== "requestForOwner") {
      return false;
    }
    const card = readSubmittedRequestById(act.requestForOwner);
    return (
      card?.options.some((o) => o.verifiesOwner === true) === true &&
      faceIdOutcomeOf(card, now) === undefined
    );
  });
}

/** The agents at work, as the agents pill shows them. */
function agentsAround(
  db: Store,
  now: Date,
  isMatterHidden?: (matterId: string) => boolean
): Pick<LiveActivityUpdate["around"], "agentCount" | "agents"> {
  const { running } = agentWorkOf(
    db,
    now.getTime(),
    undefined,
    false,
    isMatterHidden
  );
  const agents = running.slice(0, AGENTS_SHOWN).map((w) => {
    const doing = clippedLineOf(w.doing ?? "", LIVE_ACTIVITY_LIMITS.agentWords);
    const title = clippedLineOf(w.title, LIVE_ACTIVITY_LIMITS.agentWords);
    return {
      isSilent: w.isSilent,
      ...(doing ? { doing } : {}),
      ...(w.runsOn.driver === null ? {} : { provider: w.runsOn.driver }),
      ...w.steps,
      ...(title ? { title } : {}),
    };
  });
  return { agentCount: running.length, agents };
}

/** What the activity of `ask`, whose newest entry is `entry`, says at `now`. Read from the store alone. */
export function liveActivityOf(
  db: Store,
  { ask, entry }: Row,
  now: Date,
  isMatterHidden?: (matterId: string) => boolean
): Omit<LiveActivityUpdate, "isNews"> {
  const e = liveActivityThreadEntryOf(db, entry);
  if (!e || isGoneOf(deletionsNow().refs, e)) {
    return {
      around: { agentCount: 0, agents: [], agentsLead: false },
      ask,
      isDeleted: true,
      isEnd: true,
      phase: { answered: { entry } },
    };
  }
  const phase = phaseOf(db, e, now);
  const isSettled = !("answering" in phase);
  const root =
    e.turn_id === null ? undefined : firstThreadEntryOfTurn(db, e.turn_id)?.id;
  const since = new Date(now.getTime() - HAND_OVER_MS).toISOString();
  const isHeld = [...new Set([e.id, root ?? e.id])].some((id) =>
    isHandedWorkRunning(db, id, since)
  );
  const age = (from: string) => now.getTime() - Date.parse(from);
  const isEnd = (isSettled && !isHeld) || age(e.asked_at) >= LIVES_FOR_MS;
  const isPress = "id" in ask && e.ask_key === askIdOf(`press:${ask.id}`);
  const asked = isPress
    ? PRESS_RECEIVED
    : LIVE_ACTIVITY_LIMITS.wordsOf(e.words);
  return {
    around: {
      // Nothing corrects an ended activity while it stays: it names no agent at work.
      ...(isEnd || isPress
        ? { agentCount: 0, agents: [] }
        : agentsAround(db, now, isMatterHidden)),
      agentsLead:
        !isPress &&
        isSettled &&
        !isEnd &&
        e.answered_at !== null &&
        age(e.answered_at) >= ANSWER_LEADS_MS,
      ...(!isSettled && needsFaceId(db, e, now)
        ? { needs: "faceID" as const }
        : {}),
    },
    ask,
    ...(asked === undefined ? {} : { asked }),
    isEnd,
    phase: isPress && "answering" in phase ? { answering: { entry } } : phase,
  };
}

interface Posted {
  /** The last snapshot taken, as JSON. */
  json?: string;
  /** What of it is news: all but the steps and the agents. */
  news?: string;
  postedAt: number;
  /** A failed post's: not before, unless something changed since. */
  retry?: { at: number; json: string };
  /** Its phase, its step included. */
  step?: string;
}
const postedOf = new WeakMap<Store, Map<string, Posted>>();
/** Rows with a post under way: one at a time each, so states reach his phone in order. */
const posting = new WeakMap<Store, Set<string>>();

const newsOf = (s: Omit<LiveActivityUpdate, "isNews">) =>
  JSON.stringify([
    Object.keys(s.phase),
    s.asked,
    s.isEnd,
    s.around.needs,
    s.around.agentsLead,
  ]);

/** Posts what changed on one row, again until nothing did while it was on its way. */
async function postRow(db: Store, name: string) {
  const posted = postedOf.get(db) ?? new Map<string, Posted>();
  postedOf.set(db, posted);
  for (;;) {
    const row = rowsOf(db).find((r) => r.name === name);
    if (!row) {
      posted.delete(name);
      return;
    }
    const now = clock();
    const at = now.getTime();
    const visibility = await readHiddenSubjectsNow(now);
    const snapshot = liveActivityOf(
      db,
      row,
      now,
      hasAnyHidden(visibility.hidden) ? visibility.isMatterIdHidden : undefined
    );
    const json = JSON.stringify(snapshot);
    const last = posted.get(name);
    const isSame =
      last?.json === json &&
      at - last.postedAt < LIVE_ACTIVITY_LIMITS.heartbeatMs;
    const isWaiting =
      last?.retry !== undefined &&
      last.retry.json === json &&
      at < last.retry.at;
    if (isSame || isWaiting) {
      return;
    }
    const news = newsOf(snapshot);
    const step = JSON.stringify(snapshot.phase);
    const taken = await notifyLiveActivity({
      ...snapshot,
      isNews:
        last?.news !== news ||
        (last.step !== step && at - last.postedAt >= STEPS_APART_MS),
    });
    if (!taken) {
      posted.set(name, {
        postedAt: 0,
        ...last,
        retry: { at: at + RETRY_MS, json },
      });
      return;
    }
    log("thread.accepted", { entryId: row.entry, stage: "liveActivity" });
    posted.set(name, { json, news, postedAt: at, step });
    // Over, unless a follow-up took the row meanwhile.
    if (
      snapshot.isEnd &&
      rowsOf(db).find((r) => r.name === name)?.value === row.value
    ) {
      saveCursor(db, name, null);
      posted.delete(name);
      return;
    }
  }
}

/** Posts each live activity whose ask, agents or needs changed, or that is due a sign of life. Never throws. */
export async function postLiveActivities(db: Store) {
  const busy = posting.get(db) ?? new Set<string>();
  posting.set(db, busy);
  await Promise.all(
    rowsOf(db)
      .filter((r) => !busy.has(r.name))
      .map(async ({ name }) => {
        busy.add(name);
        try {
          await postRow(db, name);
        } catch (error) {
          log("agent-service.asks", {
            ...errorOf(error),
            ok: false,
            what: "liveActivity",
          });
        } finally {
          busy.delete(name);
        }
      })
  );
}
