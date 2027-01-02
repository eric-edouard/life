// Where each live conversation stands, and why it waits: the one rule (rebuild contract, "Decisions
// after the independent review"). The feed carries both from the row; the phone adds only "Not
// uploaded yet" from its own blocks.
// - state: with words, transcribing while more of its audio is out, else summarized once a summary is valid, else transcribed;
//   without words, transcribing once its audio is sent, uploaded while it waits to be, failed when
//   transcription gave up on it, else transcribed (nothing to transcribe).
// - waiting: its audio waiting while transcription is off or credits are out; the phone quiet while the Pendant records (`phoneQuiet`); its summary waiting for
//   AI to be switched on or for its engine (`macAway`: signed out or at its limit). Imported recordings wait for nothing.
// A pass recomputes the conversations the change log touched since the last one, the open ones
// (phoneQuiet follows the clock), and all of them when a switch, the credits, the Mac or the
// recording changed; the first pass after a start does all. Each pass reads one page of at most
// `CONVERSATION_FACTS_PAGE` and leaves the rest to the next turn of the event loop. Rows that
// change are written and logged.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { ConversationState, waitingReasons } from "@voice/db/schema";

import type { ConversationPosition } from "../store/index";
import {
  CONVERSATION_FACTS_PAGE,
  inTransaction,
  latestHeartbeats,
  latestSeqOf,
  liveConversationBatch,
  logChange,
  logged,
  openConversations,
  pendantRecords,
  readConversationFacts,
  switches,
  touchedSince,
  updateConversationState,
  VOICE_CHANGE_KINDS,
} from "../store/index";

type Reason = (typeof waitingReasons)[number];

// Heard-through this far behind, and before a conversation's end, while the Pendant records: the
// phone isn't sending its audio. A conversation with every word heard waits for nothing of it.
const STALLED_MS = 10 * 60_000;

export interface Facts {
  // Some of its audio: out (queued or sent, or a speech fragment whose block is still open), sent,
  // given up on.
  busy: boolean;
  due: boolean;
  failed: boolean;
  // Some of its audio is on a legacy credit hold (`waitsForCredits`).
  for_credits: boolean;
  id: string;
  imported: boolean;
  open: boolean;
  reason: Reason | null;
  sent: boolean;
  stalled: boolean;
  state: ConversationState;
  summarized: boolean;
  words: boolean;
}

export function stateOf(f: Facts): ConversationState {
  if (f.words) {
    if (f.busy) {
      return "transcribing";
    }
    return f.summarized ? "summarized" : "transcribed";
  }
  if (f.sent) {
    return "transcribing";
  }
  if (f.busy) {
    return "uploaded";
  }
  return f.failed ? "failed" : "transcribed";
}

// What a conversation's wait depends on beyond its own row.
export interface World {
  ai: boolean;
  creditsOut: boolean;
  macAble: boolean;
  recording: boolean;
  transcription: boolean;
}

// While some of its audio waits to be transcribed.
const audioWait = (f: Facts, w: World): Reason | null => {
  if (!w.transcription) {
    return "transcriptionOff";
  }
  return w.creditsOut || f.for_credits ? "creditsOut" : null;
};

// Why summaries wait now, whichever conversation (`GET /status` `pipeline.ai.blockedBy` says it too).
// Off (the default), none is coming, so none waits.
export const summaryWaits = ["macAway"] as const;
export const summaryWait = (
  w: Pick<World, "ai" | "macAble">
): (typeof summaryWaits)[number] | null =>
  w.ai && !w.macAble ? "macAway" : null;

export function waitingOf(f: Facts, w: World): Reason | null {
  if (f.imported) {
    return null;
  }
  if (f.busy) {
    return audioWait(f, w);
  }
  if (f.open && f.stalled && w.recording) {
    return "phoneQuiet";
  }
  // An open conversation always has a read to come; a closed one while it is due.
  return f.words && (f.open || f.due) ? summaryWait(w) : null;
}

export interface Inputs {
  creditsOut: () => boolean;
  macAble: () => boolean;
}

// Every live conversation again, newest first, one page per pass: where the last page ended,
// and the change log as it stood when the sweep began.
interface Sweep {
  after?: ConversationPosition;
  through: number;
}

// What a pass left for the next turn of the event loop.
interface Pending {
  isContinuing: boolean;
  // The open conversations and those the change log touched, waiting for their page.
  queued: string[];
  sweep?: Sweep;
}

