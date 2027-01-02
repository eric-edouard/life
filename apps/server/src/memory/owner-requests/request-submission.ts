import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { HOUR } from "../../core/clock";
import { SoundInput } from "../../core/notification-sound";
import { SourceName } from "../../core/source-name";
import { ContextMarkdown, isoDateTime } from "../../records/fields";
import { BLOCKS } from "../../wire/answer-blocks";
import { AnswerIcon } from "../../wire/answer-icon";
import { MessageDraft, oneLine } from "../asks/draft";
import { RequestNeed } from "../asks/needs";
import { PurchaseReport } from "../asks/purchase";
import { ReviewFileInput } from "../asks/review-files";

// What an asker gives for a card (`submitOwnerRequest`, `submit-owner-request.ts`): its shape (`Ask`, strict) and the tool's
// arguments (`OwnerRequestSubmission`, derived from it, loose where the contract grows). How an agent learns to ask one is
// `owner-request-pages.ts`'s.

/** How Life can see a card's step done (`doneSeenBy`). */
export const DONE_SEEN_BY = ["payment", "access", "tap"] as const;

/** A drop: his plain no, which drops what the card asks for good (never asked again); also the icons an `ends` option may
 * take besides Life's done check. */
export const DROP_ICONS: readonly string[] = ["drop", "no"];

/** Normalized screen rectangle (`0..1` fractions of the active display) to frame when opening his computer's screen. */
export const ComputerFocus = z
  .object({
    height: z.number().gt(0).lte(1),
    width: z.number().gt(0).lte(1),
    x: z.number().min(0).lt(1),
    y: z.number().min(0).lt(1),
  })
  .strict()
  .refine(
    (f) => f.x + f.width <= 1 && f.y + f.height <= 1,
    "computerFocus must stay within the 0..1 display bounds"
  );
export type ComputerFocus = z.infer<typeof ComputerFocus>;

export const Option = z
  .object({
    /** His pick of it alone makes Life write the card's `event` need into his calendar, once (`addEventByHisWord`); never taken on silence. */
    adds: z.literal(true).optional(),
    /** Optional normalized screen bounds (`0..1`) to zoom/frame when opening a `showsComputer` option on his phone. */
    computerFocus: ComputerFocus.optional(),
    /** His pick of it alone is his word that the card's step (`step`: the subject, one of its matter's open steps) or its whole matter (`matter`) is done: Life closes it (`endByHisWord`). Never on an `outgoing` option, never taken on silence. */
    ends: z.enum(["step", "matter"]).optional(),
    /** Its icon, the asker's pick (`answerIconOf` draws Life's own on the options Life acts on). */
    icon: AnswerIcon.optional(),
    /** Never under `life.`: the phone keeps those ids for its own pills (Skip, Done, a guess's Yes), so a tap on one of
     * Life's options is never taken for them (`OwnerRequestNotification.Pill`, Kit). */
    id: z
      .string()
      .min(1)
      .max(40)
      .regex(/^(?!life\.)/, "an option's id never starts with life."),
    label: oneLine(120),
    /** His pick of it alone is his word that he did the card's step: Life looks for it done now (`doneSeenBy`). */
    looks: z.literal(true).optional(),
    /** An act that leaves Life (it sends, pays, books, deletes or changes something others see): never taken on silence. */
    outgoing: z.literal(true).optional(),
    /** Opens his computer's screen on his phone and answers nothing: the card waits for another option (`fetch("ask/options")`). */
    showsComputer: z.literal(true).optional(),
    pays: z.literal(true).optional(),
    purchaseReport: PurchaseReport.optional(),
    /** The card's `admin` need's one option: answered only from his iPhone, with Face ID, over the Mac link (`POST /admin/run`), Life then running the command once; never taken on silence. */
    runsAdmin: z.literal(true).optional(),
    /** The card's `signin` need's one option: answered only on his sign-in form (never `answer_request_for_owner`), Life then signs in once on the Mac; never taken on silence. */
    signsIn: z.literal(true).optional(),
    /** What his pick of it carries besides it: his words (`note`). */
    takes: z.literal("note").optional(),
    /** Internal to `ask_owner_to_unlock_host`'s card, on its `verifiesOwner` option: his iPhone app unlocks his computer (its Face ID-signed grant) before answering. Refused on `submit_request_for_owner`. */
    unlocksHost: z.literal(true).optional(),
    /** Internal to `request_owner_face_id`'s card: answered only by an owner app after system authentication (`ownerVerified: true`). Refused on `submit_request_for_owner`; never taken on silence. */
    verifiesOwner: z.literal(true).optional(),
  })
  .strict();

