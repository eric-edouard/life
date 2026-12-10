// Each kind of check (`decisions.ts`): its group, and for Life's own guesses their title, context and options. An option's
// label is his app's button, a few words for him, and what his answer must carry is `takes`: a model answering for him
// (`answer_decision`, `host/http/tools/decision-tools.ts`) picks an option by its label.

import { z } from "zod";
import { digest } from "../../core/hash";
import type { DecisionGroup } from "../../core/names";
import { isoDateTime } from "../../records/fields";
import type { AnswerIcon } from "../../wire/answer-icon";
import type { LifeIconKey } from "../../wire/life-icons";
import type { StoredDraft } from "../asks/draft";
import type { needsShownOf } from "../asks/needs";
import type { Party } from "../identity/party";
import type { AgentHold } from "../matters/held-matters";
import type { HOW_ASKED, HowAsked } from "../reads/opening-part";
import type { RefKind } from "../refs/refs";
import type { AgentQuestion, doneSeenShownOf } from "./agent-question-lines";
import type { PlanStep } from "./decision-request";

/**
 * One answer he can give: its id, as `answer_decision` takes it; its label, his button's words; whether it acts outside
 * Life, sending, paying, booking, deleting or changing something (`outgoing`), closes the card's step or matter in
 * Life (`ends`, a decision's), or makes Life look for the step done (`looks`, a decision's); and what his answer must carry besides it (`takes`): who it is as
 * `person` (`person:<id>`), someone known as `person` or a new person's `name` (a voice's, or someone he adds to his
 * directory), his words as `note`; null: nothing.
 */
export interface DecisionOption {
  adds?: true;
  ends?: "matter" | "step";
  /** Its answer icon, as `answerIconOf` works it out on the way out (`decisionsOf`); on Life's own cards, Life's pick where no mark decides it. */
  icon?: AnswerIcon;
  id: string;
  label: string;
  looks?: true;
  outgoing?: true;
  /** What the option is to his app (`optionRoleOf`), set on the way out. */
  role?: OptionRole;
  runs?: true;
  takes: "note" | "person" | "person or name" | null;
}

/** One sentence as it was said: who (null: not known), to whom (the chat or thread), on which channel, when (a day or an instant), and its words, verbatim. */
export interface Said {
  at: string | null;
  by: string | null;
  channel: string | null;
  text: string;
  to: string | null;
}