export function conversationStates(db: Db, inputs: Inputs) {
  // The change log read through; null until the first sweep ends.
  let cursor: number | null = null;
  // A switch, the credits, the Mac or the recording changed: every conversation again.
  let lastInputs = "";
  const pending: Pending = { isContinuing: false, queued: [] };

  const sweepPage = (s: Sweep): string[] => {
    const page = liveConversationBatch(db, s.after, CONVERSATION_FACTS_PAGE);
    const last = page.at(-1);
    if (last && page.length === CONVERSATION_FACTS_PAGE) {
      s.after = { at: last.at, row: last.row };
    } else {
      cursor = s.through;
      pending.sweep = undefined;
    }
    return page.map((r) => r.id);
  };

  const queuedPage = (): string[] => {
    if (pending.queued.length === 0) {
      const touched = touchedSince(db, cursor);
      pending.queued = [
        ...new Set([
          ...openConversations(db).map((r) => r.id),
          ...(touched.ids ?? []),
        ]),
      ];
      cursor = touched.through;
    }
    return pending.queued.splice(0, CONVERSATION_FACTS_PAGE);
  };

  // More is left: the next page runs once the event loop has served what waits.
  const continueSoon = (): void => {
    if (pending.isContinuing) {
      return;
    }
    pending.isContinuing = true;
    setImmediate(() => {
      pending.isContinuing = false;
      logged(db, "conversation states", () => pass(clock()));
    });
  };

  const nextPage = (key: string): string[] => {
    const { sweep } = pending;
    if (sweep ? key !== lastInputs : cursor === null || key !== lastInputs) {
      pending.sweep = { through: latestSeqOf(db, VOICE_CHANGE_KINDS) };
      pending.queued = [];
      lastInputs = key;
    }
    const ids = pending.sweep ? sweepPage(pending.sweep) : queuedPage();
    if (pending.sweep || pending.queued.length > 0) {
      continueSoon();
    }
    return ids;
  };

  function pass(now: Date) {
    const on = switches();
    const recording = pendantRecords(latestHeartbeats(db, now));
    const creditsOut = inputs.creditsOut();
    const macAble = inputs.macAble();
    const ids = nextPage(JSON.stringify([on, recording, creditsOut, macAble]));
    if (ids.length === 0) {
      return;
    }
    interface RawFactsRow {
      busy: number;
      due: number | null;
      failed: number;
      for_credits: number;
      id: string;
      imported: number;
      open: number;
      reason: Reason | null;
      sent: number;
      stalled: number;
      state: ConversationState;
      summarized: number;
      words: number;
    }
    const rows = readConversationFacts<RawFactsRow>(
      db,
      now.getTime() - STALLED_MS,
      ids
    );
    const world: World = {
      ai: on.ai,
      creditsOut,
      macAble,
      recording,
      transcription: on.transcription,
    };
    // SQLite answers its flags as 0, 1, or null (three-valued logic on `due`).
    const facts: Facts[] = rows.map((r) => ({
      busy: r.busy === 1,
      due: r.due === 1,
      failed: r.failed === 1,
      for_credits: r.for_credits === 1,
      id: r.id,
      imported: r.imported === 1,
      open: r.open === 1,
      reason: r.reason,
      sent: r.sent === 1,
      stalled: r.stalled === 1,
      state: r.state,
      summarized: r.summarized === 1,
      words: r.words === 1,
    }));
    const changed = facts.flatMap((f) => {
      const [state, reason] = [stateOf(f), waitingOf(f, world)];
      return state === f.state && reason === f.reason
        ? []
        : [{ id: f.id, reason, sinceKept: reason === f.reason, state }];
    });
    if (changed.length > 0) {
      inTransaction(db, (tx) => {
        for (const c of changed) {
          updateConversationState(tx, c.id, {
            state: c.state,
            waitingReason: c.reason,
            ...(c.sinceKept ? {} : { waitingSince: c.reason ? now : null }),
          });
        }
        logChange(
          tx,
          "conversation",
          changed.map((c) => c.id)
        );
      });
    }
  }

  // A pass is synchronous and reads one bounded page; the rest follows on later turns.
  return { refresh: (now = clock()) => pass(now) };
}

export type ConversationStates = ReturnType<typeof conversationStates>;
