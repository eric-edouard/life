import { z } from "zod";

import type { BlockKind } from "./answer-blocks";
import { MatterId } from "./matter-id";

// The main session's wire (Ask Life, his decisions of 21 Nov 2026; Life v4): what his app sends it, the lines it streams
// back and the answer it ends on: Markdown with Life's own blocks (`answer-blocks.ts`). Read by the agent service
// (`agent-service/main-session/main-session.ts`) and the connector alike.

/**
 * What is on his screen, as refs (never pixels): the tab, the thing open, up to 20 refs in view, and the open thing's
 * title when he told Life about it (`title`: his words then read "About <title>: …", the title never his words).
 */
export const MainSessionScreen = z
  .object({
    open: z.string().min(1).max(200).optional(),
    tab: z.string().min(1).max(40).optional(),
    title: z.string().min(1).max(500).optional(),
    visible: z.array(z.string().min(1).max(200)).max(20).optional(),
  })
  .strict();
export type MainSessionScreen = z.infer<typeof MainSessionScreen>;

/**
 * His own words of an ask: what he typed, without the "About <title>: " his phone puts before them when he tells Life
 * about the open thing (`screen.title`; his pick of 30 Nov 2026), so the title never passes as his words (#2329). With
 * no title, his words as sent: an ask of his own may start with "About" while a card is open.
 */
export function hisOwnWordsOf(ask: Pick<MainSessionAsk, "screen" | "words">) {
  const words = ask.words ?? "";
  const about = ask.screen?.title && `About ${ask.screen.title}`;
  if (!about) {
    return words;
  }
  if (words === about) {
    return "";
  }
  return words.startsWith(`${about}: `) ? words.slice(about.length + 2) : words;
}

/**
 * What changed on his phone since his last ask, each named from one closed list: a permission's state (`location`,
 * `notifications`, `microphone`, `bluetooth`, `apple_health`) or a screen he opened (`opened`). His phone keeps one per key, the latest. Data for the main session's prompt only: never his words,
 * never a turn of its own, never stored.
 * Privacy: goes to the model provider he chose with his next ask, like his screen's refs (SECURITY.md, "What leaves the
 * Mac"); nothing else.
 */
export const PHONE_CHANGE_KEYS = [
  "location",
  "notifications",
  "microphone",
  "bluetooth",
  "apple_health",
  "opened",
] as const;
/** Every value a phone change can take, for any key: a permission's state or a screen's name. */
export const PHONE_CHANGE_VALUES = [
  "allowed",
  "asked",
  "not asked",
  "half",
  "quiet",
  "while open",
  "approximate",
  "off",
  "settings",
  "connection",
  "diagnostics",
  "profile",
  "pendant",
] as const;
const PhoneChange = z
  .object({
    at: z.iso.datetime(),
    key: z.enum(PHONE_CHANGE_KEYS),
    value: z.enum(PHONE_CHANGE_VALUES),
  })
  .strict();
export type PhoneChange = z.infer<typeof PhoneChange>;
/**
 * His phone's changes as the main session gets them: one this Life doesn't name (an older or newer phone's key or
 * value) is dropped, never his ask. At most 20 come.
 */
const PhoneChanges = z
  .array(z.unknown())
  .max(20)
  .transform((changes) =>
    changes.flatMap((change) => {
      const known = PhoneChange.safeParse(change);
      return known.success ? [known.data] : [];
    })
  );

/** What he sees when an ask's turn ended before its answer because its runtime failed. */
export const COULD_NOT_FINISH =
  "Life was interrupted. Continue to check what finished.";
export const NO_ANSWER =
  "Life ended without an answer. Continue to pick up here.";