/** Each kind of Life's guesses: what it is trying to do (its title), why it asks (its context), and what he can answer, its guess first (`answerDecision` writes it). */
export const LIFE_DECISIONS = {
  // His Yes adds the person to the organization in his directory, with the role the question shows; his No is never asked again.
  "at organization": {
    context: null,
    options: [
      { icon: "done", id: "yes", label: "Yes", takes: null },
      { icon: "no", id: "not-at-organization", label: "No", takes: null },
    ],
    title: "Link someone to an organization",
  },
  "contacts card": {
    context: null,
    options: [
      {
        icon: "person",
        id: "same-person",
        label: "Someone else…",
        takes: "person or name",
      },
    ],
    title: "Place a Contacts card",
  },
  ending: {
    context: "A later step seems to show it done.",
    options: [
      { icon: "done", id: "outdated", label: "Yes, done", takes: null },
      { icon: "later", id: "false", label: "Not yet", takes: null },
    ],
    title: "Close what is done",
  },
  // Something broken that needs him, from code's fixed list (`fix-decisions.ts`); each fix offers its own of these.
  fix: {
    context: null,
    options: [
      { icon: "done", id: "raise", label: "Raise it", takes: null },
      { id: "mac", label: "At my Mac", looks: true, takes: null },
      { icon: "no", id: "keep", label: "Keep it", takes: null },
      { icon: "later", id: "later", label: "Later", takes: null },
    ],
    title: "Fix",
  },
  "guessed person": {
    context: null,
    options: [
      { icon: "done", id: "this-is", label: "Yes", takes: null },
      {
        icon: "person",
        id: "same-person",
        label: "Someone else…",
        takes: "person or name",
      },
      { icon: "hide", id: "not-relevant", label: "I don't care", takes: null },
    ],
    title: "Know who someone is",
  },
  name: {
    context: null,
    // "Organization" takes nothing more: his `name` for it (default the card's) and his `note` (what it is to him) are optional.
    options: [
      {
        icon: "person",
        id: "this-is",
        label: "Someone else…",
        takes: "person or name",
      },
      {
        icon: "organization",
        id: "organization",
        label: "Organization",
        takes: null,
      },
      { icon: "hide", id: "not-relevant", label: "I don't care", takes: null },
    ],
    title: "Place a name",
  },
  "new matter": {
    context: "Nothing blocks its next step: an agent could move it now.",
    options: [
      { icon: "agent", id: "start", label: "Start an agent", takes: null },
      { icon: "no", id: "dismiss", label: "No agent", takes: null },
    ],
    title: "Life found a new matter",
  },
  "same person": {
    context: "They go by the same whole name; nothing Life holds joins them.",
    options: [
      { icon: "link", id: "same-person", label: "Same person", takes: null },
      {
        icon: "people",
        id: "not-this-person",
        label: "Different",
        takes: null,
      },
    ],
    title: "Join one person",
  },
  voice: {
    context:
      "Heard in conversations: who it is goes to every turn of this voice.",
    // The four it offers; "Yes" only when a guess is in use. `not-anyone-i-know` stays an accepted writer only (`answer-decision.ts`: installed builds send it).
    options: [
      { icon: "done", id: "is-them", label: "Yes", takes: null },
      {
        icon: "person",
        id: "this-is",
        label: "Someone else…",
        takes: "person or name",
      },
      { id: "media", label: "TV, video or music", takes: null },
      {
        icon: "hide",
        id: "not-relevant",
        label: "Background voice",
        takes: null,
      },
    ],
    title: "Name a voice",
  },
  // A matter's step that is his, on a card titled by its step: Mark as done and Drop end that step alone, and the matter's
  // next step of his is asked next; the last one ends the matter (his word, 4 Dec 2026). "Hand over" only while an agent
  // could take it (`decisions.ts` drops it otherwise).
  "your move": {
    context: "Still yours to do? Life sees no sign it is done.",
    options: [
      { ends: "step", id: "done", label: "Mark as done", takes: null },
      { icon: "agent", id: "start", label: "Hand over", takes: null },
      { icon: "later", id: "not-now", label: "Not now", takes: null },
      { ends: "step", icon: "drop", id: "drop", label: "Drop", takes: null },
    ],
    title: "Your move",
  },
} as const satisfies Record<
  Exclude<DecisionGroup, "agent question">,
  { context: string | null; options: DecisionOption[]; title: string }
>;

export type DecisionKind =
  | "agent question"
  | "ending"
  | "fix"
  | "new matter"
  | "person"
  | "voice"
  | "your move";
/** A matter as a card names it: its id, its name, and `important` when he marked it. */
export interface DecisionMatter {
  id: string;
  important?: true;
  name: string;
}

/**
 * One thing waiting on his word, the same shape for every kind: Life's guesses and agents' decisions alike. A field
 * a kind has nothing for is null or empty. Only open checks exist: his answer and what came of it are kept by each
 * kind's own store (`agentQuestionsNow`, the fact-check answers, the corrections).
 */
