// Each kind of check (`owner-request-model.ts`): its group, and for Life's own guesses their title, context and options. An option's
// label is his app's button, a few words for him, and what his answer must carry is `takes`: a model answering for him
// (`answer_request_for_owner`, `host/http/tools/owner-request-tools.ts`) picks an option by its label.

import type { z } from "zod";

import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { VisualBody } from "../../wire/answer-blocks";
import type { AnswerIcon, OptionRole } from "../../wire/answer-icon";
import type { LifeIconKey } from "../../wire/life-icons";
import type { PluginCard } from "../../wire/plugin-card";
import type {
  ComputerHandoffSummary,
  DesktopSurface,
} from "../asks/computer-handoff";
import type { StoredDraft } from "../asks/draft";
import type { needsShownOf } from "../asks/needs";
import type { ShownReviewFile } from "../asks/review-files";
import type { HOW_ASKED, HowAsked } from "../asks/what-waits";
import type { Party } from "../identity/party";
import type { AgentHold } from "../matters/held-matters";
import type { LifeLinkKind } from "../refs/refs";
import type { PlanStep } from "./request-submission";
import type {
  doneSeenShownOf,
  SendFailed,
  SubmittedRequestForOwner,
} from "./submitted-request-events";

/**
 * One answer he can give: its id, as `answer_request_for_owner` takes it; its label, his button's words; whether it acts outside
 * Life, sending, paying, booking, deleting or changing something (`outgoing`), closes the card's step or matter in
 * Life (`ends`, a request's), or makes Life look for the step done (`looks`, a request's); and what his answer must carry besides it (`takes`): who it is as
 * `person` (`person:<id>`), someone known as `person` or a new person's `name` (a voice's, or someone he adds to his
 * directory), his words as `note`; null: nothing.
 */
/** What tapping a closing option (`ends`, `your move` done/drop, `ending` outdated) closes in Life, computed from the same closure logic as `answer-result.ts` and bound into `cardVersion`. */
export interface AnswerClosure {
  /** Whether the tap marks the closed items done or drops them (removing linked to-dos instead of ticking them). */
  action: "done" | "drop";
  /** The matter affected, when on a matter; null when an agent's card closes a lone owner step. */
  matter: { id: string; name: string } | null;
  /** Whether the whole matter closes, stays open with other open steps, or no matter is involved. */
  matterOutcome: "closes_matter" | "keeps_matter_open" | "no_matter";
  /** Open steps remaining on the matter after this closure (0 when `closes_matter` or `no_matter`). */
  remainingSteps: number;
  /** The open steps that will be closed (in ref order). */
  steps: { kind: string; ref: string; text: string }[];
  /** Linked to-do items (`kind === "todo_item"`) that will be ticked (`done`) or removed (`drop`). */
  todoItems: { ref: string; text: string }[];
}

export interface OwnerAnswerOption {
  adds?: true;
  /** Persisted return time for `not-yet` / `later` options when known (strictly before any future deadline; never a fixed fallback). */
  askAgainAt?: string;
  /** Pre-tap closure effect computed from live open steps and bound into `cardVersion`. */
  closes?: AnswerClosure;
  ends?: "matter" | "step";
  /** Its answer icon, as `answerIconOf` works it out on the way out (`requestsForOwnerOf`); on Life's own cards, Life's pick where no mark decides it. */
  icon?: AnswerIcon;
  id: string;
  label: string;
  looks?: true;
  outgoing?: true;
  /** Whether this option is an asker's plain no (`isPlainNoOf`: a drop icon its asker set, never its id, never put-off or Life's `"no-reply"` role), emitted on every submitted request card so clients never guess from ids. */
  plainNo?: true;
  /** Whether his pick needs the card's `reviewFiles` seen first (`requiresProofReviewOf`), on every option of a card that has some. His apps count a missing mark as true. */
  requiresProofReview?: boolean;
  /** What the option is to his app (`optionRoleOf`), set on the way out. */
  role?: OptionRole;
  runs?: true;
  /** Opens his computer's screen on his phone and answers nothing. */
  showsComputer?: true;
  /** Optional normalized screen bounds (`0..1`) to frame when opening `showsComputer`. */
  computerFocus?: {
    height: number;
    width: number;
    x: number;
    y: number;
  };
  /** An admin card's "Run once": his iPhone answers it with Face ID (`POST /admin/run`), never a tap of his. */
  pays?: true;
  purchaseReport?: import("../asks/purchase").PurchaseReport;
  runsAdmin?: true;
  /** A sign-in card's one option his phone's sign-in form answers (`signInByHisWord`), never a tap of his. */
  signsIn?: true;
  takes: "note" | "person" | "person or name" | null;
  /** A draft's Discard (`role: "discard"`): nothing is sent, the reply stays owed, and Life asks the same draft again only once a source changes or he asks. */
  discards?: true;
  /** Internal to `ask_owner_to_unlock_host`'s card, beside `verifiesOwner`: his iPhone app unlocks his computer (Face ID-signed grant) before answering. */
  unlocksHost?: true;
  /** Internal to `request_owner_face_id`'s card: his paired phone or Mac app checks his identity before answering with `ownerVerified: true`. */
  verifiesOwner?: true;
}