/** Every action mark an option may carry (`Option`). The one list: a `Record<OptionMark, …>` missing one does not compile. */
export const OPTION_MARKS = [
  "adds",
  "ends",
  "looks",
  "outgoing",
  "pays",
  "purchaseReport",
  "runsAdmin",
  "showsComputer",
  "signsIn",
  "takes",
  "verifiesOwner",
] as const;
export type OptionMark = (typeof OPTION_MARKS)[number];

export type OptionMarkUndoPolicy =
  | "before_outcome"
  | "before_taken"
  | "even_after_taken"
  | "if_removable"
  | "if_unsent"
  | "never";

/** Policy metadata for one option mark: auto-send, held-card answering, note rules, icon rules, and undo policy. */
export interface OptionMarkRule {
  /** Whether an outgoing option carrying this mark may auto-send on his ask (`sendNowProblemOf`). */
  allowsAutoSend: boolean;
  /** Whether a card with this mark may be answered while `held` (inline Face ID confirmation). */
  allowsHeldAnswer: boolean;
  /** Whether picking this option forbids a free-text `note` (`pickProblemOf`). */
  forbidsNote: boolean;
  /** Whether this option must have no `icon` (Life draws its own). */
  iconFree: boolean;
  /** How an answered card whose picked option carries this mark may be undone (`undoOf`). */
  undoPolicy: OptionMarkUndoPolicy;
}

export const OPTION_MARK_RULES: Record<OptionMark, OptionMarkRule> = {
  adds: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: true,
    undoPolicy: "if_removable",
  },
  ends: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: false,
    undoPolicy: "before_outcome",
  },
  looks: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: true,
    undoPolicy: "before_outcome",
  },
  outgoing: {
    allowsAutoSend: true,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: true,
    undoPolicy: "if_unsent",
  },
  pays: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: true,
    iconFree: true,
    undoPolicy: "never",
  },
  purchaseReport: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: true,
    iconFree: false,
    undoPolicy: "never",
  },
  runsAdmin: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: true,
    undoPolicy: "never",
  },
  showsComputer: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: true,
    undoPolicy: "before_taken",
  },
  signsIn: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: false,
    undoPolicy: "even_after_taken",
  },
  takes: {
    allowsAutoSend: false,
    allowsHeldAnswer: false,
    forbidsNote: false,
    iconFree: false,
    undoPolicy: "before_taken",
  },
  verifiesOwner: {
    allowsAutoSend: false,
    allowsHeldAnswer: true,
    forbidsNote: true,
    iconFree: true,
    undoPolicy: "before_taken",
  },
};

/** The action marks carried by option `o`. */
export const optionMarksOf = (
  o: Partial<Record<OptionMark, unknown>>
): OptionMark[] => OPTION_MARKS.filter((m) => Boolean(o[m]));

/** Whether any option in `options` carries a mark satisfying `predicate`. */
export const hasOptionMarkWhere = (
  options: readonly Partial<Record<OptionMark, unknown>>[],
  predicate: (rule: OptionMarkRule, mark: OptionMark) => boolean
): boolean =>
  options.some((o) =>
    optionMarksOf(o).some((m) => predicate(OPTION_MARK_RULES[m], m))
  );
/** One plan step: what is done, by whom, its muted second line (`when`), and its end icon: a source (`SourceName`, as a draft's `channel`) or a kind. */
export const PlanStep = z
  .object({
    by: z.enum(["agent", "owner"]),
    channel: z
      .union([SourceName, z.enum(["payment", "place", "file"])])
      .optional(),
    text: oneLine(120),
    when: oneLine(80).optional(),
  })
  .strict();
/**
 * What a card on a subject asked before says changed, as a fact for him (after his Drop or Discard only a changed source
 * reopens it, `repeatProblemOf`). A redraft says how he asked it: `edit:tap` (a quick edit he tapped) or `edit:words` (his typed or spoken words);
 * `edit:hand` is his own text in the draft, written only by his hand edit (`editDraftByHand`), never by an asker.
 */
export const CHANGES = [
  "deadline",
  "condition",
  "option",
  "message",
  "edit:tap",
  "edit:words",
  "edit:hand",
] as const;

/** Whether `changed` says the card is a redraft (`edit:tap` or `edit:words`). */
export const isRedraftOf = (changed: readonly string[] | undefined) =>
  changed?.some((c) => c.startsWith("edit:")) === true;
/** Draft parts only his typed card carries, for good: a forward. */
const TYPED_ONLY = ["forwards"] as const;

/** Why a card can't carry its draft's parts (`TYPED_ONLY`), in whole words; none when it can, and never for his typed card (`isTyped`). */
export function draftPartsRefusalOf(
  d: MessageDraft | undefined,
  isTyped = false
): string | undefined {
  if (isTyped) {
    return undefined;
  }
  return TYPED_ONLY.some((k) => d?.[k] !== undefined)
    ? TYPED_ONLY_REFUSAL
    : undefined;
}