export interface Decision {
  /** The names and handles the question is about, as his answer takes them (`nameOrHandle`); none but a person's. */
  about: string[];
  /** The registered agent that asked a decision (the desk's `agt_…`, `AgentQuestion.agent`), which tells apart the agents asking as `desk`; null for every other check. */
  agent?: string | null;
  /** Who asks: `life` for Life's own guesses, else the agent's pairing or `desk`. */
  asker: string;
  /** When it was asked; null for Life's guesses (worked out when read). */
  at: string | null;
  /** His complaint on this card's cause at work with the caretaker (received, its assignment open, its event not dropped): the complaint (an ask id), since when, and the caretaker's own line when only this complaint is its work; absent: none. Such a card leaves his opening screen (`openingPartOf`). */
  beingFixed?: BeingFixed;
  /** Digest of the card's act-read fields (`cardVersionOf`): clients send it back on acting answers and `edit` so an answer never acts on a card that changed underneath. */
  cardVersion: string;
  /** The spans of recording a card plays (`audio` is what the app plays from the voice server): a voice's, newest first as the voice server gives them, or a spoken name's one clip of its sentence (`decision-sentences.ts`); none for every other kind. */
  clips: {
    at: string | null;
    audio: { end: number; jobId: string; start: number } | null;
    /** A voice's clip: the conversation it was heard in, the episode's title (`conversationOf`); null when the night has not read it yet; absent on every other kind. */
    conversation?: string | null;
    text: string;
    until: string | null;
    /** Its words as the voice server times them (`TimedWords`): [start, end, length] each, in ms from the clip's start and UTF-16 units of `text` with the spacing before it, for lighting them while it plays. */
    words: number[][];
  }[];
  /** The guess about who a decision's draft goes to, when Life only guesses who that is: asked beside it, answered on its own; none for every other check. */
  confirm: Decision[];
  /** A Contacts card's own name and handles, from the one `ContactNow`; null for every other kind. Never a network identity (a card has no chat). */
  contactsCard?: { handles: string[]; name: string } | null;
  /** Why it asks, what was tried, what it rests on: folded on his card, in Markdown. An agent's words, or Life's own for its guesses, with the words a guess rests on quoted (`decisionsOf`). */
  context: string | null;
  /** A voice's: in how many conversations the voice server heard it ("Heard Tue at 14:20 · 3 times"); absent on every other kind. */
  conversations?: number;
  /** By when he answers; null: no deadline. */
  deadline: string | null;
  /** Life's outcome on a decision whose step it looks for (`doneSeenBy`): while the card is open, a look that found nothing (`not_found`) or one payment it puts to him (`maybe`), with Life's words; absent on every other kind or when it never looked. */
  doneSeen?: ReturnType<typeof doneSeenShownOf>;
  /** How Life sees a decision's step done now (`doneSeenByOf`): `payment`, `access` (its Mac steps), or `tap` (only his word); absent on every other kind. */
  doneSeenBy?: "access" | "payment" | "tap";
  /** The exact message he approves (to whom, on which channel, its text), shown in full; null: none. */
  draft: StoredDraft | null;
  /** On a plan card: what its plan was gathered from, one line (the source chip), which opens its `context`; null on a decision with none; absent on every other kind. */
  gathered?: { text: string } | null;
  /** A new matter's goal, the one his Start hands the agent (the question words it too); null for every other kind. */
  goal: string | null;
  group: DecisionGroup;
  /** A draft card's chat as his card heads it (`draftHeadOf`): its network and its name; absent on every other check. */
  head?: { name: string; network: string } | null;
  /** Its own icon's key (Life's pick, `withIconPicks`): what it is about at a glance, before its matter's. */
  icon?: LifeIconKey;
  /** An agent's card the gate read as high stakes (its `delivered` line's readings): first among cards of the same deadline; absent on every other. */
  importance?: "high";
  /** Whether a decision is a plan card: it gives `plan`, its steps; absent on every other kind. */
  isPlan?: boolean;
  kind: DecisionKind;
  /** The `life:` links of its `context`, each with its kind (`lifeLinksOf`): worked out when read, never stored. */
  lifeLinks: { kind: RefKind; ref: string }[];
  /** Who it may be, as parties (`partyOf`): a voice's likely people, a Contacts card's candidates, the people who go by a name; none for other kinds. The card is about each of them (`partiesOf`). */
  likelyPeople: Party[];
  /** Where to look, as asked (a registered agent's: the session it asked from first; what "Open in" opens is `session`). */
  links: string[];
  /** The matter it belongs to: the one holding its `subject`, else its `ref` (`matterFinderOf`), closed ones too (an ending check is about a matter that reads probably done), `important` when he marked it; null: none. */
  matter: DecisionMatter | null;
  /** On Life's own cards only (none of an agent's, the caretaker's included): `cause`, what its guess rests on (`causeOf`), which shows his "Wrong…" (to Ask Life) and marks it being fixed; null on an agent's. */
  misread?: { cause: string } | null;
  /** What he needs in hand to do a decision's step (or a fix's: a sign-in's PIN), each with Life's `line` of it, in the order to show them; absent on every other kind. */
  needs?: ReturnType<typeof needsShownOf>;
  /** A decision whose draft his last answer did not send (nothing went): when, why, and whether the same tap could work again; null: none. */
  notSent: {
    at: string;
    canRetry: boolean;
    reason: string;
    /** The message that refused the send ("someone wrote since"): when, by whom, its words; null for any other refusal. */
    wrote: { at: string; by: string; text: string } | null;
  } | null;
  /** Every open matter it rides on, by name and id (`ridesOn.matterIds`). */
  onMatters: DecisionMatter[];
  /** The option the agent takes when he does not answer; null: none is taken (Life keeps using its guess, never writing it). */
  onSilence: string | null;
  /** What he can answer (`DecisionOption`: his button's label and what his answer takes); with two or more, the first is the one recommended (Life: its guess). Besides them he can always answer in his own words (a decision's `note`; on Life's own cards, his complaint, `misread`). */
  options: DecisionOption[];
  /** A plan card's steps, in order (`PlanStep`); null on a decision with none (an older plan card: its plan is in `context`); absent on every other kind. */
  plan?: z.infer<typeof PlanStep>[] | null;
  /** What he decides, in one sentence (a guess's worded by a template, no model). */
  question: string;
  /** What his answer acts on: a decision's id, an observation id (ending), a person ref (a guessed person, a card), or `name:<nameKey>` (a name not placed). */
  ref: string;
  /** A decision asked after another agent's card held its draft's chat for `CONTEST_WAIT`: that older card's id ("Replaces an older draft"; his Send withdraws it); null: none. Absent on every other kind. */
  replaces?: string | null;
  /** What uses it today, counted from what is stored. */
  ridesOn: {
    /** The ids of those matters (`matters` counts them): `decisionsOnMatterOf` finds a matter's checks by them. */
    matterIds: string[];
    // ponytail: remove `matters` once the phone build that reads `matterIds` ships; installed builds need it to decode.
    matters: number;
    observations: number;
    pages: number;
  };
  /** The sentence the ask is about, as said: a name's own line (verbatim), a guessed person's message its guess rests on, the open step of an ending, the step a new matter began with; null for every other kind. */
  said: Said | null;
  /** A decision's session, what its "Open in" opens: a registered agent's card, its holder's session now (host's `decisionHoldersOf`), never a link it was asked with; any other ask, its first link; absent when none, and on every other kind. */
  session?: string;
  /** What follows the open step an ending check asks about, "since then": what makes Life think it is done, with who said it and when; null for every other kind. */
  since: Said | null;
  /** What in his life it belongs to, when not `ref` itself: a matter step, `project:<id>`, `area:<id>`; for a voice, the person the voice server suggests; null: none. */
  subject: string | null;
  /** A guessed person's suggestions for "Someone else…": the people its matter is with, offered first; never who the card is about. Absent on other kinds. */
  suggestedPeople?: Party[];
  /** What it is trying to do, in one line. */
  title: string;
  /** A voice's: the people the voice naming guessed (known today), each with why, code's words (`whyOf`), null for a guess made before it; absent on every other kind. */
  voiceGuesses?: { person: Party; why: string | null }[];
  /** A your move card's: whether it blocks him and whether it is on its matter's page only (`askOfStep`); never on the wire; absent on every other kind. */
  [HOW_ASKED]?: HowAsked;
}

