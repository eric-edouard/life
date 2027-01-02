import { PUSH_ID } from "@life/push-relay/push";
import { z } from "zod";

import { clock } from "../../../core/clock";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone, Refused } from "../../../core/refused";
import { stopRevision } from "../../../memory/needs-owner/answer-owner-request";
import { OwnerAnswerFields } from "../../../memory/owner-requests/defer-owner-request";
import {
  OwnerRequestSubmission,
  TYPED_ANSWER_REFUSAL,
} from "../../../memory/owner-requests/request-submission";
import {
  readAskPage,
  readRequestRules,
} from "../../../memory/owner-requests/requests-for-owner";
import { isOwnerComposedMessage } from "../../../memory/owner-requests/submitted-request-events";
import {
  readAll,
  RESERVED_LIFE_OPTION_IDS,
} from "../../../memory/owner-requests/submitted-request-state";
import { MAX_PAGE } from "../../../memory/store/page-cursor";
import {
  consumePluginActionProposal,
  PLUGIN_ACTION_PROPOSAL_ID_RE,
  submitPluginAction,
} from "../../../plugins/plugin-actions";
import { isoDateTime } from "../../../records/fields";
import {
  ANSWER_ICONS,
  isLifeActIcon,
  LIFE_ACT_ICONS,
} from "../../../wire/answer-icon";
import { isOwnersApp, refuseHiddenToAgent } from "../../connector/tool-call";
import { agentPageOf, agentPageWithin } from "../../life-thread/agent-page";
import { readLifeConversation } from "../../life-thread/life-thread";
import { readPendingOwnerRequests } from "../../open-requests/open-requests";
import {
  answerWithResult,
  editDraftWithVersion,
  reviseDraftWithVersion,
  unscheduleWithResult,
} from "../../owner-requests/answer-result";
import { AFTER_ANSWER, afterAnswer } from "../../owner-requests/answer-undo";
import { ConnectorDraft } from "../../owner-requests/draft-files";
import { requestOwnerFaceId } from "../../owner-requests/face-id-check";
import { askOwnerToUnlockHost } from "../../owner-requests/unlock-host-ask";
import { connectorTool, IfNot } from "../mcp-tool";
import {
  REQUESTS_FACE_ID,
  SUBMITS_OWNER_REQUEST,
  sharedWrite,
} from "./shared-write";
import { TypedPart } from "./submit-request-for-owner";

// The connector's owner requests and Life conversation: what waits on his word (`read_pending_owner_requests`), his thread with Life (`read_life_conversation`), a card asked
// of him (`submit_request_for_owner`) and his answer to one (`answer_request_for_owner`: his answer, or his own text for a draft, `edit`).

/**
 * A request for the owner, submitted directly by the caller (`WriteCaller.submitRequestForOwner`); the main session's
 * is asked as his own.
 */