/** Why a typed card (or a part only it carries) is refused to anyone but his phone or Mac app. */
export const TYPED_ONLY_REFUSAL =
  "Not asked: a typed card is asked only from his phone or Mac app.";

/** Why his typed card is answered only from his phone or Mac app (the connector's other clients, the CLI). */
export const TYPED_ANSWER_REFUSAL =
  "Not answered: a typed card is answered only from his phone or Mac app.";

/** Why `verifiesOwner` or `unlocksHost` is refused on `submit_request_for_owner` (both doors): only `request_owner_face_id` and `ask_owner_to_unlock_host` ask them. */
export const VERIFIES_OWNER_ONLY_REFUSAL =
  "`verifiesOwner` and `unlocksHost` are internal: call `request_owner_face_id` or `ask_owner_to_unlock_host` instead";

/** How long a typed card waits for his Send: `OwnerRequestSubmission`'s shortest deadline, and a remainder card's least (`sendOnAnswer`). */
export const TYPED_DEADLINE_MS = HOUR;
/** The longest chat name a typed card's title and question show. */
const TYPED_NAME_MAX = 60;

/**
 * His typed card, whole, from his phone's draft (`typed.draft`) and its chat's name as Life resolved it (`typed.name`,
 * never the phone's raw chat key) at `now`, the one instant its asker read (`submitOwnerRequest` takes the same): "Send
 * this to Mai?", Send (outgoing) or a plain "Don't send", dropped on silence an hour later. The name on one line and
 * clipped. Pure.
 */
export function typedRequestOf(
  typed: { draft: MessageDraft; name: string },
  now: Date
) {
  const flat = typed.name.replaceAll(/\s+/g, " ").trim();
  const name =
    flat.length > TYPED_NAME_MAX
      ? `${sliceWellFormedOf(flat, TYPED_NAME_MAX - 1)}…`
      : flat;
  return {
    ask: "Send your message",
    context: "Your message, typed in Messaging.",
    deadline: new Date(now.getTime() + TYPED_DEADLINE_MS).toISOString(),
    draft: typed.draft,
    onSilence: "drop",
    options: [
      { id: "send", label: "Send", outgoing: true },
      { icon: "drop", id: "drop", label: "Don't send" },
    ],
    question: `Send this to ${name}?`,
    recommended: "send",
    title: `To ${name}`,
  };
}