/** A card whose cause his complaint is at work on (`Decision.beingFixed`). */
export interface BeingFixed {
  ask: string;
  /** The caretaker's open card's `context`, beside its question (`line`); null with no card. */
  context: string | null;
  /** The caretaker's open card's question on that complaint's assignment; null with none (the plain "fixing this"). */
  line: string | null;
  since: string;
}

/** Open cards by id, each as its holder's: the agent and its session now, if any. */
export type DecisionHolders = Readonly<
  Record<string, { agent: string; session?: string }>
>;

/** What registered agents hold, as the inbox reads it from the desk: a cheap stamp for the key (host's `heldStampOf`), and the facts (`heldByAgents`), read only when the list is read again; null facts when the desk can't be read then. And his complaints the caretaker holds (host's `complaintsAtWork`: a few rows, in the stamp), as cards show them over the decisions read (host's `beingFixedOf`). */
export interface HeldRead {
  /** Each of the open `decisions` a registered agent asked, as its holder's, with that agent's session now (host's `decisionHoldersOf`): given the one list the inbox reads, so a card asked meanwhile is never shown without it. */
  cardHolders?: (decisions: readonly AgentQuestion[]) => DecisionHolders;
  complaints?: (decisions: readonly AgentQuestion[]) => readonly BeingFixed[];
  read: () => readonly AgentHold[] | null;
  stamp: string;
}

