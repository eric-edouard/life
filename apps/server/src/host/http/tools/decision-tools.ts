import { z } from "zod";
import { PUSH_ID } from "../../../core/push";
import { MAX_PAGE } from "../../../memory/changes";
import { isTypedCard } from "../../../memory/decisions/agent-question-lines";
import { readAll } from "../../../memory/decisions/agent-question-state";
import {
  DECISION_RULES,
  DecisionRequest,
  TYPED_ANSWER_REFUSAL,
} from "../../../memory/decisions/decision-request";
import { askRevision } from "../../../memory/decisions/decision-revision";
import { editDraftByHand } from "../../../memory/hand-edit";
import { isoDateTime } from "../../../records/fields";
import { answerWithResult } from "../../answer-result";
import { AFTER_ANSWER, afterAnswer } from "../../answer-undo";
import { ConnectorDraft } from "../../draft-files";
import { readInbox } from "../../inbox";
import { readThread } from "../../life-thread";
import { connectorTool, IfNot, isHisRead } from "../mcp-tool";
import { connectorWriteOf, sharedWrite, TypedPart } from "./shared-write";

// The connector's decisions: what waits on his word (`read_inbox`), his thread with Life (`read_thread`), a card asked
// of him (`request_decision`) and his answer to one (`answer_decision`: his answer, or his own text for a draft, `edit`).

/**
 * A card asked of him, as its caller asks it (`WriteCaller.askCard`): an agent's previewed first (`previewed`), his own
 * at once; the main session's only on his words of its turn (`said`, the door's), as his own.
 */
export const REQUEST_DECISION = sharedWrite({
  access: "reversible",
  connector: { fields: { draft: ConnectorDraft.optional() }, omit: ["said"] },
  // His phone's typed card is the connector's alone (`askCardAtConnector`); the door's `askCard` refuses one forced in.
  door: { omit: ["typed"] },
  doorRoles: ["caretaker", "main", "worker"],
  input: DecisionRequest.extend({
    previewed: z
      .string()
      .optional()
      .describe(
        "An agent only (a desk agent, or a paired agent's token), never his own card. The digest of the card's preview you read: a card is asked only when you repeat it unchanged with it. Without it, or changed, you get its preview (as his phone shows it) and nothing is asked."
      ),
    said: z
      .string()
      .optional()
      .describe(
        "The main session only, and always: his own words of this ask asking for the card, verbatim. Its card is asked as his own (`owner`): his answer wakes no agent."
      ),
    typed: TypedPart.optional(),
  }),
  name: "request_decision",
  run: ({ previewed, said, ...ask }, caller) => {
    if (caller.word === "his") {
      caller.hisWords(said);
    }
    return caller.askCard(ask, previewed);
  },
  says: [
    [
      'Ask the owner instead of messaging him: one card in his inbox (`read_inbox`, a push). The one way to message for him: its `draft`, sent when he picks its outgoing option (in his own app, by `answer_decision` once he approved the exact text in this chat). Rules and self-check: `fetch("ask/decision")`. An agent gets its card back as a preview first: repeat it unchanged with `previewed` to ask it. Or `withdraw` (yours, or any on his word) or `keep`, with `why`. Returns its id and, to an agent,',
      'a `cursor` for `read_new_events`. A held chat, what comes back: `fetch("ask/request_decision")`.',
    ].join(" "),
    [
      `Ask the owner one decision (one open at a time per matter). ${DECISION_RULES} An agent's card (at the door or the connector) first comes back as its preview, as his phone shows it, and nothing is asked: read it as he will, run the self-check, then repeat it unchanged with \`previewed\` to ask it, or change it; his own (his app's, or the main session's, \`said\`) is asked at once, \`shown\` in the response. A desk worker or the caretaker: the subject may be any matter it holds, or one of its steps (none given: this turn's matter's id,`,
      `so for \`ends: "step"\` name the open step); a card on another assignment's matter is filed under it, and his answer wakes that one; a matter it does not hold is refused. Or \`withdraw\` (yours; at the door, this turn's assignment's, or one filed under another, withdrawn from its turn; his word: any) with \`why\`. A draft into a chat another asker's open card holds waits on it (the result's \`waits\`): its holder yields, merges or keeps; silent 10 minutes, yours is asked, replacing that card, and his`,
      "Send withdraws it. Another card waiting on yours: yield (`withdraw` yours), merge (one card for both: `merges` its id; yours is withdrawn and its asker hears his answer too) or keep (`keep` its id, with `why`: it waits until yours settles, and its asker reads why). A desk agent only: `draft.contested` wakes it to read that card first (`read_decision`); `draft.kept` (the holder kept its card against yours) wakes it to read why (`read_decision` yours), then withdraw yours or let it wait. Returns its id and `shown` (what his phone",
      "actually renders, hidden buttons and footers included); at the connector also `deepLink` (`life://open?…`, opens this card in the Life app) and, to a paired agent, a `cursor`: poll `read_new_events` from it for `decision.answered` (his answer) and `decision.lapsed` (no answer by the deadline: take `onSilence`). A desk agent's card: his answer wakes it. His card also shows in the nightly report.",
    ].join(" "),
  ],
});

