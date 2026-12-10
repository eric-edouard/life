import { z } from "zod";
import { HOUR } from "../../core/clock";
import { SourceName } from "../../core/source-name";
import { briefText, readOwnerName } from "../../models/prompt-parts";
import { ContextMarkdown, isoDateTime } from "../../records/fields";
import {
  ANSWER_ICONS,
  AnswerIcon,
  isLifeActIcon,
  LIFE_ACT_ICONS,
} from "../../wire/answer-icon";
import { MessageDraft, oneLine } from "../asks/draft";
import { NEED_KINDS, NEED_KINDS_LINE, Need, needPageOf } from "../asks/needs";

// What an asker gives for a card (`requestDecision`, `agent-questions.ts`): its shape (`Ask`, strict), the tool's arguments
// (`DecisionRequest`, derived from it, loose where the contract grows), and how an agent learns to ask one, a little at
// a time (the asks contract): `DECISION_RULES`, the short rules every tool that asks one shows, names each part in one line; the
// details of each come from `fetch("ask/<name>")` (`readAskPage`), so an agent reads only what it uses. The pages here are
// the parts that are no need's kind (`needs.ts` holds those).

/** How Life can see a card's step done (`doneSeenBy`). */
export const DONE_SEEN_BY = ["payment", "access", "tap"] as const;

/** A drop: his plain no, which drops what the card asks for good (never asked again); also the icons an `ends` option may
 * take besides Life's done check. */
export const DROP_ICONS: readonly string[] = ["drop", "no"];

export const Option = z
  .object({
    /** His pick of it alone makes Life write the card's `event` need into his calendar, once (`addEventByHisWord`); never taken on silence. */
    adds: z.literal(true).optional(),
    /** His pick of it alone is his word that the card's step (`step`: the subject, one of its matter's open steps) or its whole matter (`matter`) is done: Life closes it (`endByHisWord`). Never on an `outgoing` option, never taken on silence. */
    ends: z.enum(["step", "matter"]).optional(),
    /** Its icon, the asker's pick (`answerIconOf` draws Life's own on the options Life acts on). */
    icon: AnswerIcon.optional(),
    /** Never under `life.`: the phone keeps those ids for its own pills (Skip, Done, a guess's Yes), so a tap on one of
     * Life's options is never taken for them (`DecisionNotification.Pill`, Kit). */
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
    /** His pick of it alone makes Life start the card's `apify` need's run, once (`runApifyByHisWord`); never taken on silence. */
    runs: z.literal(true).optional(),
    /** What his pick of it carries besides it: his words (`note`). */
    takes: z.literal("note").optional(),
  })
  .strict();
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
 * What a card that replaces an earlier one on the same subject says changed: without it, the same subject is never asked
 * twice. A redraft says how he asked it: `edit:tap` (a quick edit he tapped) or `edit:words` (his typed or spoken words);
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
/** Draft parts only his typed card carries, for good: a forward, an edit of his own message. */
const TYPED_ONLY = ["forwards", "replacesMessage"] as const;

/** Why a card can't carry its draft's parts (`TYPED_ONLY`), in whole words; none when it can, and never for his typed card (`isTyped`). */
export function draftPartsRefusalOf(
  d: MessageDraft | undefined,
  isTyped = false
): string | undefined {
  if (isTyped) {
    return;
  }
  if (TYPED_ONLY.some((k) => d?.[k] !== undefined)) {
    return TYPED_ONLY_REFUSAL;
  }
}

/** Why a typed card (or a part only it carries) is refused to anyone but his phone's Life app. */
export const TYPED_ONLY_REFUSAL =
  "Not asked: a typed card is asked only from his phone's Life app.";

/** Why his typed card is not answered but from his phone's Life app (the connector's other clients, the CLI). */
export const TYPED_ANSWER_REFUSAL =
  "Not answered: a card typed on his phone is answered only there.";

/** How long a typed card waits for his Send: `DecisionRequest`'s shortest deadline, and a remainder card's least (`sendOnAnswer`). */
export const TYPED_DEADLINE_MS = HOUR;
/** The longest chat name a typed card's title and question show. */
const TYPED_NAME_MAX = 60;

/**
 * His typed card, whole, from his phone's draft (`typed.draft`) and its chat's name as Life resolved it (`typed.name`,
 * never the phone's raw chat key) at `now`, the one instant its asker read (`requestDecision` takes the same): "Send
 * this to Mai?", Send (outgoing) or a plain "Don't send", dropped on silence an hour later. The name on one line and
 * clipped. Pure.
 */