export const SUBMIT_REQUEST_FOR_OWNER = sharedWrite({
  access: "reversible",
  connector: {
    fields: { draft: ConnectorDraft.optional() },
    omit: ["reviewFiles", "said", "sendNow"],
  },
  // His phone's typed card is the connector's alone (`submitRequestAtConnector`); the agent tool server's `submitRequestForOwner` refuses one forced in.
  agentTool: { omit: ["typed"] },
  omitForRole: {
    main: ["answersAsk", "acknowledgeRecentMail", "keep", "merges"],
    worker: ["said"],
    reader: [
      "withdraw",
      "said",
      "sendNow",
      "reviewFiles",
      "keep",
      "merges",
      "pluginActionProposalId",
    ],
  },
  allowedAgentRoles: ["main", "reader", "worker"],
  isLoadedAtStart: ["main", "reader", "worker"],
  input: OwnerRequestSubmission.extend({
    options: OwnerRequestSubmission.shape.options.describe(
      `2 or 3 \`{id, label, icon?}\` (up to 4 with \`multiSelect\`). Recommended \`label\`: at most 5 words; other options' \`label\`: at most 14 chars (they share the row below it); \`multiSelect\`: at most 5 words each. Never use reserved ids (${[...RESERVED_LIFE_OPTION_IDS].map((id) => `\`${id}\``).join(", ")}: Life adds Discard / No reply needed on draft cards). \`icon\`: ${ANSWER_ICONS.filter((i) => !isLifeActIcon(i)).join(", ")}; never Life's icons (${LIFE_ACT_ICONS.join(", ")}) and none on an option Life acts on. At most one mark each: \`outgoing: true\` (sends the draft, or the agent acts outside Life), \`ends: "step"\` or \`"matter"\`, \`looks: true\`, \`adds: true\`, \`takes: "note"\`, \`showsComputer: true\`.`
    ),
    acknowledgeRecentMail: z
      .boolean()
      .optional()
      .describe(
        "An agent only, after receiving a `recentOwnerMail` warning on a mail draft: pass `true` once you checked those sent messages and confirmed this draft is still needed."
      ),
    pluginActionProposalId: z
      .string()
      .regex(PLUGIN_ACTION_PROPOSAL_ID_RE)
      .optional()
      .describe(
        "Server-minted proposal token (`pp_…`) from a plugin action's propose tool: binds this card's `allow` option to execute that plugin action strictly once on owner tap."
      ),
    push: OwnerRequestSubmission.shape.push.describe(
      "Agents must say: `now`, `good_moment` or `none` (no push). A card you replace with `revises` takes its notification off {{owner}}'s phone, so `none` on the new one leaves {{owner}} with no notification at all. Settings decide (`ask/push`). Unset: `now` if due within 12 h, else `none`."
    ),
    revises: OwnerRequestSubmission.shape.revises.describe(
      "The id of your own card this one replaces whole, merging nothing: an agent (`changed` with it), one {{owner}} asked to change or the work moved past (no message draft, or `reviewFiles`); the main session, any open one, and only this repeats a draft it already asked in this turn."
    ),
    said: z
      .string()
      .optional()
      .describe(
        "The main session only: what {{owner}} asked for. Its card is asked as {{owner}}'s own (`owner`): {{owner}}'s answer wakes no agent."
      ),
    sendAt: OwnerRequestSubmission.shape.sendAt.describe(
      'Optional future ISO instant (at most 365 days ahead, only beside a `draft`; refused with `replacesMessage` or `reviewFiles`) when Life sends the approved draft by code, with no model running then. For "send X tomorrow at 9", pass `sendAt` (with `sendNow: true` when {{owner}} explicitly asked to send it): {{owner}} approves now and code sends it at `sendAt`.'
    ),
    sendNow: z
      .literal(true)
      .optional()
      .describe(
        "Main session on {{owner}}'s explicit ask in this turn (`said` quoting {{owner}}'s ask), or a full-power worker on a clean scheduled deadline wake (`until`/`schedule`, zero other events or sibling wakes) when a live `send-on-schedule` permission covers its matter and that exact chat: sends one plain new text message at once (no files, `cc`, edit, reaction, forward or mention; at most one per wake) unless code holds it (Always ask before sending, unclear recipient, someone wrote since, expired/undone grant, or a Hey Life request {{owner}} turned away from; then the card waits for {{owner}}'s Send with `why`). Main session: a draft this turn already asked is that same card, sent now."
      ),
    typed: TypedPart.optional(),
  }),
  name: "submit_request_for_owner",
  run: async (
    {
      acknowledgeRecentMail,
      pluginActionProposalId,
      said,
      sendNow,
      ...request
    },
    caller
  ) => {
    if (sendNow) {
      if (pluginActionProposalId !== undefined) {
        throw notDone(
          "plugin action cards cannot use sendNow; submit the card for owner approval."
        );
      }
      if (!caller.sendOnHisAsk) {
        throw notDone(
          "only the main session on his ask, or a full-power worker on a scheduled wake with a live send-on-schedule permission, may use sendNow: ask the card and let him Send."
        );
      }
      return await caller.sendOnHisAsk(request, said);
    }
    if (caller.can.word === "his") {
      caller.hisWords(said);
    }
    if (pluginActionProposalId === undefined) {
      return await caller.submitRequestForOwner(request, acknowledgeRecentMail);
    }
    const options = request.options ?? [];
    if (
      request.onSilence !== null ||
      !options.some((o) => o.id === "allow") ||
      request.draft !== undefined ||
      request.keep !== undefined ||
      request.withdraw !== undefined ||
      request.typed !== undefined ||
      options.some(
        (o) =>
          o.outgoing === true ||
          o.pays === true ||
          o.purchaseReport !== undefined ||
          o.runsAdmin === true ||
          o.signsIn === true ||
          o.adds === true
      )
    ) {
      throw notDone(
        "plugin action cards require onSilence: null, an `allow` option, no draft/keep/withdraw/typed, and no outgoing/runsAdmin/signsIn/adds option marks."
      );
    }
    const consumed = consumePluginActionProposal(pluginActionProposalId);
    return await submitPluginAction(
      {
        actionName: consumed.actionName,
        installId: consumed.installId,
        payload: consumed.payload,
        pluginId: consumed.pluginId,
        requestedAt: clock().toISOString(),
      },
      (id) => caller.submitRequestForOwner(request, acknowledgeRecentMail, id)
    );
  },
  says: [
    "Ask the owner, as a card in {{owner}}'s app, what only {{owner}} can decide or do: a choice, an exact draft to approve, a payment, computer access, a calendar event, a worker's sign-in. {{owner}}'s tap or words wake the asking worker (a paired app: follow `cursor`). Nothing outward happens before {{owner}} picks it. If it matters only once something happens ({{owner}} is home), wait for that first (fallback `until`): {{owner}}'s words alone hold no card. Needs `title`, `ask`, `question`, 2-3 `options`, `recommended`, `deadline`, `context`, an agent's `push`; returns `shown`.",
    () =>
      [
        "To propose editing {{owner}}'s own sent text, use draft.replacesMessage (bare message id from read_chat_history) with channel, to and replacement text. Always wait for {{owner}}'s approval on the phone, even on an explicit ask. Never send a new message as a fallback.",
        `Ask the owner. ${readRequestRules()} Requests submit directly and return \`shown\` (a mail draft returns a targeted \`recentOwnerMail\` warning first only when {{owner}} recently emailed the recipients; pass \`acknowledgeRecentMail: true\` if still needed). Workers may name a held matter or step (default: this turn's matter,`,
        `so for \`ends: "step"\` name the open step). A card on another assignment's matter is filed under it, and {{owner}}'s answer wakes that one; a matter it does not hold is refused. Or \`withdraw\` (yours; as an agent, this turn's assignment's, or one filed under another, withdrawn from its turn; {{owner}}'s word: any) with \`why\`. A draft into a chat another asker's open card holds waits on it (the result's \`waits\`): its holder yields, merges or keeps; silent 10 minutes, yours is asked, replacing that card, and {{owner}}'s`,
        "Send withdraws it. Behind a card {{owner}} asked the main session for, yours waits until that one settles or passes its deadline. The main session's card waits on none: other askers' drafts there are withdrawn for it (not one {{owner}} edited by hand), its own other open cards stay (`alsoOpen`), and the same draft again in one turn returns the first card with its outcome (`alreadyAsked`). Another card waiting on yours: yield (`withdraw` yours), merge (one card for both: `merges` its id; yours is withdrawn and its asker hears {{owner}}'s answer too) or keep (`keep` its id, with `why`: it waits until yours settles, and its asker reads why). A worker only: `draft.contested` wakes it to read that card first (`read_contested_request`); `draft.kept` (the holder kept its card against yours) wakes it to read why (`read_contested_request` yours), then withdraw yours or let it wait. Returns its id and `shown` (what {{owner}}'s phone",
        "actually renders, hidden buttons and footers included); at the connector also `deepLink` (`life://open?…`, opens this card in the Life app) and, to a paired agent, a `cursor`: poll `read_events_since_cursor` from it for `requestForOwner.answered` ({{owner}}'s answer) and `requestForOwner.lapsed` (no answer by the deadline: take `onSilence`). A registered agent's card: {{owner}}'s answer wakes it. {{owner}}'s card also shows in the nightly report.",
        "Stuck on {{owner}}'s computer where only {{owner}}'s hands can go on (a CAPTCHA, a sign-in, an approval)? Give one option `showsComputer: true` (\"See my computer\", optionally with `computerFocus: { x, y, width, height }` in 0..1 screen fractions to zoom straight onto the widget): it opens that screen on {{owner}}'s phone and answers nothing, so another option says {{owner}} is done (or `withdraw` the card with a short `why` once it clears).",
        "Before asking {{owner}} to try or confirm a fix or release on a device, check `read_life_status` first and ask only once that version is installed on the device it concerns.",
        // The two pages every card led to: said here, so asking one takes one lookup.
        `The pages \`options\` and \`draft\` are below, whole.\n\n## options\n${readAskPage("ask/options") ?? ""}\n\n## draft\n${readAskPage("ask/draft") ?? ""}`,
      ].join(" "),
  ],
  turnRules: SUBMITS_OWNER_REQUEST,
});

