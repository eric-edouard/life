import { clock, DAY, MIN, realTime } from "../../core/clock";
import { log } from "../../core/log";
import { isAskSqlOf } from "../../desk-store/ask-files";
import { shownEntryOf } from "../../host/life-thread";
import { lifeRefsOf } from "../../memory/refs";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../records/main-session-wire";
import type { Desk } from "../store/desk-writes";
import { checkedTextOf, hearAnswer } from "./main-session-lines";
import type { Ask } from "./main-session-prompt";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { answerEntry, endEntryWith, followEntry } from "./thread-entries";

// Ask Life answered from outside (his T3 trial, his yes of 4 Dec 2026): while `desk.asksAnsweredBy` names a paired
// agent, his ask runs no turn of the main session. The agent finds the ask by
// polling `ask.received` (`host/event-poll.ts`), says it picked it up, may send its answer so far as it grows (`partial`),
// then answers it, all through the connector's `answer_ask` (`receiveOutsideAnswer`), once per ask. Each text is the
// whole answer so far: Life hears only what it adds (`hearSoFar`), like a native turn's words (`hearAnswer`: blocks
// checked as they close, a reaction read), and stores the final one the same way. Nothing picks it up within 20 s, or no answer within 5
// minutes of the pick-up (`LIMITS`): the ask ends with `NO_ANSWER`, so his phone never hangs. What waits lives in this process
// only: after a restart the desk resumes each ask still waiting (`main-session-resume.ts`), given again to the answerer,
// with the whole answer time to be picked up.
// Privacy: his words of each ask, the talk and the cards just before (drafts included) go to the paired agent the setting names (his T3 on this
// Mac, and from it to the model provider his T3 runs on); unset `desk.asksAnsweredBy` to turn it off.

/**
 * `pickUpMs`: how long the answerer has to pick an ask up (past it, it is taken as not running); `answerMs`: to answer
 * once it did; `heartbeatMs`: how often his phone hears Life still thinking meanwhile (the connector's stream closes
 * when idle 255 s).
 */
const LIMITS = { answerMs: 5 * MIN, heartbeatMs: MIN, pickUpMs: 20_000 };
export const NO_ANSWER = "No answer came: say it again.";

/** At most one step a second counts from the answerer; the rest are dropped (his yes of 4 Dec 2026). */
const STEP_EVERY_MS = 1000;

interface Waiting {
  answer: (text: string) => void;
  hearSoFar: (text: string) => void;
  hearStep: (tool: string) => void;
  isPickedUp: boolean;
  pickUp: () => void;
}
const waitingOf = new WeakMap<Desk["db"], Map<number, Waiting>>();
const waitingIn = (db: Desk["db"]) => {
  const byEntry = waitingOf.get(db) ?? new Map<number, Waiting>();
  waitingOf.set(db, byEntry);
  return byEntry;
};

/**
 * His ask on entry `entry`, answered from outside: its lines `say`d as they come
 * (`thinking` on the pick-up, then the answer's words and checked blocks; a leading reaction through `react`); its
 * answer, or why not.
 */
export async function answerOutside(
  desk: Desk,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  signal: AbortSignal,
  react: (emoji: string) => void,
  limits = LIMITS
): Promise<MainSessionAnswer> {
  const { db } = desk;
  const heard = hearAnswer(desk, entry, ask.catalog, say, react);
  let heardText = "";
  /**
   * Hears `soFar`, the whole answer so far, as what it adds to what was heard. One that doesn't extend it starts the
   * words again, as a native tool call does; a partial that is an older, shorter copy is dropped.
   */
  const hearSoFar = (soFar: string, isFinal: boolean) => {
    if (soFar === heardText || (!isFinal && heardText.startsWith(soFar))) {
      return;
    }
    if (soFar.startsWith(heardText)) {
      heard.hear({ kind: "words", text: soFar.slice(heardText.length) });
    } else {
      heard.hear({ id: "", kind: "working", state: "in_progress", title: "" });
      heard.hear({ kind: "words", text: soFar });
    }
    heardText = soFar;
  };
  let lastStepAt = Number.NEGATIVE_INFINITY;
  /**
   * Hears `tool`, the tool the answerer calls now, as a native tool call: Life's own step line for it (`stepOf`), and the
   * words so far were not the answer, so its next text starts them again.
   */
  const hearStep = (tool: string) => {
    const at = realTime();
    if (at - lastStepAt < STEP_EVERY_MS) {
      return;
    }
    lastStepAt = at;
    heard.hear({ id: "", kind: "working", state: "in_progress", title: tool });
    heardText = "";
  };
  const waiting = waitingIn(db);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  /** A later wait on this entry (his retry) took it over: this one leaves the entry to it. */
  let isSuperseded = false;
  const ended = await new Promise<string | { text: string }>((resolve) => {
    // Settled once, synchronously: a second word on this entry finds nothing waiting. A later wait on the same entry
    // (his retry of it) is its own: this one never removes it.
    const finish = (result: string | { text: string }) => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      isSuperseded = waiting.get(entry) !== w;
      if (!isSuperseded) {
        waiting.delete(entry);
      }
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish("cancelled");
    // A late ask (resumed after a restart, or his retry of one): its answerer comes back to it on its next poll, so it
    // has the whole answer time from now, never the 20 s of a fresh one.
    const askedAt = shownEntryOf(db, entry)?.asked_at;
    const isLate =
      askedAt !== undefined &&
      clock().getTime() - Date.parse(askedAt) > limits.pickUpMs;
    timer = setTimeout(
      () => finish(NO_ANSWER),
      isLate ? limits.answerMs : limits.pickUpMs
    );
    signal.addEventListener("abort", onAbort, { once: true });
    const w: Waiting = {
      answer: (answer) => finish({ text: answer }),
      hearSoFar: (soFar) => hearSoFar(soFar, false),
      hearStep,
      isPickedUp: false,
      pickUp: () => {
        w.isPickedUp = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish(NO_ANSWER), limits.answerMs);
        say({ kind: "thinking" });
        heartbeat = setInterval(
          () => say({ kind: "thinking" }),
          limits.heartbeatMs
        );
      },
    };
    waiting.set(entry, w);
    if (signal.aborted) {
      onAbort();
    }
  });
  if (typeof ended === "string") {
    if (!isSuperseded) {
      endEntryWith(db, entry, ended, true);
    }
    return { entry, kind: "error", what: ended };
  }
  hearSoFar(ended.text, true);
  const text = await heard.text();
  if (!(text || heard.reaction)) {
    endEntryWith(db, entry, NO_ANSWER, true);
    return { entry, kind: "error", what: NO_ANSWER };
  }
  const refs = [...new Set([...lifeRefsOf(text), ...heard.refs])];
  db.transaction(() => {
    // An entry his deletion named while it waited is blanked first, and takes no answer.
    blankDeletedThreadEntries(db);
    answerEntry(db, entry, { refs, text });
  })();
  return {
    acts: [],
    entry,
    kind: "reply",
    ...(heard.reaction ? { reaction: heard.reaction } : {}),
    refs,
    text,
  };
}