export function typedRequestOf(
  typed: { draft: MessageDraft; name: string },
  now: Date
) {
  const flat = typed.name.replace(/\s+/g, " ").trim();
  const name =
    flat.length > TYPED_NAME_MAX
      ? `${flat.slice(0, TYPED_NAME_MAX - 1)}…`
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

/** What an asker gives (`requestDecision`, the connector's `request_decision`): an `asked` line less what Life stamps. */
export const Ask = z
  .object({
    /** The registered agent that asked (the desk's `agt_…`), when one did: stamped by the desk, never by the connector. */
    agent: z
      .string()
      .regex(/^agt_[0-9a-f]+$/)
      .optional(),
    /** The short imperative line he reads first ("Pick a clinic for the scan"); required of a new card (`askFieldsProblemOf`), absent on cards asked before it. */
    ask: oneLine(80).optional(),
    /** On a card that replaces an earlier one on its subject: what changed (`CHANGES`). */
    changed: z.array(z.enum(CHANGES)).min(1).optional(),
    context: ContextMarkdown.default(""),
    deadline: isoDateTime,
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
    needs: z.array(Need).min(1).max(8).optional(),
    onSilence: z.string().nullable().default(null),
    options: z.array(Option).min(2).max(4),
    /** What happens after his yes, its steps in order (`fetch("ask/plan")`), on any card. */
    plan: z.array(PlanStep).min(1).max(12).optional(),
    question: oneLine(120),
    /** The id of the option Life recommends, drawn full width; required of a new card. */
    recommended: z.string().min(1).max(40).optional(),
    /** The card of yours he asked to change (`decision.revision_asked`): this one takes its place at once, where it is (`changed`: `edit:words`). */
    revises: z
      .string()
      .regex(/^dec_[0-9a-f]{12}$/)
      .optional(),
    /** A matter's id or a step's (it rides on that matter: listed while the matter is open; an id is stored as its newest step), or `project:<id>` or `area:<id>`; none for a task with neither. */
    subject: z.string().min(1).optional(),
    title: oneLine(80),
  })
  .strict();
export const Withdrawal = z
  .object({
    agent: Ask.shape.agent,
    why: z.string().min(1).max(300),
    withdraw: z.string().describe("A decision id you asked, to withdraw it"),
  })
  .strict();
/** The holder's keep: the card waiting on its own (`draft.contested`) waits until its own settles, and its asker hears `why`. */
export const Keep = Withdrawal.omit({ withdraw: true }).extend({
  keep: z
    .string()
    .describe("A card waiting on yours (`draft.contested`), to keep yours"),
});

/** The self-check every asker runs on a card before asking it, in his voice (his word of 22 Nov 2026: put yourself in his shoes; what is surfaced must cut his load); `loadProblemOf` (`decision-problems.ts`) refuses what code can see of it. */
export const DECISION_SELF_CHECK = briefText("decision-self-check.v2", [], {
  owner: "{{owner}}",
});
/** Rendered only for a request, never while a connector's static tool catalog loads. */
export const readDecisionSelfCheck = () => briefText("decision-self-check.v2");

/** The card's rules in words, for every tool that asks one (the connector's `request_decision`, the door's). */
export const DECISION_RULES = briefText("decision-rules.v2", [], {
  changes: CHANGES.filter((c) => c !== "edit:hand").join(", "),
  doneSeenBy: DONE_SEEN_BY.map((b) => `\`${b}\``).join(", "),
  needKinds: NEED_KINDS_LINE,
  owner: "{{owner}}",
  selfCheck: DECISION_SELF_CHECK,
});

/** The current owner rendered for a page read, never a static tool description. */
export const readDecisionRules = () =>
  DECISION_RULES.replaceAll("{{owner}}", readOwnerName());

/** Who a message goes to when a name fits several people (his direction of 27 Nov 2026): context first, his ask only when unsure. */
export const RECIPIENT_RULE =
  "when a name fits several people, pick the one the context makes certain (who the matter or ask is about, who he last wrote to about it: `read_chats` with `who`, `read_people_and_organizations`); only when it is not certain, ask him which one, the likeliest people as the answers, and nothing else";

/** The pages `fetch("ask/<name>")` opens (`prompts/ask-pages.v2.md`, one `## <name>` heading each). */
const PAGES: Record<string, string> = Object.fromEntries(
  briefText("ask-pages.v2", [], {
    answerIcons: ANSWER_ICONS.filter((i) => !isLifeActIcon(i)).join(", "),
    lifeActIcons: LIFE_ACT_ICONS.join(", "),
    owner: "{{owner}}",
    recipientRule: RECIPIENT_RULE,
  })
    .split(/^## /m)
    .slice(1)
    .map((page) => {
      const [name = "", ...text] = page.split("\n");
      return [name, text.join("\n").trim()];
    })
);

const ASK_PAGE = /^ask\/([a-z_]+)$/;

/** All detail pages `fetch("ask/<name>")` opens (excluding `ask/decision` itself). */
export const ASK_DETAIL_PAGES = [...Object.keys(PAGES), ...NEED_KINDS].map(
  (p) => `ask/${p}`
);

/** Whether `id` is an ask page's (`ask/<name>`), which `fetch` opens. */
export const isAskPage = (id: string) => ASK_PAGE.test(id);

/** The page `fetch("ask/<name>")` opens: `ask/decision` (the full decision rules and page index), a part's rules, or a need kind's; none for another name. */
export function readAskPage(id: string) {
  const name = ASK_PAGE.exec(id)?.[1] ?? "";
  if (name === "decision") {
    return `${readDecisionRules()}\n\nPages: ${ASK_DETAIL_PAGES.join(", ")}`;
  }
  const page = Object.hasOwn(PAGES, name) ? PAGES[name] : needPageOf(name);
  return page?.includes("{{owner}}")
    ? page.replaceAll("{{owner}}", readOwnerName())
    : page;
}

/** Why an ask page opens nothing: the pages there are, the calling server's tool pages (`tools`, by name) among them. */
export const noAskPageOf = (id: string, tools: readonly string[] = []) =>
  `no page ${id}: ${["ask/decision", ...ASK_DETAIL_PAGES, ...tools.map((t) => `ask/${t}`)].join(", ")}`;

/**
 * What an agent gives `request_decision` (the connector's, the door's): an `Ask` less the desk's stamp, published loose
 * where the contract grows (`needs`, `doneSeenBy`, an option's marks, `plan`'s steps), so a new kind never changes the
 * tool's arguments; `requestDecision` checks the rest with `Ask`, and refuses what is not built yet. Or a withdrawal, or a keep.
 */
export const DecisionRequest = Ask.omit({ agent: true })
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