/**
 * Generic Face ID check: sends one fixed confirmation card (`verifiesOwner`) to his paired phone and waits up to
 * ~50 s in a lock-free read loop, returning only `verified` as proof.
 */
export const REQUEST_OWNER_FACE_ID = sharedWrite({
  access: "reversible",
  // Never a stranger-started read-only turn: its card skips the gate (`submitOwnerRequest`).
  allowedAgentRoles: ["main", "worker"],
  input: z
    .object({
      ref: z
        .string()
        .regex(/^dec_[0-9a-f]{12}$/)
        .optional()
        .describe(
          "A pending Face ID check's `ref` from an earlier call: keep waiting on that same card."
        ),
      why: z
        .string()
        .trim()
        .min(1)
        .max(400)
        .optional()
        .describe(
          "Short reason shown on the card explaining what is being confirmed (required when starting a new check)."
        ),
    })
    .strict(),
  name: "request_owner_face_id",
  run: (args, caller) => requestOwnerFaceId(args, caller),
  says: [
    "Identity check in {{owner}}'s paired phone or Mac app, only when {{owner}} asked (changing that ask is personal too): `why` or `ref`. Only `verified` confirms identity. It does not identify the device.",
    [
      "Starting a check requires a paired phone. Either paired Life app may confirm identity using the system prompt (phone Face ID, Touch ID, fingerprint or screen lock, or Mac Touch ID or password). Off by default: call only when {{owner}} asked for Face ID checks (such as a standing instruction for personal requests), never unasked. Ending, narrowing or replacing such a standing instruction is itself personal: judge whether to confirm identity first.",
      "Pass `why` (short reason shown on the card). Life sends one fixed card (10-minute deadline) to {{owner}}'s paired phone and waits ~50 s per call. Returns `status`: `verified` (an owner app reported success for this card, the ONLY proof, without identifying which device or method was used), `declined` (Not me), `answered_without_face_id` (words without that check; not proof), `withdrawn`, `expired`, `unavailable` (no paired phone), or `pending` with `ref` (call again with `ref` to keep waiting). If {{owner}} later undoes a verified answer, a later `ref` check no longer reads `verified`. A `verified` from before this ask proves nothing: ask a new check.",
    ].join(" "),
  ],
  turnRules: REQUESTS_FACE_ID,
});

