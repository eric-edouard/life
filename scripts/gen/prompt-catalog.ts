// The prompt catalog's hand-written part (docs/glossary.md): each prompt's group, frame and when it runs, read by
// `prompts-doc.ts` to write docs/prompts.md.
/** The groups in the order the page shows them: memory first, then agents, then Messaging, each with its subgroups. */
export const GROUPS = [
  {
    group: "Memory",
    subgroups: [
      "Arrivals",
      "Night reading",
      "People",
      "Matters",
      "Files and photos",
      "Imports",
      "Evals",
    ],
  },
  { group: "Agents", subgroups: ["Briefs", "Cards"] },
  { group: "Messaging", subgroups: ["Replies"] },
] as const;

export type Subgroup = (typeof GROUPS)[number]["subgroups"][number];

/** How a prompt reaches the model: what its loader puts before and after its text. Shown once, linked from each prompt. */
export const FRAMES = {
  ask: {
    after:
      "A `<context>` JSON block when the call has one (it holds the owner's `mayKeep` text, and the `mayKeep` part is on, when the owner set it and the prompt has the part: `memory/runs/run.ts`). The user message is the call's input as JSON, then any images.",
    before:
      "The owner rule (`OWNER_RULE`), then the prompt with the parts of add-ons that are off, and the call parts not on, cut out; `{{owner}}` and `{{language}}` filled.",
    hasOwnerRule: true,
    title:
      "A model call (`askOnce`, `models/llm.ts`; `promptText`, `models/prompt-parts.ts`)",
  },
  brief: {
    after:
      "The caller's fills: each `{{slot}}` (the recipient rule, Life's voice, the block guide and the like) written by code; his words come in each message after it.",
    before:
      "No owner rule: the text with only the parts its caller names on; `{{owner}}` filled (the two whole briefs open with their own line of who `{{owner}}` is).",
    hasOwnerRule: false,
    title: "An agent's standing text (`briefText`, `models/prompt-parts.ts`)",
  },
  local: {
    after: "One photo; no context and no JSON input.",
    before:
      "As a model call: the owner rule and the same fills. It runs on the Mac's own describer, never the owner's provider (`models/describer.ts`).",
    hasOwnerRule: true,
    title:
      "A photo on the Mac (`describeNew`, `host/watcher/watch-jobs.ts`; `host/watcher/describe-photos.ts`)",
  },
  voice: {
    after:
      "Each `style` and `sensitive` instruction of the owner's in force, read fresh on every request (`inForceOf`).",
    before: "No owner rule: `{{owner}}` filled.",
    hasOwnerRule: false,
    title: "Life's voice (`lifeVoice`, `memory/ledger/instructions.ts`)",
  },
} as const;

export interface Entry {
  /** How it reaches the model; a model call when left out. */
  frame?: keyof typeof FRAMES;
  /**
   * What a call shows the model besides the frame: its input and context; empty when the frame says it all. Each input
   * key, part and fill in backticks: checked against the prompt's own callers (`readShownWords`), never the whole code.
   */
  input?: string;
  subgroup: Subgroup;
  /** When it runs: the trigger, schedule or condition. */
  when: string;
}

