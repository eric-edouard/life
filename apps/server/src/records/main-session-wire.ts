import { z } from "zod";
import type { Aura } from "../core/settings";
import type { BlockKind } from "./answer-blocks";
import { MatterId } from "./matter";

// The main session's wire (Ask Life, his decisions of 21 Nov 2026; Life v4): what his app sends it, the lines it streams
// back and the answer it ends on: Markdown with Life's own blocks (`answer-blocks.ts`). Read by the desk
// (`desk/main-session/main-session.ts`) and the connector alike.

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
 * The settings he changes from his phone's settings block, each with every value it takes: kept on the phone
 * (appearance, Face ID before Send, the halo, the pendant's warnings, how Messaging lists his chats) or the voice server's switches the phone
 * sets (dictation, transcription, the reminder to open the app). One closed list: his phone reports a change to one
 * (`phoneChanges`), and the main session asks his phone to set one on his words (`change_setting`'s `phone`, carried
 * by its answer's `setting` act, which the phone applies on receipt; Face ID before Send turns off only after his
 * Face ID there, and covers only sends answered from his phone app, never another client with his token).
 */
export const PHONE_SETTINGS = {
  appearance: ["auto", "dark", "light"],
  dictation: ["mac", "instant"],
  face_id_before_send: ["on", "off"],
  halo: ["on", "off"],
  messaging_rows: ["chat", "person"],
  open_app_reminder: ["off", "10 min", "15 min", "30 min", "60 min"],
  pendant_battery_warning: ["off", "10%", "20%", "30%"],
  pendant_storage_warning: ["off", "70%", "80%", "90%"],
  transcription: ["on", "off"],
} as const;
const PHONE_SETTING_KEYS = Object.keys(
  PHONE_SETTINGS
) as (keyof typeof PHONE_SETTINGS)[];
const PHONE_SETTING_VALUES = Object.values(PHONE_SETTINGS).flat();

/** The phone settings and their values, as a tool's description names them. */
export const PHONE_SETTINGS_LINE = Object.entries(PHONE_SETTINGS)
  .map(([key, values]) => `\`${key}\` (${values.join(", ")})`)
  .join(", ");

/** One phone setting and the value it takes, checked against `PHONE_SETTINGS`. */
export const PhoneSetting = z
  .object({
    key: z.enum(PHONE_SETTING_KEYS),
    value: z.enum(PHONE_SETTING_VALUES),
  })
  .strict()
  .refine(
    ({ key, value }) =>
      (PHONE_SETTINGS[key] as readonly string[]).includes(value),
    { message: "Not a value of this setting (`PHONE_SETTINGS`)." }
  );
export type PhoneSetting = z.infer<typeof PhoneSetting>;

/**
 * What changed on his phone since his last ask, each named from one closed list: a permission's state (`location`,
 * `notifications`, `microphone`, `bluetooth`, `apple_health`), a phone setting (`PHONE_SETTINGS`) or a screen he
 * opened (`opened`). His phone keeps one per key, the latest. Data for the main session's prompt only: never his words,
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
  ...PHONE_SETTING_KEYS,
  "thread_layout", // Older phones still report their layout.
  "opened",
] as const;
/** Every value a phone change can take, for any key: a permission's state, a setting's value, a screen's name. */
export const PHONE_CHANGE_VALUES = [
  ...new Set([
    "allowed",
    "asked",
    "not asked",
    "half",
    "quiet",
    "while open",
    "approximate",
    ...PHONE_SETTING_VALUES,
    "threaded",
    "pager",
    "mix",
    "settings",
    "connection",
    "diagnostics",
    "profile",
    "pendant",
  ]),
] as [string, ...string[]];
const PhoneChange = z
  .object({
    at: z.iso.datetime(),
    key: z.enum(PHONE_CHANGE_KEYS),
    value: z.enum(PHONE_CHANGE_VALUES),
  })
  .strict();
export type PhoneChange = z.infer<typeof PhoneChange>;

/**
 * The outside answerer's word on his ask (`answer_ask`): picked up, or with `text` its answer (so far, with `partial`),
 * or with `follows` a follow-up to the ask it answered, or with `step` the tool it calls now (both his yes of 4 Dec 2026).
 */
export const OutsideAnswer = z
  .object({
    entry: z
      .number()
      .int()
      .min(1)
      .describe("The ask's entry, from `ask.received`"),
    follows: z
      .literal(true)
      .optional()
      .describe(
        "`text` follows the ask you answered: work you started from it brought back, shown under it"
      ),
    partial: z
      .literal(true)
      .optional()
      .describe("`text` is the answer so far: more comes, then the whole"),
    step: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional()
      .describe(
        "The bare name of the tool you call now (`read_chats`): Life shows his phone its own line for it, never your words"
      ),
    text: z
      .string()
      .trim()
      .min(1)
      .max(40_000)
      .optional()
      .describe("Your answer (Markdown): the whole of it so far"),
  })
  .strict()
  .refine((a) => !a.follows || (a.text !== undefined && !a.partial), {
    message: "`follows` goes with `text`, never `partial`",
  })
  .refine(
    (a) => !a.step || (a.text === undefined && !a.partial && !a.follows),
    {
      message: "`step` goes alone",
    }
  );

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
 * His ask (`MainSessionAskFields`, its fields; `MainSessionAsk`, checked whole): his words, the files he attached (`files`, with his words or alone), his screen, the catalog version his phone draws, and the key that makes a retry ask once; `tap`: his words are what he tapped (a quick edit's label, a question's answer, an offer), so a redraft on them is `edit:tap`; with his words only, `phoneChanges`, `wroteAt` (when he wrote them, his phone's clock: words sent late, offline) and `matter` (his words in that matter's conversation: told to its worker, no main session turn, `tellMatter`; with none, an ask about that matter). Or, with
 * no words: `stop` (the running ask cancelled), `react` (his reaction to one of Life's entries, null to take it off: kept
 * on it, one at a time, never his word for an act, and it starts no turn), or nothing (he is on the screen: the session is kept warm).
 */
export const MainSessionAskFields = z
  .object({
    /** The outside answerer's word on his ask `entry` (`answer_ask`, `desk/main-session/main-session-outside.ts`): picked up, or with `text` its answer. */
    answer: OutsideAnswer.optional(),
    catalog: z.number().int().min(1).optional(),
    files: z.array(AskFile).min(1).max(MAX_ASK_FILES).optional(),
    key: z.string().min(1).max(200).optional(),
    matter: MatterId.optional(),
    phoneChanges: z.array(PhoneChange).max(PHONE_CHANGE_KEYS.length).optional(),
    react: z
      .object({ entry: z.number().int().min(1), with: Reaction.nullable() })
      .strict()
      .optional(),
    screen: MainSessionScreen.optional(),
    stop: z.literal(true).optional(),
    tap: z.literal(true).optional(),
    words: z.string().trim().min(1).max(8000).optional(),
    wroteAt: z.iso.datetime().optional(),
  })
  .strict();
export const MainSessionAsk = MainSessionAskFields.refine(
  (a) =>
    [isAskOf(a) || undefined, a.react, a.stop, a.answer].filter(
      (x) => x !== undefined
    ).length <= 1,
  {
    message:
      "`words` (or `files`), `react`, `stop` and `answer` go one at a time",
  }
)
  .refine((a) => isAskOf(a) || !(a.phoneChanges || a.wroteAt || a.matter), {
    message:
      "`phoneChanges`, `wroteAt` and `matter` go only with `words` or `files`",
  })
  .refine((a) => !(a.files && a.matter), {
    message: "`files` go to Life, not into a matter's conversation",
  });
export type MainSessionAsk = z.infer<typeof MainSessionAsk>;

/**
 * What the main session did on a turn, by its door's acts, recorded by the door from what each act wrote (never declared
 * by the session): `done` (a correction, on matter `matter` when it named one), `agent` (his word about an agent, or his
 * words to it: its name and his words), `card` (a card asked as his: its id), `fix` (his complaint, received by the
 * caretaker), `setting` (a phone setting his phone applies on receipt), `aura` (the edge's look, kept on the Mac, which
 * his phone applies on receipt).
 */
export type MainSessionAct =
  | { aura: z.infer<typeof Aura>; kind: "aura" }
  | { kind: "done"; matter?: string }
  | ({ kind: "setting" } & PhoneSetting)
  | { agent: string; kind: "agent"; told: string }
  | { decision: string; kind: "decision" }
  | { kind: "fix" };
/** Each kind of act, once: a kind added to `MainSessionAct` without its entry here does not compile. */
const ACTS: Record<MainSessionAct["kind"], true> = {
  agent: true,
  aura: true,
  decision: true,
  done: true,
  fix: true,
  setting: true,
};
export const MAIN_SESSION_ACT_KINDS = Object.keys(
  ACTS
) as MainSessionAct["kind"][];

/**
 * The answer: `reply`, its thread entry (`entry`), its Markdown (`text`, the blocks that passed their checks left in,
 * any other gone), the refs it cites, its acts in order, and Life's reaction to his words, if any; or `error` (what
 * failed; his words are kept on the phone), with its `code` when the phone says it in its own words: Life's desk is off
 * (`desk_off`) or did not answer (`desk_unreachable`).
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
      code?: "desk_off" | "desk_unreachable";
      entry?: number;
      kind: "error";
      what: string;
    };

/**
 * A streamed line before the answer: where his ask stands (`status`: Life holds it, it waits behind his last ask, or it
 * waits for the outside answerer to pick it up), that it thinks, a step (`verb` and `what`, written by code from the tool it calls),
 * a chunk of its words, a block once checked, Life's reaction to his words (the eyes when work is handed on, the thumb when
 * an act is done); a `step` after words starts them, and the blocks, again: the answer is its text after its last tool
 * call. Then `answer`.
 */
export type MainSessionLine =
  | { kind: "status"; state: "received" | "queued" | "handed" }
  | { kind: "thinking" }
  | { kind: "step"; verb: string; what: string }
  | { kind: "words"; text: string }
  | { block: unknown; kind: "block"; type: BlockKind }
  | { kind: "reaction"; with: string }
  | { answer: MainSessionAnswer; kind: "answer" };
/** Each kind of line, once: a kind added to `MainSessionLine` without its entry here does not compile. */
const LINES: Record<MainSessionLine["kind"], true> = {
  answer: true,
  block: true,
  reaction: true,
  status: true,
  step: true,
  thinking: true,
  words: true,
};
export const MAIN_SESSION_LINE_KINDS = Object.keys(
  LINES
) as MainSessionLine["kind"][];
