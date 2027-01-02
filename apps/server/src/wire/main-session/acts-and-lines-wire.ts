import type { BlockKind } from "../answer-blocks";
import { type FailureAction, isInterrupted } from "./failure-presentation";

/**
 * What the main session did on a turn, as recorded by the agent tool server from what each act wrote (never declared
 * by the session): `done` (a confirmed change: `what`, the writer's own plain line of it, and `ref`, what it changed when
 * one opens; on matter `matter` when it named one; `savedWords`, his words it kept, to memory or as an instruction), `agent` (his word about an agent,
 * or his words to it: its name and his words), `card` (a card asked as his: its id), `fix` (a Life change handed to
 * T3), `setting` (one of his phone's own settings changed: his phone reads `read_settings` again).
 */
export type MainSessionAct =
  | {
      kind: "done";
      matter?: string;
      ref?: string;
      /** The reminder it set, changed or stopped: his phone draws it, live, in place of the line. */
      reminder?: string;
      savedWords?: string;
      what?: string;
    }
  | { kind: "setting" }
  | { kind: "liveVoice" }
  | { agent: string; kind: "agent"; told: string }
  | { kind: "requestForOwner"; requestForOwner: string }
  | { kind: "fix" };
/** The error answer of entry `entry` that ended with line `what`. */
export const errorAnswerOf = (
  entry: number,
  what: string,
  errorCode?: "interrupted" | "blocked" | "wake_dismissed" | null,
  action?: FailureAction
): Extract<MainSessionAnswer, { kind: "error" }> => {
  const code =
    errorCode === undefined
      ? isInterrupted(what)
        ? ("interrupted" as const)
        : undefined
      : (errorCode ?? undefined);
  return {
    entry,
    kind: "error",
    what,
    ...(action !== undefined ? { action } : {}),
    ...(code ? { code } : {}),
  };
};

/** Each kind of act, once: a kind added to `MainSessionAct` without its entry here does not compile. */
const ACTS: Record<MainSessionAct["kind"], true> = {
  agent: true,
  done: true,
  fix: true,
  liveVoice: true,
  requestForOwner: true,
  setting: true,
};
/**
 * An answer's receipt (`MemoryReceipt` on the phone): a row per change it confirmed, in order, each its writer's line
 * (`what`), the words it kept and what it opens (`ref`); none when it confirmed nothing, so a reply claiming work shows
 * no receipt.
 */
export function receiptOf(acts: readonly MainSessionAct[]) {
  const rows = acts.flatMap((a) => {
    if (a.kind !== "done") {
      return [];
    }
    const { ref, savedWords } = a;
    // A save kept before each write named itself has its words alone.
    const what =
      a.what ?? (savedWords === undefined ? undefined : "Saved to memory");
    return what === undefined
      ? []
      : [
          {
            what,
            ...(savedWords !== undefined && { savedWords }),
            ...(ref !== undefined && { ref }),
          },
        ];
  });
  return rows.length > 0 ? { rows } : undefined;
}

const isAct = (a: unknown): a is MainSessionAct =>
  typeof a === "object" &&
  a !== null &&
  "kind" in a &&
  typeof a.kind === "string";

const storedActsOf = (acts: string): MainSessionAct[] => {
  const stored: unknown = JSON.parse(acts);
  return Array.isArray(stored) ? stored.filter(isAct) : [];
};

/** The reminders a thread entry's stored `acts` (JSON) set, changed or stopped. */
export const remindersOfActs = (acts: string) =>
  storedActsOf(acts).flatMap((a) =>
    a.kind === "done" && a.reminder !== undefined ? [a.reminder] : []
  );

/** Whether a thread entry's stored `acts` (JSON) requests starting a live voice conversation. */
export const startsLiveVoiceOfStored = (acts: string): boolean =>
  storedActsOf(acts).some((a) => a.kind === "liveVoice");