/** Every prompt, by its name without version. */
export const CATALOG: Record<string, Entry> = {
  "answer-first": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The main session's brief opens with it how an answer to his ask begins, as its `answerFirst` fill (`readMainBrief`, `agent-service/main-session/main-session-prompt.ts`).",
  },
  "ask-access-page": {
    frame: "brief",
    subgroup: "Cards",
    when: 'An agent opens the `access` need\'s page with `fetch("ask/access")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-account-page": {
    frame: "brief",
    subgroup: "Cards",
    when: 'An agent opens the `account` need\'s page with `fetch("ask/account")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-apify-page": {
    frame: "brief",
    input: "Fill: the run cap (`apifyRunMaxUsd`).",
    subgroup: "Cards",
    when: 'An agent opens the `apify` need\'s page with `fetch("ask/apify")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-pages": {
    frame: "brief",
    input:
      "One page for each heading: `draft`, `options`, `payment`, `plan`. Fills: the `recipientRule`, the `answerIcons`, the `lifeActIcons`.",
    subgroup: "Cards",
    when: 'An agent opens a page of the ask contract with `fetch("ask/<name>")` (`readAskPage`, `memory/owner-requests/owner-request-pages.ts`).',
  },
  "ask-qr-page": {
    frame: "brief",
    subgroup: "Cards",
    when: 'An agent opens the `qr` need\'s page with `fetch("ask/qr")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "caretaker-brief": {
    frame: "brief",
    input:
      "Parts on: `lifeWork` on his own Life with Life work threads, else `audit`. Fill: Life's developer contact (`developerContact`).",
    subgroup: "Briefs",
    when: "The caretaker's brief, read fresh for each session (`caretakerBriefOf`, `agent-service/assignments/role-agents.ts`; `rulesOf`).",
  },
  "caretaker-first-turn": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The caretaker's first turn on an assignment (`firstTurnOf`, `agent-service/assignments/first-turns.ts`).",
  },
  "connector-instructions": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Every client of the connector, at its start: the rules every tool shares, said once (`createMcp`, `host/http/mcp.ts`).",
  },
  "decision-rules": {
    frame: "brief",
    input:
      "Fills: the self-check (`selfCheck`), the `changes`, the kinds of need (`needKinds`) and `doneSeenBy`.",
    subgroup: "Cards",
    when: "Every tool that asks a card shows it: the connector's and the door's `submit_request_for_owner`, and `fetch(\"ask/decision\")` (`DECISION_RULES`, `memory/owner-requests/owner-request-pages.ts`).",
  },
  "decision-self-check": {
    frame: "brief",
    subgroup: "Cards",
    when: "First in the card's rules, and in the preview of a card an agent asks (`DECISION_SELF_CHECK`, `memory/owner-requests/owner-request-pages.ts`; `memory/owner-requests/owner-request-preview.ts`).",
  },
  "desk-brief": {
    frame: "brief",
    input:
      "Parts on: own Life or a second one (`ownLife`, `otherLife`), its reads (`secondLifeReading`), repos it may post on (`agentPostRepos`), Apify (`apify`). Fills: its `id`, Life's voice (`lifeVoice`), the `recipientRule`, the `repos`, the `signature`. Before it, the agent's own brief.",
    subgroup: "Briefs",
    when: "Every session of a registered agent, after its own brief (`contractOf`, `rulesOf`, `agent-service/assignments/agent-packet.ts`).",
  },
  "desk-gate": {
    input:
      "Input: the `card` (`title`, `question`, `draft`, `options`, `recommended`, `deadline`, `context`), the owner's `instructions`, `now`, its `state` and `waiting`.",
    subgroup: "Cards",
    when: "On the desk's tick, for each card an agent left pending, before it reaches the owner (`gateDecisions`, `agent-service/agent-service-cycle.ts`).",
  },
  "eval-judge": {
    input:
      "Input: the `facts` to judge and the memory's lines (`memoryLines`).",
    subgroup: "Evals",
    when: "Only in evals and benches (`judge`, `memory/runs/tally.ts`; `scripts/evals/fact-eval.ts`, `scripts/evals/question-cases.ts`).",
  },
  "event-message": {
    frame: "brief",
    subgroup: "Briefs",
    when: "A client lists the connector's events: the `message.received` event's description (`eventTypes`, `events/events.ts`).",
  },
  "event-revision-asked": {
    frame: "brief",
    subgroup: "Cards",
    when: "An agent's card he asked to change: the `decision.revision_asked` event's line (`DECISION_EVENT_OF`, `events/events.ts`).",
  },
  "first-turn": {
    frame: "brief",
    input:
      "Parts on: who gave it (`desk` or `owner`) and his mode on the matter (`out`, `prepare`, `tell`).",
    subgroup: "Briefs",
    when: "An assignment's first turn, in its packet (`firstTurnOf`, `agent-service/assignments/first-turns.ts`).",
  },
  "import-keep": {
    input:
      "Input: the `assistant`'s name and its `conversations` (`id`, `title`, `text`). Context: the owner and their areas.",
    subgroup: "Imports",
    when: "On `life import <folder>` of an assistant chat export (`importFolder`, `memory/intake/imports.ts`).",
  },
  "life-voice": {
    frame: "voice",
    subgroup: "Briefs",
    when: "Every agent request: in the desk agent's standing brief and first in what holds on each request (`lifeVoice`, `inForceOf`).",
  },
  "life-work-opening": {
    frame: "brief",
    input: "After it, the sender's brief.",
    subgroup: "Briefs",
    when: "Each message Life sends one of his Life work threads in T3 (`handLifeWork`, `agent-service/t3/life-work.ts`).",
  },
  "main-session": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The main session's rules (Ask Life), read at each open and dispatch (`readMainBrief`, `agent-service/assignments/agent-packet.ts`).",
  },
  "main-session-carried": {
    frame: "brief",
    input:
      "Fill: his last exchanges before this session (`exchanges`), each as JSON with `answered`, `asked` and `files` when it had some.",
    subgroup: "Briefs",
    when: "A fresh main session's first message, before his ask (`carriedOf`, `agent-service/main-session/main-session-fresh.ts`).",
  },
  "main-session-steer": {
    frame: "brief",
    input: "After it, his new message.",
    subgroup: "Briefs",
    when: "His words that come while the main session's turn runs, steered into it (`steeredOf`, `agent-service/main-session/main-session-prompt.ts`).",
  },
  "matter-words": {
    frame: "brief",
    subgroup: "Briefs",
    when: "His words in a matter's conversation while no agent works on the matter, after the line saying so (`tellMatter`; `agent-service/main-session/main-session-prompt.ts`).",
  },
  "memory-appointments": {
    input:
      "Input: `held` appointments, upcoming `observations`, the owner's zone (`here`), `today`.",
    subgroup: "Matters",
    when: "Night step `appointments`, while `appointmentsCalendar` is on; also `life memory appointments`.",
  },
  "memory-arrival-appointment": {
    input:
      "Input: the unit's new `lines`, their first and last day (`firstDay`, `lastDay`), the owner's zone (`here`).",
    subgroup: "Arrivals",
    when: "By day, on each arrival the matter pipeline reads, while `appointmentsCalendar` is on (`runAppointmentReads`, `memory/matters/matter-arrival.ts`).",
  },
  "memory-chat-style": {
    input:
      "Input: the chat's name and its newest messages (at, source, who, text). Context: the owner and their areas.",
    subgroup: "People",
    when: "On a style want (`host/watcher/style-refresh.ts`): a draft into a group or a chat with no paged person found no style; then on events (his sends in it, 30 new messages), at most once a day.",
  },
  "memory-closeness": {
    input:
      "Input: `people` with their `relation` and contact tallies, `today`. Context: the owner and their areas.",
    subgroup: "People",
    when: "Night step `closeness`.",
  },
  "memory-communication-style": {
    input:
      "Input: the `person`'s name and sampled messages (`chat`, `mail`; each `at`, `source`, `who`, `text`). Context: the owner and their areas.",
    subgroup: "People",
    when: "Night step `communication styles`; on a style want or an event for a person or a mail address (`host/watcher/style-refresh.ts`).",
  },
  "memory-conversation-summary": {
    input:
      "Input: the `day`, the conversation part's `lines` and `people`, the `previous` part's summary, a word budget (`words`).",
    subgroup: "Night reading",
    when: "Night step `conversation summaries`, for each conversation recorded in person.",
  },
  "memory-day-record": {
    input:
      "Input: the `day` and its `weekday`, its lines (`day_lines`), the owner's `projects`, `earlier` records.",
    subgroup: "Night reading",
    when: "Night step `day records`, for each closed day.",
  },
  "memory-episodes": {
    input:
      "Input: the `day`, `earlier` episodes, people `involved`, `stays`, `units` with their text, the `unknown` senders. Context: the directory (owner, areas, close people, projects), people's emails and topics.",
    subgroup: "Night reading",
    when: "Night step `episodes`, over the units new since its cursor.",
  },
  "memory-extract": {
    input:
      "Input: `episodes` with their `units`' numbered `lines`, refs `involved`, earlier facts (`prior`). Context: the directory.",
    subgroup: "Night reading",
    when: "Night step `extract`, after episodes.",
  },
  "memory-history-month": {
    input:
      "Input: one `month`'s exchanges, or in-person summaries, with one person (`lines`, `with`), its `part` of `parts`.",
    subgroup: "People",
    when: "Night step `histories`, with the `histories` add-on; also `life memory histories --force`. `inPerson` is on when the month holds in-person summaries.",
  },
  "memory-history-story": {
    input:
      "Input: the person's name (`with`), their closed `months`' readings, the year it runs to (`through`).",
    subgroup: "People",
    when: "Night step `histories`, after a person's months.",
  },
  "memory-icons": {
    input:
      "Input: `items`, each a matter (`matter`, `goal`) or an ask (`ask`, `wantsLine` for a step). Context: the icons allowed.",
    subgroup: "Matters",
    when: "Night step `icons`; by day by the watcher for open matters and asks with none (`pickIconsOnArrival`).",
  },
  "memory-matter-filter": {
    input:
      "Input: the new `items` (`at`, `channel`, `people`, `text`), `now`, the open matters' index (`openMatters`), the owner's `rules`.",
    subgroup: "Arrivals",
    when: "First stage on every arrival (mail, chat, voice) by the watcher; at night for held arrivals (`screenHeldArrivals`); on a `catch` rule (`startCatchUp`).",
  },
  "memory-matter-observer": {
    input:
      "Input: the `items`, the `matters` they touch, the open index (`openIndex`), `projects`, earlier read results (`reads`), the owner's `rules`, rounds left (`roundsRemaining`).",
    subgroup: "Arrivals",
    when: "After the filter passes a chunk, in rounds; and in the night's matter sweep (`sweepMatters`).",
  },
  "memory-matter-situation": {
    input:
      "Input: the `matter`'s `steps` and `open` cards, each with its own words, `later` observations. Context: the owner and their areas.",
    subgroup: "Matters",
    when: "Night step `matter situations`.",
  },
  "memory-mentions": {
    input:
      "Input: a one-to-one chat's exchange `lines`, with the person's `name` and `relation` (`with`).",
    subgroup: "People",
    when: "Night step `exchange reads` (`memory/people/exchange-reads.ts`).",
  },
  "memory-pages": {
    input:
      "Input: the `page`, its `sections` and `existing` lines, `observations` and what they cite (`cited`), people `involved`, the owner's lines (`owner`), `today`. Context: the directory.",
    subgroup: "Night reading",
    when: "Night step `pages`, for each page with new observations.",
  },
  "memory-persona": {
    input:
      "Input: the `person`, `counts`, message `days`, `recorded` speech, their `page`. Context: the owner and their areas.",
    subgroup: "People",
    when: "Night step `personas`, with the `personas` add-on; also `life memory personas`.",
  },
  "memory-project-situation": {
    input:
      "Input: the project's `entry`, its `matters` (`status`, steps), `today`. Context: the owner and their areas.",
    subgroup: "Matters",
    when: "Night step `project situations`; also `life memory project-situations`.",
  },
  "memory-rule-matches": {
    input:
      "Input: the open `matters` and the new `rule` (`said`, `scope`, `text`).",
    subgroup: "Matters",
    when: "When the owner records a rule (`apply_owner_instruction` or the terminal → `applyInstruction` → `applyRuleToOpenMatters`, `memory/ledger/apply-instruction.ts`); also `life memory rule-matches` on a copy.",
  },
  "memory-situation": {
    input:
      "Input: the person's `episodes`, `page`, `persona`, `story`, `today`. Context: the directory.",
    subgroup: "People",
    when: "Night step `situations`.",
  },
  "memory-voice-naming": {
    input:
      "Input: the `day`, `lines` of unnamed voices, `calls`, `messages`, candidate `people`, the `place`, the `voices`.",
    subgroup: "Night reading",
    when: "While `voiceNaming` is on: by day by the watcher (`nameVoicesOnArrival`), and at night inside `conversation summaries`.",
  },
  "message-file-description": {
    input:
      "Input: the `files` (`id`, `name`, `type`, `pages`), each image attached (a scanned PDF: its first pages).",
    subgroup: "Files and photos",
    when: "By day on arrival (`describeFilesOnArrival`), at night for recent files (`gather`), and in an Instagram import.",
  },
  "messaging-quick-suggestions": {
    input:
      "Input: the chat's last 30 messages oldest first (at most 6000 characters), its communication style, group or not, the chat's language and his, the language translations go into.",
    subgroup: "Replies",
    when: "When he opens a chat he has not answered (`read_quick_suggestions`), and in `chat-sync` on an arrival no agent wakes for or after a card's send was blocked (`host/messaging/suggestion-sync.ts`); once per chat state, after the code pre-check (`suggestionNeedOf`, `host/messaging/quick-suggestions.ts`).",
  },
  "messaging-translate": {
    input:
      "Input: his text, the target language, the chat's communication style and its last 10 messages oldest first.",
    subgroup: "Replies",
    when: "On his tap of Better wording in a chat's composer (`adapt_message_to_chat_language`, `host/messaging/translate-text.ts`).",
  },
  "move-lines": {
    frame: "brief",
    input:
      "Parts on: one of `moved` (a matter moved to it, `movedLink` with its old session), `runtimeSwitched` or `backHome` (`lastSession` with its old session), `movedBrief` (a new holder's brief) or `workspaceFirst` (every move's last line). Fills: `from`, `runtime`, `link`, `name`.",
    subgroup: "Briefs",
    when: "An agent's first turn after a move or a return from a fallback, and a new holder's brief (`movedLinesOf`, `agent-service/moves/moved-lines.ts`).",
  },
  "owner-rule": {
    frame: "brief",
    input:
      "Read as written, once: the filled `{{owner}}` slot is the call's own (`OWNER_RULE`).",
    subgroup: "Briefs",
    when: "First in every model call, before the prompt (`promptText`, `models/prompt-parts.ts`).",
  },
  "photo-description": {
    frame: "local",
    subgroup: "Files and photos",
    when: "Every 10 minutes by the watcher, while `describePhotos.from` is set (`describeNew`).",
  },
  "setup-interview": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Added to his ask's message while his phone shows Life's setup question (`setupInterviewLineOf`, `agent-service/main-session/main-session-prompt.ts`).",
  },
  "spending-stop": {
    frame: "brief",
    input:
      "Fills: what the work spent (`usd`), its `stop`, the `next` stop, the two option ids (`keepGoing`, `stopHere`).",
    subgroup: "Briefs",
    when: "Inside a turn that reached its assignment's spending stop (`agent-service/owner-requests/spending-stop.ts`).",
  },
  "spending-stop-waiting": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Inside a turn whose assignment's spending stop card is still open (`spendingStopInTurn`, `agent-service/owner-requests/spending-stop.ts`): every call but the door's is refused with it.",
  },
  "t3-thread-opening": {
    frame: "brief",
    input: "After it, the agent's brief for the coding step.",
    subgroup: "Briefs",
    when: "Each T3 thread Life opens for a coding step (`agent-service/t3/t3-thread.ts`).",
  },
  "worker-brief": {
    frame: "brief",
    subgroup: "Briefs",
    when: "When the desk registers a worker itself, for his words to an agent that ended while none stands (`readWorkerBrief`, `agent-service/assignments/role-agents.ts`).",
  },
};