/** Format of `Decision.cardVersion`: 16 lowercase hex chars from SHA-256 (`cardVersionOf`). */
export const CARD_VERSION = /^[0-9a-f]{16}$/;

/**
 * Refusal when the card's `cardVersion` changed between read and answer/edit (single stale refusal, read by MCP
 * `host/http/mcp.ts` -> Kit `MCPClient.swift` `MCPError.refused` -> `LifeStore+Actions.swift` which shows it and calls
 * `refreshItems()`, and by CLI `host/command.ts`).
 */
export const STALE_DECISION =
  "Not done: this card changed since you saw it; read it again.";
/** `STALE_DECISION`'s words, as `cardMoved` carries them (kind `card_moved`). */
export const STALE_WORDS = STALE_DECISION.slice("Not done: ".length);

/** Shared Zod fields for `answer_decision` (MCP) and `bun life memory answer-decision` (CLI). */
export const AnswerDecisionFields = {
  cardVersion: z
    .string()
    .regex(CARD_VERSION, "a 16-hex cardVersion")
    .optional()
    .describe(
      "The `cardVersion` of the card you read (required for acting answers and `edit`; omitted for `later`, `revise`, `undo`, `rate`)."
    ),
  name: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "A new person's (or organization's) name, where the option takes a name"
    ),
  note: z.string().min(1).max(4000).optional(),
  options: z.array(z.string()).default([]),
  person: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("person:<id>, or a name Life knows"),
  until: isoDateTime
    .optional()
    .describe("With `later`: his own time, in the future"),
};

/** Whether `options` is a Later pick (`later` on any card, or `not-now` on a `your move` card), which needs no `cardVersion`. */
export const isLaterOptions = (
  options: readonly string[],
  group?: DecisionGroup
) =>
  options.length === 1 &&
  (options[0] === "later" ||
    ((group === undefined || group === "your move") &&
      options[0] === "not-now"));

/** What an option is to his app, so it reads no id or label (`option role`, docs/glossary.md). */
export type OptionRole =
  | "decline"
  | "later"
  | "organization"
  | "put-off"
  | "send"
  | "start";

const PUT_OFF_IDS = new Set(["not-now", "wait"]);
const PUT_OFF_LABELS = new Set(["Later", "Not now", "Not yet"]);