/** `receiptOf` a thread entry's stored `acts` (JSON), as his phone shows it: a reminder's row says it instead of its line. */
export const receiptOfStored = (acts: string) =>
  receiptOf(
    storedActsOf(acts).filter(
      (a) => !(a.kind === "done" && a.reminder !== undefined)
    )
  );

/** A returning session needs proof of each save, without recopying the saved words into its context. */
export function confirmedChangesOf(acts: string) {
  return receiptOf(storedActsOf(acts))?.rows.map((r) => r.what);
}

const isActKind = (k: string): k is MainSessionAct["kind"] =>
  Object.hasOwn(ACTS, k);
export const MAIN_SESSION_ACT_KINDS: MainSessionAct["kind"][] =
  Object.keys(ACTS).filter(isActKind);

/**
 * The answer: `reply`, its thread entry (`entry`; \`replyEntry\`, the one holding the answer when this one has no words of its own), its Markdown (`text`, the blocks that passed their checks left in,
 * any other gone), the refs it cites, its acts in order, and Life's reaction to his words, if any; or `error` (what
 * failed; his words are kept on the phone), with its `code` when the phone says it in its own words: Life's agent service is off
 * (`agent_service_off`) or did not answer (`agent_service_unreachable`), or the ask was interrupted while it worked
 * (`interrupted`: Continue, never the same words again).
 */
export type MainSessionAnswer =
  | {
      acts: MainSessionAct[];
      entry: number;
      kind: "reply";
      reaction?: string;
      refs: string[];
      replyEntry?: number;
      text: string;
    }
  | {
      action?: FailureAction;
      code?:
        | "agent_service_off"
        | "agent_service_unreachable"
        | "interrupted"
        | "blocked"
        | "question_closed"
        | "wake_already_asked"
        | "wake_dismissed";
      entry?: number;
      kind: "error";
      what: string;
    };

/**
 * A streamed line before the answer: where his ask stands (`status`: Life holds it, or it waits behind his last ask),
 * that it thinks, a step (`verb` and `what`, written by code from the tool it calls), a chunk of its words, a block once checked, Life's reaction to his words (the eyes when work is handed on, the thumb when
 * an act is done); a new tool separates earlier public updates from the final reply. Keep updates visible during work, and settle on the text after the last tool
 * call. Then `answer`.
 */
export type MainSessionLine =
  | { kind: "status"; state: "received" | "queued" }
  | { entry?: number; kind: "thinking" }
  | { active: boolean; kind: "compacting" }
  | { kind: "step"; verb: string; what: string }
  | { kind: "words"; text: string }
  | { kind: "block_loading"; type: BlockKind }
  | { html: string; kind: "block_delta"; type: BlockKind }
  | { block: unknown; kind: "block"; type: BlockKind }
  | { kind: "reaction"; with: string }
  /** A Face ID check (`request_owner_face_id`) his phone confirms inline: its card's `ref` and `cardVersion`, answered only from this entry while it is on screen. */
  | { cardVersion: string; kind: "face_id"; ref: string }
  | { answer: MainSessionAnswer; kind: "answer" };
/** The connector's mark, on its loopback POST to the main session, of an ask typed in his phone's Ask Life (phone claim, not Siri). */
export const IN_APP_HEADER = "life-in-app";
/** Set by Life's connector host on loopback `/main-session` when `ask_life` was called by a connected assistant (non-owner OAuth app), never accepted from a request body. */
export const ASSISTANT_ASK_HEADER = "life-connected-assistant";

/** Each kind of line, once: a kind added to `MainSessionLine` without its entry here does not compile. */
const LINES: Record<MainSessionLine["kind"], true> = {
  answer: true,
  block: true,
  block_delta: true,
  block_loading: true,
  compacting: true,
  face_id: true,
  reaction: true,
  status: true,
  step: true,
  thinking: true,
  words: true,
};
const isLineKind = (k: string): k is MainSessionLine["kind"] =>
  Object.hasOwn(LINES, k);
export const MAIN_SESSION_LINE_KINDS: MainSessionLine["kind"][] =
  Object.keys(LINES).filter(isLineKind);