/** What an asker gives (`submitOwnerRequest`, the connector's `submit_request_for_owner`): an `asked` line less what Life stamps. */
export const Ask = z
  .object({
    /** The registered agent that asked (the agent service's `agt_…`), when one did: stamped by the agent service, never by the connector. */
    agent: z
      .string()
      .regex(/^agt_[0-9a-f]+$/)
      .optional(),
    /** The ask of his this card answers (its `ask.told` id): a claim, checked by code when asked and at each look of the gate (`answeredAskProblemOf`). An agent's card alone. */
    answersAsk: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        "The `ask.told` id of {{owner}}'s ask this card answers, when {{owner}} asked to be told this or asked for this work. Checked: a false one is refused. It lets the card push under {{owner}}'s Only what I ask."
      ),
    /** The short imperative line he reads first ("Pick a clinic for the scan"); required of a new card (`askFieldsProblemOf`), absent on cards asked before it. */
    ask: oneLine(80)
      .optional()
      .describe(
        "Short imperative line {{owner}} reads first (at most 80 chars, one line)."
      ),
    /** On a card that replaces an earlier one on its subject: what changed (`CHANGES`). */
    changed: z
      .array(z.enum(CHANGES))
      .min(1)
      .optional()
      .describe(
        'Required with `revises`: what changed (`["edit:words"]` for a requested draft change, or `["condition"]`, `["option"]`, `["deadline"]`, `["message"]` for a work revision; never `"edit:hand"`).'
      ),
    context: ContextMarkdown.default("").describe(
      "Markdown (at most 1200 readable chars; required without a `draft`): why you ask and what you tried, with links. Use `plan` (never a numbered list) for steps; use bullets for non-step lists. Never include internal ids or role names."
    ),
    deadline: isoDateTime.describe(
      "Future ISO-8601 instant (UTC or with offset)."
    ),
    /** How Life sees the card's step done: `payment` (it looks in his accounts for the `amount` need paid to the payee), `access` (it checks his Mac for each step of the `access` need), or `tap` (only his word). */
    doneSeenBy: z.enum(DONE_SEEN_BY).optional(),
    draft: MessageDraft.optional(),
    /** On a draft card: up to three quick changes he can tap, a few words each ("More concise", "Warmer"). */
    edits: z.array(oneLine(30)).min(1).max(3).optional(),
    /** With `plan`: what its plan was gathered from, one line (the source chip), which opens its `context`. */
    gathered: z
      .object({ text: oneLine(120) })
      .strict()
      .optional(),
    links: z.array(z.url()).default([]),
    /** The card waiting on yours (`draft.contested`) that this one asks for both: Life withdraws yours, and the waiting card's asker hears this card's answer too. */
    merges: z
      .string()
      .regex(/^dec_[0-9a-f]{12}$/)
      .optional(),
    /** He may tick several options, then sends them with Done (`fetch("ask/options")`): a choice among things, never a draft, a plan or an option Life acts on. */
    multiSelect: z.literal(true).optional(),
    /** What he needs in hand to do the step, in the order to show them (`needs.ts`). */
    needs: z.array(RequestNeed).min(1).max(8).optional(),
    onSilence: z.string().nullable().default(null),
    /** At least two, but on a `browser` CAPTCHA card (`browserProblemOf`). */
    options: z.array(Option).min(1).max(4),
    /** What happens after his yes, its steps in order (`fetch("ask/plan")`), on any card. */
    plan: z.array(PlanStep).min(1).max(12).optional(),
    /** The asker's call on telling him (`gate.ts`): what each value does at his interruption level is `gateVerdictOf`'s table, told to the asker by `interruptionLevelLine`. Unset: `now` when due within 12 h, else `none`. His `interrupt`, `quiet`, `batch` and a bad moment still decide. */
    push: z
      .enum(["now", "good_moment", "none"])
      .optional()
      .describe(
        "Your call on telling him: `now` (push at once), `good_moment` (push when his moment allows), `none` (the open requests, no push). Unset: `now` when due within 12 h, else `none`. His interruption level, interrupt, quiet, batch and a bad moment still decide (`ask/push`)."
      ),
    question: oneLine(120).describe(
      "One line ending in `?` (at most 120 chars)."
    ),
    /** The id of the option Life recommends, drawn full width; required of a new card. */
    recommended: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        "Id of the recommended option (drawn full width, label at most 5 words)."
      ),
    /** Private review files (kept images or PDFs) attached for the owner to inspect before deciding; never sent outward. */
    reviewFiles: z.array(ReviewFileInput).min(1).max(12).optional(),
    /** The card of yours he asked to change (`requestForOwner.revision_asked`): this one takes its place at once, where it is (`changed`: `edit:words`). */
    revises: z
      .string()
      .regex(/^dec_[0-9a-f]{12}$/)
      .optional(),
    /** Optional future instant (at most 365 days ahead, only beside a `draft`) when Life sends the approved draft by code, with no model running then. */
    sendAt: isoDateTime.optional(),
    /** What its notification plays. Unset: his choice for questions, else the phone's own. */
    sound: SoundInput.optional(),
    /** A matter's id or a step's (it rides on that matter: listed while the matter is open; an id is stored as its newest step), or `project:<id>` or `area:<id>`; none for a task with neither. */
    subject: z.string().min(1).optional(),
    title: oneLine(80).describe("Short title (at most 80 chars, one line)."),
    /** Optional bespoke HTML/CSS/SVG/local-JS visual (`fetch("ask/visual")`) shown in place of dense prose when a visual makes the decision clearer in 5 seconds. */
    visual: BLOCKS.visual.body.optional(),
  })
  .strict();
export const Withdrawal = z
  .object({
    agent: Ask.shape.agent,
    why: z.string().min(1).max(300),
    withdraw: z.string().describe("A request id you asked, to withdraw it"),
  })
  .strict();
/** The holder's keep: the card waiting on its own (`draft.contested`) waits until its own settles, and its asker hears `why`. */
export const Keep = Withdrawal.omit({ withdraw: true }).extend({
  keep: z
    .string()
    .describe("A card waiting on yours (`draft.contested`), to keep yours"),
});

/**
 * What an agent gives `submit_request_for_owner` (the connector's, the agent tool server's): an `Ask` less the agent service's stamp, published loose
 * where the contract grows (`needs`, `doneSeenBy`, an option's marks, `plan`'s steps), so a new kind never changes the
 * tool's arguments; `submitOwnerRequest` checks the rest with `Ask`, and refuses what is not built yet. Or a withdrawal, or a keep.
 */
export const OwnerRequestSubmission = Ask.omit({ agent: true })
  .partial()
  .extend({
    doneSeenBy: z.string().optional(),
    gathered: z.looseObject({}).optional(),
    keep: Keep.shape.keep.optional(),
    needs: z.array(z.looseObject({ kind: z.string() })).optional(),
    options: z
      .array(z.looseObject({ id: Option.shape.id, label: z.string() }))
      .optional(),
    plan: z.array(z.looseObject({})).optional(),
    why: Withdrawal.shape.why
      .optional()
      .describe("With `withdraw` or `keep`: why"),
    withdraw: Withdrawal.shape.withdraw.optional(),
  });