/** The one rule for an option's role on the wire: a plan's start or decline, the start of a new matter or a your move, a name card's organization, the Later pick (`isLaterOptions` on his app's side), any other put-off (by icon, id or label), a send. Pure. */
export const optionRoleOf = (
  card: { group?: DecisionGroup | null; plan?: unknown },
  o: { icon?: AnswerIcon; id: string; label: string; outgoing?: true }
): OptionRole | undefined => {
  if (card.plan && (o.id === "start" || o.id === "decline")) {
    return o.id;
  }
  if (
    o.id === "start" &&
    (card.group === "new matter" || card.group === "your move")
  ) {
    return "start";
  }
  if (card.group === "name" && o.id === "organization") {
    return "organization";
  }
  if (o.id === "later" || (card.group === "your move" && o.id === "not-now")) {
    return "later";
  }
  if (
    o.icon === "later" ||
    PUT_OFF_IDS.has(o.id) ||
    PUT_OFF_LABELS.has(o.label)
  ) {
    return "put-off";
  }
  return o.outgoing ? "send" : undefined;
};

/** Shared Zod input parser for acting answers (CLI `answer-decision` and direct callers); `answerDecision` enforces `cardVersion` at runtime. */
export const AnswerDecisionInput = z.object(AnswerDecisionFields).strict();

/** Act-only inputs outside `Decision`'s own fields that an acting answer reads (`cardVersionOf`). */
export interface CardVersionAct {
  /** For `fix:budget/*`: the current monthly budget cap that `raise` doubles. */
  budgetMonthly?: number;
  /** For `ends: "matter"` or `your move`: open step refs that closing would end. */
  closingSteps?: readonly string[];
  /** For `agent question` with `doneSeen`: `{ eventId, state }` of the payment/access look. */
  doneSeen?: { eventId?: string; state: string };
  /** For `ending`: the closing ref basis (`closingRefs[0].ref`). */
  endingBasis?: string;
}

/** Canonical key-sorted value for stable hashing independent of property order. */
const canonicalOf = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalOf);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
        .map(([k, v]) => [k, canonicalOf(v)])
    );
  }
  return value;
};

/** Send-relevant payload of a draft: every field on `StoredDraft` minus display-only fields (`people`, `quoted`, `recent`, `styleDigest`, `translation`, `translations`). */
const draftVersionPayloadOf = ({
  people: _people,
  quoted: _quoted,
  recent: _recent,
  styleDigest: _styleDigest,
  translation: _translation,
  translations: _translations,
  ...sent
}: StoredDraft) => canonicalOf(sent);

/**
 * Deterministic version token of a card's act-read fields alone (never read-time fields like `title`, `context`,
 * `said`, `since`, `likelyPeople`, `needs`, `matter`, `onMatters`, or `draft.recent`). An unchanged card read at two
 * different times yields the same `cardVersion`.
 */
export function cardVersionOf(
  d: Pick<
    Decision,
    "about" | "draft" | "goal" | "group" | "options" | "ref" | "subject"
  >,
  act: CardVersionAct = {}
): string {
  return digest(
    "sha256",
    JSON.stringify({
      about: d.about,
      ...(act.budgetMonthly === undefined
        ? {}
        : { budgetMonthly: act.budgetMonthly }),
      ...(act.closingSteps === undefined
        ? {}
        : { closingSteps: [...act.closingSteps].sort() }),
      ...(act.doneSeen ? { doneSeen: act.doneSeen } : {}),
      draft: d.draft ? draftVersionPayloadOf(d.draft) : null,
      ...(act.endingBasis === undefined
        ? {}
        : { endingBasis: act.endingBasis }),
      goal: d.goal,
      group: d.group,
      options: d.options.map((o) => ({
        ...(o.adds ? { adds: true } : {}),
        ...(o.ends ? { ends: o.ends } : {}),
        id: o.id,
        ...(o.looks ? { looks: true } : {}),
        ...(o.outgoing ? { outgoing: true } : {}),
        ...(o.runs ? { runs: true } : {}),
      })),
      ref: d.ref,
      subject: d.subject,
    }),
    16
  );
}