/** One sentence as it was said: who (null: not known), to whom (the chat or thread), on which channel, when (a day or an instant), and its words, verbatim. */
export interface Said {
  at: string | null;
  by: string | null;
  channel: string | null;
  text: string;
  to: string | null;
}

/** Each kind of Life's guesses: what it is trying to do (its title), why it asks (its context), and what he can answer, its guess first (`answerRequestForOwner` writes it). */
export const LIFE_OWNER_REQUESTS = {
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
      {
        ends: "matter",
        icon: "done",
        id: "outdated",
        label: "Yes, done",
        takes: null,
      },
      { id: "false", label: "Not yet", takes: null },
    ],
    title: "Close what is done",
  },
  // Something broken that needs him, from code's fixed list (`fix-owner-requests.ts`); each fix offers its own of these.
  fix: {
    context: null,
    options: [
      { icon: "done", id: "raise", label: "Raise it", takes: null },
      {
        id: "show-on-computer",
        label: "Show on my computer",
        looks: true,
        takes: null,
      },
      {
        icon: "done",
        id: "run-check",
        label: "Check Messages again",
        looks: true,
        takes: null,
      },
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
    // The five it offers; "Yes" only when a guess is in use, and what the voice sounds like first when Life hears TV or a stranger (`voiceConfirmationsOf`).
    options: [
      { icon: "done", id: "is-them", label: "Yes", takes: null },
      {
        icon: "person",
        id: "this-is",
        label: "Someone else…",
        takes: "person or name",
      },
      { id: "not-anyone-i-know", label: "A stranger", takes: null },
      { id: "media", label: "TV or video", takes: null },
      { id: "different-people", label: "Different people", takes: null },
      {
        icon: "hide",
        id: "not-relevant",
        label: "Don't ask again",
        takes: null,
      },
    ],
    title: "Name a voice",
  },
  // A matter's step that is his, on a card titled by its step: Mark step done and Drop end that step alone, and the matter's
  // next step of his is asked next; the last one ends the matter (his word, 4 Dec 2026). "Hand over" only while an agent
  // could take it (`owner-request-model.ts` drops it otherwise).
  "your move": {
    context: "Still yours to do? Life sees no sign it is done.",
    options: [
      { ends: "step", id: "done", label: "Mark step done", takes: null },
      { icon: "agent", id: "start", label: "Hand over", takes: null },
      { id: "not-yet", label: "Not yet", takes: null },
      { ends: "step", icon: "drop", id: "drop", label: "Drop", takes: null },
    ],
    title: "Action needed from you",
  },
} as const satisfies Record<
  Exclude<RequestForOwnerGroup, "agent question">,
  { context: string | null; options: OwnerAnswerOption[]; title: string }
>;

export type RequestForOwnerKind =
  | "agent question"
  | "ending"
  | "fix"
  | "person"
  | "voice"
  | "your move";
/** A matter as a card names it: its id, its name, and `important` when he marked it. */
export interface RequestMatterSummary {
  id: string;
  important?: true;
  name: string;
  /** The one person or organization the matter is with (`onlyPartyOf`), on a card's own `matter` alone; absent when it is with several, no one, or someone Life only guesses. */
  onlyParty?: Party;
}