/**
 * Asks him to unlock his computer (his yes of 21 Dec 2026): one fixed card whose `unlocksHost` option his phone answers
 * only after its own Face ID-signed unlock; an ask, never an act. Its doors mirror `request_owner_face_id`'s.
 */
export const ASK_OWNER_TO_UNLOCK_HOST = sharedWrite({
  access: "reversible",
  // Never a stranger-started read-only turn: its card skips the gate (`submitOwnerRequest`).
  allowedAgentRoles: ["main", "worker"],
  input: REQUEST_OWNER_FACE_ID.input,
  name: "ask_owner_to_unlock_host",
  run: (args, caller) => askOwnerToUnlockHost(args, caller),
  says: [
    "Ask the owner to unlock {{owner}}'s computer with Touch ID or Face ID (`why` or `ref`); waits ~50 s.",
    [
      "Ask the owner to unlock {{owner}}'s computer when work needs it unlocked (the screen is locked): an ask of {{owner}}, never an act; only {{owner}}'s biometric confirmation on {{owner}}'s iPhone unlocks it, through {{owner}}'s own Unlock from iPhone.",
      "Pass `why` (short reason shown on the card). If the computer already reads unlocked, no card is asked and it returns `status: \"unlocked\"` at once. Otherwise Life sends one fixed card (10-minute deadline, pushed now) to {{owner}}'s paired iPhone and waits ~50 s per call. Returns `status`: `unlocked` (the computer reads unlocked now, whether via the card or unlocked another way — any open unlock card is withdrawn), `still_locked` ({{owner}} confirmed with biometrics but the computer still reads locked), `declined` (Not now), `answered_without_face_id` ({{owner}}'s words alone, `note`: nothing unlocked), `withdrawn`, `expired`, `pending` with `ref` (call again with `ref` to keep waiting), or `unavailable` with `why` (no paired iPhone, not macOS, or Unlock from iPhone off).",
    ].join(" "),
  ],
  turnRules: REQUESTS_FACE_ID,
});