export const PROVIDER_FAILURE = {
  provider:
    "The AI provider didn’t answer. Check your account on your computer under AI accounts before continuing.",
  usage_limit:
    "Your AI provider reported a limit. Check your plan’s usage or wait for the limit to clear before continuing.",
  transport_error:
    "The connection to the AI provider was interrupted. Check your computer’s internet connection, then continue.",
  permission_error:
    "The AI provider denied access. Check your sign-in and permissions under AI accounts on your computer.",
  validation_error:
    "The AI provider rejected this request. Check the model in Settings › Agents or rephrase the request.",
};
export const RUN_FAILURE = {
  ...PROVIDER_FAILURE,
  stream:
    "Life lost the connection to the reply. Continue to check what finished.",
  host: "Life’s agent server stopped. Continue once it’s back.",
};
/** What he sees when a restart cut the turn on his ask: never asked again on its own, its acts could run twice. */
export const CUT_BY_RESTART = "Life restarted before it finished this.";
/** Whether an ask that ended with `error` was interrupted while it worked: his phone offers Continue (`MainSessionAsk.continues`), never the same words again. */
export const isInterrupted = (error: string | null | undefined): boolean =>
  !!error &&
  (error === COULD_NOT_FINISH ||
    error === CUT_BY_RESTART ||
    error === NO_ANSWER ||
    Object.values(RUN_FAILURE).includes(error));

/** The most files one ask carries. */
export const MAX_ASK_FILES = 10;

/**
 * A file he attached to his ask: `id`, what the connector's upload answered (`file_` and the bytes' sha256, so the
 * same bytes are one file), with its `name` and `type` (mime) as his phone gave them; each ask keeps its own.
 */
export const AskFile = z
  .object({
    id: z.string().regex(/^file_[0-9a-f]{64}$/),
    name: z.string().trim().min(1).max(255),
    type: z
      .string()
      .regex(/^[a-z]+\/[a-z0-9.+-]+$/i)
      .max(100),
  })
  .strict();
export type AskFile = z.infer<typeof AskFile>;

/** Whether an ask is one he asks (his words, his files, or both), not his Stop, a reaction or his presence. */
export const isAskOf = (a: { files?: unknown[]; words?: string }) =>
  Boolean(a.words || a.files?.length);

/** A reaction: one emoji. */
const Reaction = z.string().min(1).max(16);

/**
 * His ask (`MainSessionAskFields`, its fields; `MainSessionAsk`, checked whole): his words, the files he attached (`files`, with his words or alone), his screen, the catalog version his phone draws, and the key that makes a retry ask once; `tap`: his words are what he tapped (a quick edit's label, a question's answer, an offer), so a redraft on them is `edit:tap`; with his words or files, `phoneChanges`, `wroteAt` (when he wrote them, his phone's clock: words sent late, offline) and `matter` (the matter open on his screen, carried alongside words and files into Ask Life) and `continues` (the entry of an interrupted ask his Continue takes up: his new words, never a replay). `siri`: Siri handed these words over (his phone's intent, on his unlocked iPhone), so they go with a key and nothing else; they are his ask like any. Or, with
 * no words: `stop` (the ask its `key` names cancelled; refused without one), `react` (his reaction to one of Life's entries, null to take it off: kept
 * on it, one at a time, never his word for an act, and it starts no turn), or nothing (foreground or composing: prepare T3 without a turn).
 */
export const MainSessionAskFields = z
  .object({
    catalog: z.number().int().min(1).optional(),
    continues: z.number().int().min(1).optional(),
    files: z.array(AskFile).min(1).max(MAX_ASK_FILES).optional(),
    key: z.string().min(1).max(200).optional(),
    matter: MatterId.optional(),
    phoneChanges: PhoneChanges.optional(),
    react: z
      .object({ entry: z.number().int().min(1), with: Reaction.nullable() })
      .strict()
      .optional(),
    screen: MainSessionScreen.optional(),
    siri: z.literal(true).optional(),
    stop: z.literal(true).optional(),
    tap: z.literal(true).optional(),
    words: z.string().trim().min(1).max(8000).optional(),
    wroteAt: z.iso.datetime().optional(),
  })
  .strict();
export const MainSessionAsk = MainSessionAskFields.refine(
  (a) =>
    [isAskOf(a) || undefined, a.react, a.stop].filter((x) => x !== undefined)
      .length <= 1,
  {
    message: "`words` (or `files`), `react` and `stop` go one at a time",
  }
)
  .refine(
    (a) =>
      isAskOf(a) || !(a.phoneChanges || a.wroteAt || a.matter || a.continues),
    {
      message:
        "`phoneChanges`, `wroteAt`, `matter` and `continues` go only with `words` or `files`",
    }
  )
  .refine(
    ({ key, siri, words, ...rest }) =>
      !siri ||
      (key !== undefined &&
        words !== undefined &&
        Object.values(rest).every((v) => v === undefined)),
    { message: "`siri` goes only with `words` and a key" }
  );
