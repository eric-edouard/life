import { turnOf } from "../../agent-service-reads/agent-service-read";
import { isEntryOpen } from "../../agent-service-reads/thread-history-reads";
import { clock } from "../../core/clock";
import { keepSound } from "../../core/notification-sounds";
import { notDone } from "../../core/refused";
import type { MainSessionAnswer } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import { keepEntrySound, oweThreadPush } from "../store/thread-push-queue";
import { owePushIfAway, sayOnAsk } from "./main-session";
import { checkedTextOf } from "./main-session-lines";
import { turnsIn } from "./main-session-turn-state";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { answerEntry, followEntry } from "./thread-entries";
import { startThreadPushRetries } from "./thread-pushes";

// An answer to one of his asks steered into a running turn, given before that turn ends (`answer_follow_up`): written on
// that ask's own entry once, so it is there on a replay, while the turn's shared work and its one final reply go on.

const chosenSound = async (sound: string | undefined) =>
  sound === undefined
    ? undefined
    : await keepSound(sound, { canReadFiles: true });

/**
 * What the notification of turn `turn`'s final reply plays (`set_reply_sound`), kept with that reply. The last one set
 * counts; a turn that fails plays his choice for failures.
 */
export async function setReplySound(
  { db }: AgentService,
  turn: number | undefined,
  sound: string
): Promise<{ sound: string }> {
  const chosen = await keepSound(sound, { canReadFiles: true });
  const state = turn === undefined ? undefined : turnsIn(db).get(turn);
  if (state === undefined || state.isStopped === true) {
    throw notDone("no reply of yours is being written.");
  }
  state.replySound = chosen;
  return { sound: chosen };
}

/**
 * The main session's answer `text` to his ask of entry `entry`, steered into its running turn `turn`: its blocks
 * checked, stored on that entry and given to whoever hears that ask. Refused for an entry this turn holds no follow-up
 * of, one answered, stopped or deleted, and once his Stop reached the turn.
 */
export async function answerFollowUp(
  agentService: AgentService,
  turn: number | undefined,
  entry: number,
  text: string,
  sound?: string
): Promise<{ answered: number; next: string }> {
  const { db } = agentService;
  const state = turn === undefined ? undefined : turnsIn(db).get(turn);
  const followUp = state?.followUps.get(entry);
  if (turn === undefined || state === undefined || followUp === undefined) {
    throw notDone(
      `entry ${entry} is no follow-up of this turn. Your final reply answers the ask that opened it.`
    );
  }
  const checked = await checkedTextOf(db, text, {
    catalog: followUp.catalog,
    isMainSession: true,
  });
  if (!checked.text) {
    throw notDone("nothing of that answer could be shown. Say it in words.");
  }
  const chosen = await chosenSound(sound);
  // Checked again in the write: his Stop, his deletion or the turn's end may have come while the blocks were read.
  const isWritten = runAgentServiceTransaction(db, () => {
    blankDeletedThreadEntries(db);
    if (
      state.isStopped === true ||
      turnOf(db, turn)?.ended_at !== null ||
      !isEntryOpen(db, entry)
    ) {
      return false;
    }
    answerEntry(db, entry, checked);
    keepEntrySound(db, entry, chosen);
    owePushIfAway(db, entry, "thread.answered");
    return true;
  });
  if (!isWritten) {
    throw notDone(`entry ${entry} no longer waits for an answer.`);
  }
  const answer: MainSessionAnswer = {
    acts: [],
    entry,
    kind: "reply",
    ...checked,
  };
  followUp.answered.resolve(answer);
  return {
    answered: entry,
    next: "It reached that question. Go on with the earlier work. Your final reply need not repeat it.",
  };
}

/**
 * Delivers an intermediate part of the opening ask (`deliver_part`) before the turn ends: persisted as a `follows`
 * entry under the opening ask while the ask stays open, and queued for push when the phone is away or the ask was spoken.
 */
export async function deliverPart(
  agentService: AgentService,
  turn: number | undefined,
  text: string,
  sound?: string
): Promise<{ delivered: number; next: string }> {
  const { db } = agentService;
  const state = turn === undefined ? undefined : turnsIn(db).get(turn);
  if (turn === undefined || state === undefined) {
    throw notDone("no active ask to deliver a part of.");
  }
  const checked = await checkedTextOf(db, text, {
    catalog: state.catalog,
    isMainSession: true,
  });
  if (!checked.text) {
    throw notDone("nothing of that part could be shown. Say it in words.");
  }
  const chosen = await chosenSound(sound);
  const delivered = runAgentServiceTransaction(db, () => {
    blankDeletedThreadEntries(db);
    if (
      state.isStopped === true ||
      turnOf(db, turn)?.ended_at !== null ||
      !isEntryOpen(db, state.entry)
    ) {
      return null;
    }
    const id = followEntry(db, state.entry, checked, null, "delivered_part");
    if (id === null) {
      return null;
    }
    keepEntrySound(db, id, chosen);
    let owedPush = false;
    if (state.words[0]?.isSpoken === true && state.words[0].isLive !== true) {
      oweThreadPush(db, "thread.answered", id, clock());
      owedPush = true;
    } else {
      owedPush = owePushIfAway(db, state.entry, "thread.answered", id);
    }
    return { id, owedPush };
  });
  if (delivered === null) {
    throw notDone("this ask no longer waits for an answer.");
  }
  sayOnAsk(db, state.entry, { kind: "words", text: checked.text });
  if (delivered.owedPush) {
    startThreadPushRetries(db, delivered.id);
  }
  return {
    delivered: delivered.id,
    next: "It reached the thread under the ask. Keep working on the rest; your final reply need not repeat it.",
  };
}