/**
 * One thing waiting on his word, the same shape for every kind: Life's guesses and agents' requests for the owner alike. A field
 * a kind has nothing for is null or empty. Only open checks exist: his answer and what came of it are kept by each
 * kind's own store (`agentQuestionsNow`, the fact-check answers, the corrections).
 */
export interface RequestForOwner {
  /** The names and handles the question is about, as his answer takes them (`nameOrHandle`); none but a person's. */
  about: string[];
  /** The registered agent that asked a request (the agent service's `agt_…`, `SubmittedRequestForOwner.agent`), which tells apart the agents asking as `agent_service`; null for every other check. */
  agent?: string | null;
  /** Persisted return time when Life should ask again on Later or Not yet (strictly before any future deadline; null/absent when none is stored). */
  askAgainAt?: string | null;
  /** Who asks: `life` for Life's own guesses, else the agent's pairing or `agent_service`. */
  asker: string;
  /** When it was asked; null for Life's guesses (worked out when read). */
  at: string | null;
  /** The newest message that stopped a send of its draft (`blockedByOf`): his next Send goes after it; null or absent when none did. */
  blockedBy?: { at: string; by: string; text: string } | null;
  /** Digest of the card's act-read fields (`cardVersionOf`): clients send it back on acting answers and `edit` so an answer never acts on a card that changed underneath. */
  cardVersion: string;
  /** The spans of recording a card plays (`audio` is what the app plays from the voice server): a voice's, newest first as the voice server gives them, or a spoken name's one clip of its sentence (`owner-request-sentences.ts`); none for every other kind. */
  clips: {
    at: string | null;
    audio: { end: number; jobId: string; start: number } | null;
    /** Immediately preceding visible turn in the same conversation (`by` uses the same shape as `Said.by`), omitted when none, media/TV, or deleted. */
    before?: { by?: string | null; text: string } | null;
    /** A voice's clip: the conversation it was heard in, the episode's title (`conversationOf`); null when the night has not read it yet; absent on every other kind. */
    conversation?: string | null;
    text: string;
    until: string | null;
    /** Voice recording + speaker label key (`<jobId> <speakerLabel>`) for excluding outlier clips when answering a mixed voice card. */
    voiceKey?: string;
    /** Its words as the voice server times them (`TimedWords`): [start, end, length] each, in ms from the clip's start and UTF-16 units of `text` with the spacing before it, for lighting them while it plays. */
    words: number[][];
  }[];
  /** Active desktop handoff for this card (put in Life's menu bar on his computer, with acknowledgement state); absent when none is active. */
  computerHandoff?: ComputerHandoffSummary;
  /** The guess about who a request's draft goes to, when Life only guesses who that is: asked beside it, answered on its own; none for every other check. */
  confirm: RequestForOwner[];
  /** A Contacts card's own name and handles, from the one `ContactNow`; null for every other kind. Never a network identity (a card has no chat). */
  contactsCard?: { handles: string[]; name: string } | null;
  /** Why it asks, what was tried, what it rests on: folded on his card, in Markdown. An agent's words, or Life's own for its guesses, with the words a guess rests on quoted (`requestsForOwnerOf`). */
  context: string | null;
  /** A voice's: in how many conversations the voice server heard it ("Heard Tue at 14:20 · 3 times"); absent on every other kind. */
  conversations?: number;
  /** By when he answers; null: no deadline. */
  deadline: string | null;
  /** Where Life shows a computer handoff on the owner's desktop (`menu-bar` on macOS, `tray` on Windows); present on cards with a `show-on-computer` option or active `computerHandoff`. */
  desktopSurface?: DesktopSurface;
  /** Life's outcome on a request whose step it looks for (`doneSeenBy`): while the card is open, a look that found nothing (`not_found`) or one payment it puts to him (`maybe`), with Life's words; absent on every other kind or when it never looked. */
  doneSeen?: ReturnType<typeof doneSeenShownOf>;
  /** How Life sees a request's step done now (`doneSeenByOf`): `payment`, `access` (its Mac steps), or `tap` (only his word); absent on every other kind. */
  doneSeenBy?: "access" | "payment" | "tap";
  /** The exact message he approves (to whom, on which channel, its text), shown in full; null: none. */
  draft: StoredDraft | null;
  /** On a plan card: what its plan was gathered from, one line (the source chip), which opens its `context`; null on a request with none; absent on every other kind. */
  gathered?: { text: string } | null;
  /** A your move's matter's goal, the one his Start hands the agent; null for every other kind. */
  goal: string | null;
  group: RequestForOwnerGroup;
  /** A draft card's chat as his card heads it (`draftHeadOf`): its network and its name; absent on every other check. */
  head?: { name: string; network: string } | null;
  /** Its own icon's key (Life's pick, `withIconPicks`): what it is about at a glance, before its matter's. */
  icon?: LifeIconKey;
  /** An agent's card the gate read as high stakes (its `delivered` line's readings): first among cards of the same deadline; absent on every other. */
  importance?: "high";
  /** Whether a request is a plan card: it gives `plan`, its steps; absent on every other kind. */
  isPlan?: boolean;
  kind: RequestForOwnerKind;
  /** The `life:` links of its `context`, each with its kind (`lifeLinksOf`): worked out when read, never stored. */
  lifeLinks: { kind: LifeLinkKind; ref: string }[];
  /** Who it may be, as parties (`partyOf`): a voice's likely people, a Contacts card's candidates, the people who go by a name; none for other kinds. The card is about each of them (`partiesOf`). */
  likelyPeople: Party[];
  /** Where to look, as asked (a registered agent's: the session it asked from first; what "Open in" opens is `session`). */
  links: string[];
  /** The matter it belongs to: the one holding its `subject`, else its `ref` (`matterFinderOf`), closed ones too (an ending check is about a matter that reads probably done), `important` when he marked it; null: none. */
  matter: RequestMatterSummary | null;
  /** What he needs in hand to do a request's step (or a fix's: a sign-in's PIN), each with Life's `line` of it, in the order to show them; absent on every other kind. */
  needs?: ReturnType<typeof needsShownOf>;
  /** A request whose draft his last answer did not send (nothing went): when, why, and whether the same tap could work again; null: none. */
  notSent: {
    automationTarget?: SendFailed["automationTarget"];
    /** The account that refused this draft, for its own sign-in step. */
    googleAddress?: string;
    at: string;
    canRetry: boolean;
    reason: string;
    /** The message that refused the send ("someone wrote since"): when, by whom, its words; null for any other refusal. */
    wrote: { at: string; by: string; text: string } | null;
  } | null;
  /** Every open matter it rides on, by name and id (`ridesOn.matterIds`). */
  onMatters: RequestMatterSummary[];
  /** The option the agent takes when he does not answer; null: none is taken (Life keeps using its guess, never writing it). */
  onSilence: string | null;
  /** What he can answer (`OwnerAnswerOption`: his button's label and what his answer takes); with two or more, the first is the one recommended (Life: its guess). Besides them he can always answer in his own words (a request's `note`). */
  options: OwnerAnswerOption[];
  /** A plan card's steps, in order (`PlanStep`); null on a request with none (an older plan card: its plan is in `context`); absent on every other kind. */
  plan?: z.infer<typeof PlanStep>[] | null;
  /** A plugin's approval card: what it shows of the plugin (glossary "plugin card"); absent on every other card. */
  plugin?: PluginCard;
  /** What he decides, in one sentence (a guess's worded by a template, no model). */
  question: string;
  /** What his answer acts on: a request's id, an observation id (ending), a person ref (a guessed person, a card), or `name:<nameKey>` (a name not placed). */
  ref: string;
  /** A request asked after another agent's card held its draft's chat for `CONTEST_WAIT`: that older card's id ("Replaces an older draft"; his Send withdraws it); null: none. Absent on every other kind. */
  replaces?: string | null;
  /** Private review/proof files (images or PDFs) bound to this request revision for inspection before deciding; absent when none. */
  reviewFiles?: ShownReviewFile[];
  /** What uses it today, counted from what is stored. */
  ridesOn: {
    /** The ids of those matters (`matters` counts them): `requestsOnMatterOf` finds a matter's checks by them. */
    matterIds: string[];
    // ponytail: remove `matters` once the phone build that reads `matterIds` ships; installed builds need it to decode.
    matters: number;
    observations: number;
    pages: number;
  };
  /** The sentence the ask is about, as said: a name's own line (verbatim), a guessed person's message its guess rests on, the open step of an ending; null for every other kind. */
  said: Said | null;
  /** While approved and waiting for its scheduled send time (`state === "scheduled"`): the instant code will send it. */
  scheduledFor?: string;
  /** On an open card while still ahead: the future instant the asker proposed to send its draft. */
  sendAt?: string;
  /** A request's session, what its "Open in" opens: a registered agent's card, its holder's session now (host's `requestHoldersOf`), never a link it was asked with; any other ask, its first link; absent when none, and on every other kind. */
  session?: string;
  /** What follows the open step an ending check asks about, "since then": what makes Life think it is done, with who said it and when; null for every other kind. */
  since: Said | null;
  /** What in his life it belongs to, when not `ref` itself: a matter step, `project:<id>`, `area:<id>`; for a voice, the person the voice server suggests; null: none. */
  subject: string | null;
  /** A guessed person's suggestions for "Someone else…": the people its matter is with, offered first; never who the card is about. Absent on other kinds. */
  suggestedPeople?: Party[];
  /** What it is trying to do, in one line. */
  title: string;
  /** Optional bespoke HTML/CSS/SVG/local-JS visual (`fetch("ask/visual")`) shown in place of `context` when seeing beats reading it; null when absent. */
  visual?: VisualBody | null;
  /** A voice's: the people the voice naming guessed (known today), each with why, code's words (`whyOf`), null for a guess made before it; absent on every other kind. */
  voiceGuesses?: { person: Party; why: string | null }[];
  /** A your move card's: how its matter's gate lets it ask; never on the wire; absent on every other kind. */
  [HOW_ASKED]?: HowAsked;
}