export type MainSessionAsk = z.infer<typeof MainSessionAsk>;

/**
 * What the main session did on a turn, as recorded by the agent tool server from what each act wrote (never declared
 * by the session): `done` (a confirmed change: `what`, the writer's own plain line of it, and `ref`, what it changed when
 * one opens; on matter `matter` when it named one; `savedWords`, words kept to memory), `agent` (his word about an agent,
 * or his words to it: its name and his words), `card` (a card asked as his: its id), `fix` (a Life change handed to
 * T3), `setting` (one of his phone's own settings changed: his phone reads `read_settings` again).
 */
export type MainSessionAct =
  | {
      kind: "done";
      matter?: string;
      ref?: string;
      savedWords?: string;
      what?: string;
    }
  | { kind: "setting" }
  | { agent: string; kind: "agent"; told: string }
  | { kind: "requestForOwner"; requestForOwner: string }
  | { kind: "fix" };
/** The error answer of entry `entry` that ended with line `what`. */
export const errorAnswerOf = (
  entry: number,
  what: string
): MainSessionAnswer => ({
  entry,
  kind: "error",
  what,
  ...(isInterrupted(what) ? { code: "interrupted" as const } : {}),
});

/** Each kind of act, once: a kind added to `MainSessionAct` without its entry here does not compile. */
const ACTS: Record<MainSessionAct["kind"], true> = {
  agent: true,
  done: true,
  fix: true,
  requestForOwner: true,
  setting: true,
};
/**
 * An answer's receipt (`MemoryReceipt` on the phone): the words it kept to memory and the writers' lines of every other
 * change it confirmed, in order; none when it confirmed nothing, so a reply claiming work shows no receipt.
 */
export function receiptOf(acts: readonly MainSessionAct[]) {
  const words: string[] = [];
  const changes: string[] = [];
  for (const a of acts) {
    if (a.kind !== "done") {
      continue;
    }
    if (a.savedWords) {
      words.push(a.savedWords);
    } else if (a.what) {
      changes.push(a.what);
    }
  }
  return words.length > 0 || changes.length > 0
    ? { changes, words }
    : undefined;
}

const isAct = (a: unknown): a is MainSessionAct =>
  typeof a === "object" &&
  a !== null &&
  "kind" in a &&
  typeof a.kind === "string";

/** `receiptOf` a thread entry's stored `acts` (JSON). */
export function receiptOfStored(acts: string) {
  const stored: unknown = JSON.parse(acts);
  return Array.isArray(stored) ? receiptOf(stored.filter(isAct)) : undefined;
}

/** A returning session needs proof of each save, without recopying the saved words into its context. */
export function confirmedChangesOf(acts: string) {
  const receipt = receiptOfStored(acts);
  if (!receipt) return undefined;
  return [...receipt.changes, ...receipt.words.map(() => "Saved to memory")];
}

export const MAIN_SESSION_ACT_KINDS = Object.keys(
  ACTS
) as MainSessionAct["kind"][];

/**
 * The answer: `reply`, its thread entry (`entry`), its Markdown (`text`, the blocks that passed their checks left in,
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
      text: string;
    }
  | {
      code?: "agent_service_off" | "agent_service_unreachable" | "interrupted";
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
  | { entry?: number; kind: "thinking"; replyEntry?: number }
  | { kind: "step"; verb: string; what: string }
  | { kind: "words"; text: string }
  | { block: unknown; kind: "block"; type: BlockKind }
  | { kind: "reaction"; with: string }
  /** A Face ID check (`request_owner_face_id`) his phone confirms inline: its card's `ref` and `cardVersion`, answered only from this entry while it is on screen. */
  | { cardVersion: string; kind: "face_id"; ref: string }
  | { answer: MainSessionAnswer; kind: "answer" };
/** The connector's mark, on its loopback POST to the main session, of an ask typed in his phone's Ask Life (phone claim, not Siri). */
export const IN_APP_HEADER = "life-in-app";

/** Each kind of line, once: a kind added to `MainSessionLine` without its entry here does not compile. */
const LINES: Record<MainSessionLine["kind"], true> = {
  answer: true,
  block: true,
  face_id: true,
  reaction: true,
  status: true,
  step: true,
  thinking: true,
  words: true,
};
export const MAIN_SESSION_LINE_KINDS = Object.keys(
  LINES
) as MainSessionLine["kind"][];