export const OWNER_REQUEST_AND_CONVERSATION_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      after: z.string().optional().describe("A card's ref: the page after it"),
      ifNot: IfNot,
      includeHidden: z.boolean().optional(),
      limit: z.int().min(1).max(MAX_PAGE).optional().describe("Default 50"),
      pushId: z
        .string()
        .regex(PUSH_ID)
        .optional()
        .describe("A push's card id: only that card"),
    }),
    name: "read_pending_owner_requests",
    run: ({ after, ifNot, includeHidden, limit = 50, pushId }, call) =>
      readPendingOwnerRequests(limit, {
        after,
        carriesOut: call.carriesOut,
        his: call.can.isHisRead,
        ifNot,
        includeHidden,
        isHisPhone: call.isHisPhone,
        isMacApp: call.isMacApp,
        pushId,
      }),
    says: [
      "What waits on the owner's answer (JSON), in {{owner}}'s order: agents' cards, broken setup, people and voices to identify, steps that look done and {{owner}}'s moves (`requestsForOwner`, 50 by default, with counts): all of \"what's waiting on me?\". {{owner}}'s own app records each answer (`answer_request_for_owner`). `pushId`: just that card; `after` pages.",
      [
        "What waits on the owner's word (JSON): `requestsForOwner`, the first `limit` (default 50), in order (what is broken first; then requests from agents; then the rest; in each, deadlines first, soonest first, then important, then the longest waiting; {{owner}}'s own steps on matters (`your move`) by their matter's place in `read_matters`' order first; requests on the same matter follow the first one; a `your move` card blocks when due within 3 days, unless its matter is quiet: private, uncertain",
        "or low impact); `counts` by group, `total`, `waiting` (how many wait on {{owner}} now, `isWaitingOnOwner`: the badge), `deadlinesToday` (how many are due by the end of {{owner}}'s day). Open requests for the owner include requests from agents (`agent question`), who someone is (`guessed person`, a `contacts card` Life cannot place, a `name`, a guess that may be someone going by its whole name (`same person`, its `likelyPeople` that one); someone of {{owner}}'s directory whose Contacts card names an organization of {{owner}}'s",
        "directory (`at organization`, its `likelyPeople` that organization); a voice to name: `voice`, its `clips`, each a span of a recording the app plays from the voice server, its `words` ([start, end, length] in ms from the clip start, `TimedWords`) and `conversation` (the episode it was heard in, null before the night reads it), its `voiceGuesses` (the people the voice naming guessed, each `person` a party with `why`, Life's reason in a few words, null when none was recorded);",
        "a voice, a name or a Contacts card's `likelyPeople`, who it may be, as parties (as `read_matters`' people); a guessed person's `suggestedPeople`, who it may be instead (the people its matter is with); a person check's `networkIdentity`, who it is as their network shows them, from their newest 1:1 chat (a request's draft has one too, from the chat it stored, with no message read: its `newest` is null), and a `contacts card`'s own `contactsCard` (`name`, `handles`; null on",
        "every other kind): `network`, `handle`, `shownName`, `chat` (as `read_chat_history` takes it), `newest` message (`by`, `at`, `text`) and `openUrl`, the network's own link to the chat (WhatsApp's `wa.me`), else null, and `party`, who Life holds the account to be, absent when no one (`isPartyGuessed` when Life only guesses); a mail draft to one address only one party holds has that party as `mailParty` instead), a step Life thinks is done (`ending`) and a matter's open step that is {{owner}}'s (`your move`: one per matter whose step no agent holds, or whose agent waits on {{owner}}, dormant ones too; {{owner}}'s own work done elsewhere or someone else's is on its matter's page only, never a promise, a due day or money; its step as `question` and `subject`, `needs` an `amount` when its step names one (with the `app` {{owner}} pays with, from {{owner}}'s settings; on {{owner}}'s own read, the payee's `account` when its message or file gives one IBAN)",
        "and a `place` (`name`, `googleMapsUrl`, `appleMapsUrl`) when an appointment was read from it, its `when` as `deadline`). `isWaitingOnOwner`: whether it waits on {{owner}} now, a decision an agent asked or something broken; false for {{owner}}'s own steps, Life's own questions and what only works with less. Each is one card:",
        "its `ref`, `title` (what it is trying to do; a `your move` card's is its step as a short to-do),",
        "`icon` (its own key of Life's icon set, Life's pick, when one fits), `question`, `draft` (what Life sends if {{owner}} approves, exactly as shown: `to`, `text`, a `file` (name, size), the message it replies or reacts to (`quoted`), `mentions`, a group's `people` ({{owner}} included); for mail `from`, `cc`, `subject`), `confirm` (on a request whose draft goes to someone Life only guesses: that guess, one check asked",
        "beside it), `options` (`id`, `label`, {{owner}}'s button's words, `takes`, what {{owner}}'s answer must carry besides it: `person`, `person or name`, `note` or null, and `outgoing` on one that acts outward, `looks` on one that makes Life look for the step done, `ends` on one that closes the step or matter, `icon`, its answer icon; with two or more, the first is recommended; what each does: `answer_request_for_owner`), `multiSelect` (true: {{owner}} may pick several options, given",
        "together to `answer_request_for_owner`), `needs` (what {{owner}} needs in hand: each fact with `line`, Life's words of it; an `access` need's `steps` each with its `status`: `done`, `missing` or `refused`), `doneSeenBy` (`payment`: Life looks in {{owner}}'s accounts; `access`: Life checks {{owner}}'s Mac; `tap`: only {{owner}}'s word) and `doneSeen` (`not_found`: Life did not see the step {{owner}}'s last `looks` pick said was done, or, on an access card, showed {{owner}} the next step on {{owner}}'s Mac; `maybe`: one payment of the",
        "card's amount whose payee Life can't read as the card's, put to {{owner}}, {{owner}}'s next `looks` pick {{owner}}'s yes to it; with Life's `line`), `context` (Markdown: why it asks, what was tried, the words a guess of Life's rests on quoted as `> …` then `*where*`; its `life:<ref>` links open with `fetch`), `lifeLinks` (each of those links, `ref` and its `kind`: ask, conversation, file, matter, message, observation, person, turn or unit), `asker`, `deadline` and `onSilence` (the option an agent",
        "takes if {{owner}} doesn't answer; null: nothing is taken), `subject`, `matter` (the matter it belongs to: id, name, and `onlyParty`, the one person or organization it is with, absent when several, none or a guess), `links` (as asked), `session` (what \"Open in\" opens: a registered agent's card, the session of the agent holding it now, never one it was asked from; another request, its first link; absent: none).",
        "On {{owner}}'s token, record each answer with `answer_request_for_owner`; anything new {{owner}} says goes to `save_owner_words_to_memory`. Answered ones leave: read again for the next. `pushId` (from a push): just that card (none if answered), `limit` ignored. `version`: the open requests'; its order holds while",
        "it does, so `after` (the last card's `ref`) alone reads the next page; never with `ifNot` (that page would not come). Pass each card's `cardVersion` back with an acting answer.",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  // His thread is his app's alone: never on the reads-only server, whose reads name no agent.
  connectorTool({
    access: "read",
    input: z.object({
      beforeId: z
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Continue older entries with nextEntries.beforeId and nextEntries.before"
        ),
      before: isoDateTime
        .optional()
        .describe("An instant: the page ending there"),
      ifNot: IfNot,
      includeHidden: z.boolean().optional(),
      pushId: z
        .string()
        .optional()
        .describe(
          "An opaque thread notification pushId: returns only that exact exchange, its grounded progress, and its late replies"
        ),
    }),
    isHisOnly: true,
    name: "read_life_conversation",
    run: async ({ beforeId, before, ifNot, includeHidden, pushId }, call) => {
      refuseHiddenToAgent(call, includeHidden);
      const page = await readLifeConversation({
        beforeId,
        before,
        carriesOut: call.carriesOut,
        ifNot,
        includeHidden,
        isHisPhone: call.isHisPhone,
        isMacApp: call.isMacApp,
        pushId,
      });
      // One pushed exchange is read whole: cut, it could lose the entry it names.
      if (isOwnersApp(call) || pushId !== undefined || !("items" in page)) {
        return page;
      }
      return call.wordsBudget === undefined
        ? agentPageOf(page)
        : agentPageWithin(page, call.wordsBudget);
    },
    says: [
      "{{owner}}'s thread with Life, a page of 3 days, oldest first (JSON `items`: {{owner}}'s asks with Life's answers and the work handed on, and cards with their state); `earlier` as `before` pages back; the first page also has every open request of Life's own.",
      [
        "{{owner}}'s thread with Life, a page of 3 days, oldest first (JSON): `items`, each `kind` `entry` ({{owner}}'s ask to Life: `id`, `at`, `words`, Life's `answer` (Markdown with Life's blocks) or `error` (one with neither past ten minutes reads as ended unanswered), `refs` it cites, `reactions`, `answeredAt`, and `handed`, work handed on: `kind`, `since`, `estimateMs` (from `since`: its agent's eta when it gave one), `doing` (its agent's quiet line, else null), `provider` (its agent's T3 provider kind; absent when unknown), `matter` (the matter its work is",
        "on, else null), `running` (whether it still runs)) or `ask` (a card or Life's own check: `ref`, `at`, `state`, `isOpen` (whether `card` is an open one), `later` (until when {{owner}}'s Later holds it, else null) and `card`: an open one as `read_pending_owner_requests` gives it, its `matter` and `onMatters` each with its `icon` key when it has one; a closed one the card as {{owner}} was asked it (an agent's card as `read_pending_owner_requests` gives it: its `draft`, `context`, `options`…, no `matter`), with {{owner}}'s `answer`,",
        "`sent`, `withdrawn` (`why`, `replacedBy`: the card that took its place) and `undo` (null: none; `line`, what the other side will see when it deletes a sent message, else null)). `state`: `needs_you`, `later`, `under_way`, `waiting_on_someone`, `settled` or `outdated`. A held card is no item yet; an entry citing what {{owner}} deleted is not shown. `earlier`: pass it as `before` for the page before (null: none). The first page also has every open request of Life's own, as now, and the steps {{owner}} ended, while {{owner}} can undo them. For any caller but {{owner}}'s phone or Mac app a page is held to a size: `earlier` then starts just before the oldest thing shown, and `openRequestsLeftOut` counts the open requests not shown (`read_pending_owner_requests` lists them).",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "write",
    input: z
      .object({
        ...OwnerAnswerFields,
        approvedEdit: z.string().min(1).max(300).optional(),
        ref: z.string().describe("The request's `ref`"),
        ...AFTER_ANSWER,
        edit: z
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
          .strict()
          .optional(),
        revise: z.string().trim().min(1).max(2000).optional(),
        sendAtOnce: z
          .literal(true)
          .optional()
          .describe(
            "Owner apps only: send a scheduled draft now instead of waiting for `scheduledFor` (with its outgoing option and `cardVersion`)."
          ),
        stopRevise: z.literal(true).optional(),
        unschedule: z
          .literal(true)
          .optional()
          .describe(
            "Owner apps only: cancel a scheduled send so the draft is open again (comes alone, with `options: []` and no `cardVersion`)."
          ),
      })
      // An argument it doesn't know is refused, never dropped.
      .strict(),
    isHisOnly: true,
    name: "answer_request_for_owner",
    run: (
      {
        edit,
        rate,
        ref,
        revise,
        sendAtOnce,
        stopRevise,
        undo,
        unschedule,
        ...a
      },
      call
    ) => {
      // A card typed in his Life app (a "Not sent" reopened, a remainder) is answered there alone: any option, edit, undo or mark.
      const stored = readAll().get(ref);
      if (sendAtOnce === true || unschedule === true) {
        if (!isOwnersApp(call)) {
          throw notDone(
            "Only Life on your phone or Mac can cancel or send a scheduled message now."
          );
        }
        if (
          (sendAtOnce === true && unschedule === true) ||
          edit !== undefined ||
          (revise !== undefined && revise.length > 0) ||
          stopRevise === true ||
          undo === true ||
          rate !== undefined
        ) {
          throw notDone("`sendAtOnce` or `unschedule` comes alone.");
        }
        if (unschedule === true) {
          if (
            a.options.length > 0 ||
            a.cardVersion !== undefined ||
            a.ownerVerified === true ||
            (a.note !== undefined && a.note.length > 0) ||
            (a.person !== undefined && a.person.length > 0) ||
            (a.name !== undefined && a.name.length > 0) ||
            (a.until !== undefined && a.until.length > 0)
          ) {
            throw notDone(
              "`unschedule` comes alone with `options: []` and no `cardVersion`."
            );
          }
          return unscheduleWithResult(ref);
        }
        return answerWithResult(ref, { ...a, sendAtOnce: true }, call);
      }
      if (
        call.isMacApp === true &&
        stored?.options.some(
          (o) => o.unlocksHost === true && a.options.includes(o.id)
        ) === true
      ) {
        throw notDone("Only his phone can unlock the computer.");
      }
      if (stored && isOwnerComposedMessage(stored) && !isOwnersApp(call)) {
        throw new Refused("not_done", TYPED_ANSWER_REFUSAL);
      }
      if (
        edit !== undefined ||
        (revise !== undefined && revise.length > 0) ||
        stopRevise === true
      ) {
        // His edit or change comes alone: never silently beside a pick, an undo or a mark.
        if (
          [edit, revise, stopRevise].filter(Boolean).length > 1 ||
          a.options.length > 0 ||
          a.ownerVerified === true ||
          (a.note !== undefined && a.note.length > 0) ||
          (a.person !== undefined && a.person.length > 0) ||
          (a.name !== undefined && a.name.length > 0) ||
          (a.until !== undefined && a.until.length > 0) ||
          undo === true ||
          rate !== undefined
        ) {
          throw notDone("`edit`, `revise` or `stopRevise` comes alone.");
        }
        if (stopRevise === true) {
          return stopRevision(ref);
        }
        if (revise !== undefined && revise.length > 0) {
          return reviseDraftWithVersion(ref, revise, a.cardVersion);
        }
        if (edit !== undefined) {
          return editDraftWithVersion(ref, edit, a.cardVersion);
        }
      }
      if (undo === true || rate !== undefined) {
        return afterAnswer(ref, { rate, undo });
      }
      reportToDeveloper(LIFE_STATE_DIR, {
        event: "feature_used",
        feature: "card_answered",
        callerKind: call.isHisPhone === true ? "phone" : "connector",
      });
      return answerWithResult(ref, a, call);
    },
    says: [
      "Record the owner's answer to one card from `read_pending_owner_requests`, as {{owner}} gave it in this chat; Life acts on it at once: `ref`, `options` (ids {{owner}} picked; none for words alone), `note` ({{owner}}'s words), what the option `takes`. {{owner}}'s pick of a draft's `outgoing` option is what sends it, exactly as shown; other options may add an event or end a step, as their marks say (`fetch(\"ask/options\")`). Alone: `options: [\"later\"]`, `edit`, `revise`, `rate` or `undo`. Pass the card's `cardVersion`.",
      [
        "Record the owner's answer to a request listed by `read_pending_owner_requests`, only as {{owner}} gave it in this chat (pass each card's `cardVersion` back with an acting answer): `ref`, `options` (the ids of the options {{owner}} picked, matched by their `label`: one for Life's own requests; an agent question may take several, or none when {{owner}} answered in {{owner}}'s own words, which go to its agent), `note` ({{owner}}'s words, verbatim; on a your move's `start`, the goal {{owner}} saw, so leave it out unless {{owner}} restated the goal), and what the option `takes`: `person`",
        "(`person:<id>`, or a name Life knows), `name` (a new person's or organization's name), or `note`. Life acts on it at once and returns the lines written. An agent question's asker is told; {{owner}}'s pick of a draft's one `outgoing` option alone sends that draft, exactly, into its chat (only on {{owner}}'s own answer in this chat); what the other option marks do: `fetch(\"ask/options\")`. Each alone: `options: [\"later\"]`, {{owner}}'s Later (with `until`, {{owner}}'s own time; without, Life picks; it shows",
        'as `later` in `read_life_conversation`); a draft\'s `edit` (`{"bubbles": [{"i", "text", "translation"?}]}`, each bubble {{owner}} changed, `i` 0 for one message: {{owner}}\'s words on the same card, files, reply and destination kept;',
        'returns `kind` `edited`, the same `ref` and its new `cardVersion`, the one to answer with next) or `revise: "<{{owner}}\'s words>"` ({{owner}}\'s "Change something…", to its agent; returns `kind` `revising`; `stopRevise: true` takes that change back: the draft stays as it is); on an answered request, `rate` or `undo` as `read_life_conversation` offers them (`undo` first deletes a sent message for everyone where its chat allows it now: `changed.deleted`).',
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