/** Open cards by id, each as its holder's: the agent and its session now, if any. */
export type RequestHoldersById = Readonly<
  Record<string, { agent: string; session?: string }>
>;

/** What registered agents hold, as the open requests read it from the agent service: a cheap stamp for the key (host's `heldStampOf`), and the facts (`heldByAgents`), read only when the list is read again; null facts when the agent service can't be read then. */
export interface HeldRead {
  /** Each of the open `requestsForOwner` a registered agent asked, as its holder's, with that agent's session now (host's `requestHoldersOf`): given the one list the open requests read, so a card asked meanwhile is never shown without it. */
  cardHolders?: (
    requestsForOwner: readonly SubmittedRequestForOwner[]
  ) => RequestHoldersById;
  read: () => readonly AgentHold[] | null;
  stamp: string;
}

export { backfillOpenAskVisuals } from "./ask-visual-backfill";
export { wroteSince } from "./draft-send";
export { actUndoRefusalOf, unsendDraft, unsendLineOf } from "./draft-unsend";
export { draftVisibilityOf, isShownTo } from "./draft-visibility";
export type { BrokenSetup, SignIn } from "./fix-owner-requests";
export { fixesNow } from "./fix-owner-requests";
export { readCardActs } from "./owner-request-actions";
export type { AddEventByHisWord } from "./owner-request-add";
export {
  RECIPIENT_RULE,
  readAskPage,
  readRequestRules,
} from "./owner-request-pages";
export { askedOrRecentMailWarningOf } from "./owner-request-preview";
export type { CardActRow } from "./owner-request-store";
export {
  readDeliveredLinesSince,
  readSubmittedRequestEventsSinceSeq,
} from "./owner-request-store";
export { slipRefOf } from "./payment-slip";
export { SEND_FILES_DIR, sweepSendFiles } from "./send-files";
export {
  isSignedInBy,
  signInRefusalFor,
  signInRefusalsOf,
  signInRefusalWordsOf,
} from "./sign-in-refusals";
export {
  lapsedAtOf,
  lapsedBetween,
  settledAtOf,
  settledBetween,
} from "./submitted-request-windows";

export { resolveDraft } from "./draft-ask";
export {
  draftPersonOf,
  isDraftRecipientGuessOf,
  resolveStandingChatTarget,
} from "./draft-ask-parts";