/**
 * The answerer's word on entry `entry` (`answer_ask`): with no `text`, it picked the ask up; with `text` and
 * `isPartial`, its answer so far (a pick-up too); with `text` alone, its answer, taken once. Why not, when no ask waits
 * on that entry (unknown, answered, ended or Life restarted).
 */
export function receiveOutsideAnswer(
  desk: Desk,
  entry: number,
  text: string | undefined,
  isPartial = false
) {
  const w = waitingIn(desk.db).get(entry);
  if (!w) {
    return `Not done: no ask waits on entry ${entry} (answered, ended, or Life restarted).`;
  }
  if (isPartial && text === undefined) {
    return "Not done: `partial` goes with `text`.";
  }
  if (text !== undefined && !isPartial) {
    w.answer(text);
    return;
  }
  if (!w.isPickedUp) {
    w.pickUp();
  }
  if (text !== undefined) {
    w.hearSoFar(text);
  }
}

/**
 * `answer_ask` with `step` (his yes of 4 Dec 2026): `tool`, the bare name of the tool the answerer calls while his ask
 * `entry` waits for its answer, shown as Life's step line for it, never its words; nothing stored. Picks the ask up
 * when not yet. Why not, when no ask waits.
 */
export function receiveOutsideStep(desk: Desk, entry: number, tool: string) {
  const w = waitingIn(desk.db).get(entry);
  if (!w) {
    return `Not done: no ask waits on entry ${entry} (answered, ended, or Life restarted).`;
  }
  if (!w.isPickedUp) {
    w.pickUp();
  }
  w.hearStep(tool);
}

/** How long after his ask, and how many times, the answerer may follow it up (his yes of 4 Dec 2026). */
export const FOLLOW_UPS = { per: 5, within: DAY };

/**
 * `answer_ask` with `follows` (his yes of 4 Dec 2026): `text`, work the answerer started from his ask `entry` brought
 * back (a question for him included), as an entry with no words that follows the ask, like an agent's late reply
 * (`agent-questions.ts`): its blocks checked (`checkedTextOf`), shown under the ask. Only on his ask it answered, not
 * deleted, within `FOLLOW_UPS.within` of it, `FOLLOW_UPS.per` at most. Why not, when it can't be.
 */
export async function followOutsideAnswer(
  { db }: Desk,
  entry: number,
  text: string
) {
  const checked = await checkedTextOf(db, text);
  if (!checked.text) {
    return "Not done: nothing to show him once its blocks were checked.";
  }
  const at = clock();
  // The checks and the entry in one write: two follow-ups at once never pass the limit.
  return db.transaction(() => {
    blankDeletedThreadEntries(db);
    const ask = db
      .query<{ asked_at: string; follow_ups: number }, [number]>(
        // His ask the answerer answered: his words or files, its answer, no desk turn, not ended or deleted, not his words told to a matter's agent (`tellMatter`).
        `select asked_at, (select count(*) from thread_entry f where f.follows = e.id) follow_ups from thread_entry e where id = ? and ${isAskSqlOf("e")} and answer != '' and turn_id is null and error is null and deleted_at is null and not exists (select 1 from handed_work h where h.entry_id = e.id)`
      )
      .get(entry);
    if (!ask) {
      return `Not done: entry ${entry} is no ask of his you answered (unanswered, deleted, or not his).`;
    }
    if (at.getTime() - Date.parse(ask.asked_at) > FOLLOW_UPS.within) {
      return `Not done: his ask ${entry} is over a day old: answer him in a new ask's answer.`;
    }
    if (ask.follow_ups >= FOLLOW_UPS.per) {
      return `Not done: his ask ${entry} already has ${FOLLOW_UPS.per} follow-ups.`;
    }
    followEntry(db, entry, checked);
    log("desk.turn", { entry, what: "ask.follow_up" });
  })();
}