export const DECISION_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      after: z.string().optional().describe("A card's ref: the page after it"),
      ifNot: IfNot,
      limit: z.int().min(1).max(MAX_PAGE).optional().describe("Default 50"),
      pushId: z
        .string()
        .regex(PUSH_ID)
        .optional()
        .describe("A push's card id: only that card"),
    }),
    name: "read_inbox",
    run: ({ after, ifNot, limit = 50, pushId }, { agent, server }) =>
      readInbox(limit, { after, his: isHisRead(server, agent), ifNot, pushId }),
    says: [
      "What waits on the owner's word (JSON): `decisions`, the first `limit` (default 50) in his order, with `counts`, `total`, `now` (the badge) and `deadlinesToday`. Every open ask is here: his agents' decisions, who someone is, a voice to name, a step Life thinks done, a new matter, his own moves. Put them to him one at a time, always with a way to answer in his own words; record each answer with `answer_decision`. `pushId`: just that card; `after` pages. Order and each card's fields: `fetch(\"ask/read_inbox\")`.",
      [
        "What waits on the owner's word (JSON): `decisions`, the first `limit` (default 50), in order (what is broken first; then every decision his agents ask; then the rest; in each, deadlines first, soonest first, then important, then the longest waiting; his own steps on matters (`your move`) by their matter's place in `read_matters`' order first; a matter's asks follow its first one; a `your move` card blocks when due within 3 days, unless its matter is quiet: private, uncertain",
        "or low impact); `counts` by group, `total`, `now` (how many cards are `now`: the badge), `deadlinesToday` (how many are due by the end of his day). Every open ask is here: the decisions his agents ask (`agent question`), who someone is (`guessed person`, a `contacts card` Life cannot place, a `name`, a guess that may be someone going by its whole name (`same person`, its `likelyPeople` that one); someone of his directory whose Contacts card names an organization of his",
        "directory (`at organization`, its `likelyPeople` that organization); a voice to name: `voice`, its `clips`, each a span of a recording the app plays from the voice server, its `words` ([start, end, length] in ms from the clip start, `TimedWords`) and `conversation` (the episode it was heard in, null before the night reads it), its `voiceGuesses` (the people the voice naming guessed, each `person` a party with `why`, Life's reason in a few words, null when none was recorded);",
        "a voice, a name or a Contacts card's `likelyPeople`, who it may be, as parties (as `read_matters`' people); a guessed person's `suggestedPeople`, who it may be instead (the people its matter is with); a person check's `networkIdentity`, who it is as their network shows them, from their newest 1:1 chat (a decision's draft has one too, from the chat it stored, with no message read: its `newest` is null), and a `contacts card`'s own `contactsCard` (`name`, `handles`; null on",
        "every other kind): `network`, `handle`, `shownName`, `chat` (as `read_chats` takes it), `newest` message (`by`, `at`, `text`) and `openUrl`, the network's own link to the chat (WhatsApp's `wa.me`), else null, and `party`, who Life holds the account to be, absent when no one), a step Life thinks is done (`ending`) and a running matter Life found that an agent could move (`new matter`, with its `goal`: start one on it, edit its goal, or dismiss it; also on `read_matter`'s",
        "`decisions`), and a matter's open step that is his (`your move`: one per matter whose step no agent holds, or whose agent waits on him, dormant ones too; his own work done elsewhere or someone else's is on its matter's page only, never a promise, a due day or money; its step as `question` and `subject`, `needs` an `amount` when its step names one (with the `app` he pays with, from his settings; on his own read, the payee's `account` when its message or file gives one IBAN)",
        "and a `place` (`name`, `googleMapsUrl`, `appleMapsUrl`) when an appointment was read from it, its `when` as `deadline`). Each card's `openingPart` is where his opening screen asks it: `now` (waits on him right now: what is broken, a decision, what Life cannot answer at all, his step due within 3 days unless its matter is quiet), `questions` (Life's own questions, for when he has a moment) or `done` (\"Done, or still on?\": what Life reads probably done, then every other step",
        "of his, quiet ones last); null: not on that screen (a card being fixed). Each is one card: its `ref`, `title` (what it is trying to do; a `your move` card's is its step as a short to-do),",
        "`icon` (its own key of Life's icon set, Life's pick, when one fits), `question`, `draft` (what Life sends if he approves, exactly as shown: `to`, `text`, a `file` (name, size), the message it replies or reacts to (`quoted`), `mentions`, a group's `people` (him included); for mail `from`, `cc`, `subject`), `confirm` (on a decision whose draft goes to someone Life only guesses: that guess, one check asked",
        "beside it), `options` (`id`, `label`, his button's words, `takes`, what his answer must carry besides it: `person`, `person or name`, `note` or null, and `outgoing` on one that acts outward, `looks` on one that makes Life look for the step done, `ends` on one that closes the step or matter, `icon`, its answer icon (`records/answer-icon.ts`); with two or more, the first is recommended; what each does: `answer_decision`), `multiSelect` (true: he may pick several options, given",
        "together to `answer_decision`), `needs` (what he needs in hand: each fact with `line`, Life's words of it; an `access` need's `steps` each with its `status`: `done`, `missing` or `refused`), `doneSeenBy` (`payment`: Life looks in his accounts; `access`: Life checks his Mac; `tap`: only his word) and `doneSeen` (`not_found`: Life did not see the step his last `looks` pick said was done, or, on an access card, showed him the next step on his Mac; `maybe`: one payment of the",
        "card's amount whose payee Life can't read as the card's, put to him, his next `looks` pick his yes to it; with Life's `line`), `context` (Markdown: why it asks, what was tried, the words a guess of Life's rests on quoted as `> …` then `*where*`; its `life:<ref>` links open with `fetch`), `lifeLinks` (each of those links, `ref` and its `kind`: ask, conversation, file, matter, message, observation, person, turn or unit), `asker`, `deadline` and `onSilence` (the option an agent",
        'takes if he doesn\'t answer; null: nothing is taken), `subject`, `matter` (the matter it belongs to: id, name), `links` (as asked), `session` (what "Open in" opens: a registered agent\'s card, the session of the agent holding it now, never one it was asked from; another ask, its first link; absent: none). `misread` (on Life\'s own cards only: what its guess rests on, `cause`; his "Wrong…" on it is his words to Ask Life) and `beingFixed` (his complaint the caretaker is at',
        "work on: `ask`, `since`, `line` and `context`, the question and context of the caretaker's open card on it, else null; such a card no longer blocks). Put them to him one at a time, always with a way to answer in his own words; record each answer with `answer_decision`, and anything new he says with `tell_life`. Answered ones leave: read again for the next. `pushId` (from a push): just that card (none if answered), `limit` ignored. `version`: the inbox's; its order holds while",
        "it does, so `after` (the last card's `ref`) alone reads the next page; never with `ifNot` (that page would not come).",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  // His thread is his app's alone: never on the reads-only server, whose reads name no agent.
  connectorTool({
    access: "read",
    input: z.object({
      before: isoDateTime
        .optional()
        .describe("An instant: the page ending there"),
      ifNot: IfNot,
    }),
    isHisOnly: true,
    name: "read_thread",
    run: ({ before, ifNot }) => readThread({ before, ifNot }),
    says: [
      "His token only. His thread with Life, a page of 3 days, oldest first (JSON `items`: his asks with Life's answers and the work handed on, and cards with their state); `earlier` as `before` pages back; the first page also has `opening`, his phone's opening screen. Fields: `fetch(\"ask/read_thread\")`.",
      [
        "His thread with Life, a page of 3 days, oldest first (JSON): `items`, each `kind` `entry` (his ask to Life: `id`, `at`, `words`, Life's `answer` (Markdown with Life's blocks) or `error` (one with neither past ten minutes reads as ended unanswered), `refs` it cites, `reactions`, `answeredAt`, and `handed`, work handed on: `kind`, `since`, `estimateMs` (from `since`: its agent's eta when it gave one), `doing` (its agent's quiet line, else null), `matter` (the matter its work is",
        "on, else null), `running` (whether it still runs)) or `ask` (a card or Life's own check: `ref`, `at`, `state`, `isOpen` (whether `card` is an open one), `later` (until when his Later holds it, else null) and `card`: an open one as `read_inbox` gives it, its `matter` and `onMatters` each with its `icon` key when it has one; a closed one the card as he was asked it (an agent's card as `read_inbox` gives it: its `draft`, `context`, `options`…, no `matter`), with his `answer`,",
        "`sent`, `withdrawn` (`why`, `replacedBy`: the card that took its place) and `undo` (null: none; `line`, what the other side will see when it deletes a sent message, else null)). `state`: `needs_you`, `later`, `under_way`, `waiting_on_someone`, `settled` or `outdated`. A held card is no item yet; an entry citing what he deleted is not shown. `earlier`: pass it as `before` for the page before (null: none). The first page also has `opening`, his phone's opening screen as Life",
        "says it: `greeting`; `parts`, in order `now` (what waits on him right now), `questions` (Life's own questions) and `done` (done or still on: what looks done, then his other steps), each with its line `says` and its open asks' `refs` in his inbox's order, an empty part or one his Later holds left out; `asks`, the items of those refs the page's `items` lack (his steps, done or still on).",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
  connectorWriteOf(REQUEST_DECISION),
  connectorTool({
    access: "write",
    input: z
      .object({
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
        ref: z.string().describe("The decision's `ref`"),
        until: isoDateTime
          .optional()
          .describe("With `later`: his own time, in the future"),
        ...AFTER_ANSWER,
        // The string form (one text) is kept until PR D moves the Life thread's edit to `bubbles` and deletes it on both sides.
        edit: z
          .union([
            z.string().min(1).max(4000),
            z
              .object({
                bubbles: z
                  .array(
                    z
                      .object({
                        i: z.int().min(0).max(5),
                        text: z.string().min(1).max(4000),
                        translation: z.string().min(1).max(4000).optional(),
                      })
                      .strict()
                  )
                  .min(1)
                  .max(6),
              })
              .strict(),
          ])
          .optional(),
        revise: z.string().trim().min(1).max(2000).optional(),
      })
      // An argument it doesn't know is refused, never dropped.
      .strict(),
    isHisOnly: true,
    name: "answer_decision",
    run: ({ edit, rate, ref, revise, undo, ...a }, call) => {
      // A card typed on his phone (a "Not sent" reopened, a remainder) is answered there alone: any option, edit, undo or mark.
      const stored = readAll().get(ref);
      if (stored && isTypedCard(stored) && !call.isHisPhone) {
        throw new Error(TYPED_ANSWER_REFUSAL);
      }
      if (edit || revise) {
        // His edit or change comes alone: never silently beside a pick, an undo or a mark.
        if (
          (edit && revise) ||
          a.options.length > 0 ||
          a.note ||
          a.person ||
          a.name ||
          a.until ||
          undo ||
          rate !== undefined
        ) {
          throw new Error("Not done: `edit` or `revise` comes alone.");
        }
        return Promise.try(() =>
          revise
            ? askRevision(ref, revise)
            : {
                kind: "edited",
                ref: editDraftByHand(ref, edit as NonNullable<typeof edit>),
              }
        );
      }
      if (undo || rate !== undefined) {
        return afterAnswer(ref, { rate, undo });
      }
      return answerWithResult(ref, a, call);
    },
    says: [
      'His token only. Record his answer to a decision `read_inbox` lists, as he gave it in this chat: `ref`, `options` (the ids he picked, by their `label`; none when he answered in words), `note`, and what the option `takes`. Life acts at once. His pick of a draft\'s `outgoing` option alone sends it. Alone: `options: ["later"]`, `edit`, `revise`, `rate` or `undo`. Each: `fetch("ask/answer_decision")`; option marks: `fetch("ask/options")`.',
      [
        "Record the owner's answer to a decision `read_inbox` lists, only as he gave it in this chat: `ref`, `options` (the ids of the options he picked, matched by their `label`: one for Life's own decisions; an agent question may take several, or none when he answered in his own words, which go to its agent), `note` (his words, verbatim; on a new matter's or a your move's `start`, the goal he saw, so leave it out unless he restated the goal), and what the option `takes`: `person`",
        "(`person:<id>`, or a name Life knows), `name` (a new person's or organization's name), or `note`. Life acts on it at once and returns the lines written. An agent question's asker is told; his pick of a draft's one `outgoing` option alone sends that draft, exactly, into its chat (only on his own answer in this chat); what the other option marks do: `fetch(\"ask/options\")`. Each alone: `options: [\"later\"]`, his Later (with `until`, his own time; without, Life picks; it shows",
        'as `later` in `read_thread`); a draft\'s `edit` (his own words for its draft, `{"bubbles": [{"i", "text", "translation"?}]}` with every bubble he changed, or `"<his text>"` for a one-message draft: the decision is replaced by its copy with them, its files and reply kept;',
        'returns `kind` `edited` and the new decision\'s `ref`, the one to answer next) or `revise: "<his words>"` (his "Change something…", to its agent; returns `kind` `revising`); on an answered decision, `rate` or `undo` as `read_thread` offers them (`undo` first deletes a sent message for everyone where its chat allows it now: `changed.deleted`).',
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
