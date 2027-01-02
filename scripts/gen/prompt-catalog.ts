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
  { group: "Messaging", subgroups: ["Replies", "Chat filters"] },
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
      "Each `style`, `sensitive`, and effectless standing instruction of the owner's in force, read fresh on every request (`readInForce`).",
    before: "No owner rule: `{{owner}}` filled.",
    hasOwnerRule: false,
    title: "Life's voice (`lifeVoice`, `memory/matters/instructions.ts`)",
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
  "agent-service-brief": {
    frame: "brief",
    input:
      "Parts on: full own Life (`ownLife`), read-only (`reads`) or a second one (`otherLife`), `workerSubject` for workers. Fills: its `id` and the `recipientRule`. Before it, the agent's own brief.",
    subgroup: "Briefs",
    when: "Every registered worker session, including forwarded quotes and host access on full turns, after its own brief (`contractOf`, `rulesOf`, `agent-service/assignments/agent-packet.ts`).",
  },
  "approvals-preference": {
    frame: "voice",
    subgroup: "Briefs",
    when: "Every full-power turn of the main session or a worker on the owner's own Life, until the owner's own Approvals wording replaces it (`approvalsDefault`, `readInForce`).",
  },
  "answer-first": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Answer and evidence guidance in the main session’s `answerFirst` fill (`readMainBrief`, `agent-service/assignments/agent-packet.ts`).",
  },
  "ask-admin-page": {
    frame: "brief",
    subgroup: "Cards",
    when: 'An agent opens the `admin` need\'s page with `fetch("ask/admin")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-browser-page": {
    frame: "brief",
    input:
      "Fills: the longest wait in minutes (`{{minutes}}`), the owner's name (`{{owner}}`).",
    subgroup: "Cards",
    when: 'An agent opens the `browser` need\'s page with `fetch("ask/browser")` (`needPageOf`, `memory/asks/needs.ts`).',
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
  "ask-pages": {
    frame: "brief",
    input:
      "One page for each heading: `draft`, `options`, `payment`, `plan`, `visual`. Fills: the `recipientRule`, the `answerIcons`, the `lifeActIcons`.",
    subgroup: "Cards",
    when: 'An agent opens a page of the ask contract with `fetch("ask/<name>")` (`readAskPage`, `memory/owner-requests/owner-request-pages.ts`).',
  },
  "ask-push-page": {
    frame: "brief",
    input: "Fill: the owner's name (`{{owner}}`).",
    subgroup: "Cards",
    when: 'An agent opens the card\'s `push` page with `fetch("ask/push")` (`readAskPage`, `memory/owner-requests/owner-request-pages.ts`).',
  },
  "ask-qr-page": {
    frame: "brief",
    subgroup: "Cards",
    when: 'An agent opens the `qr` need\'s page with `fetch("ask/qr")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-sign-in-page": {
    frame: "brief",
    input: "Fill: the owner's name (`{{owner}}`).",
    subgroup: "Cards",
    when: 'An agent opens the `signin` need\'s page with `fetch("ask/signin")` (`needPageOf`, `memory/asks/needs.ts`).',
  },
  "ask-visual-backfill": {
    input:
      "Input: the open request's `title`, `question`, `context`, `options`, `needs`, `hasDraft`, `draftTo`, `matter`, `subject`, and `allowedRefs`.",
    subgroup: "Cards",
    when: "On host startup and watcher ticks for open agent requests without a visual (`backfillOpenAskVisuals`, `memory/owner-requests/ask-visual-backfill.ts`).",
  },
  "connector-instructions": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Every client of the connector, at its start: the rules every tool shares, said once (`createMcp`, `host/http/mcp.ts`).",
  },
  "owner-request-rules": {
    frame: "brief",
    input:
      "Fills: the self-check (`selfCheck`), the `changes`, the kinds of need (`needKinds`) and `doneSeenBy`.",
    subgroup: "Cards",
    when: "Every tool that asks a card shows it: the connector's and the door's `submit_request_for_owner`, and `fetch(\"ask/owner_request\")` (`OWNER_REQUEST_RULES`, `memory/owner-requests/owner-request-pages.ts`).",
  },
  "owner-request-self-check": {
    frame: "brief",
    subgroup: "Cards",
    when: "First in the card's rules, and in the preview of a card an agent asks (`OWNER_REQUEST_SELF_CHECK`, `memory/owner-requests/owner-request-pages.ts`; `memory/owner-requests/owner-request-preview.ts`).",
  },
  "eval-judge": {
    input:
      "Input: the `facts` to judge and the memory's lines (`memoryLines`).",
    subgroup: "Evals",
    when: "Only in evals and benches (`judge`, `memory/runs/tally.ts`; `scripts/evals/fact-eval.ts`).",
  },
  "event-message": {
    frame: "brief",
    subgroup: "Briefs",
    when: "A client lists the connector's events: the `message.received` event's description (`eventTypes`, `events/events.ts`).",
  },
  "event-revision-asked": {
    frame: "brief",
    subgroup: "Cards",
    when: "An agent's card he asked to change: the `requestForOwner.revision_asked` event's line (`OWNER_REQUEST_EVENT_OF`, `events/events.ts`).",
  },
  "first-turn": {
    frame: "brief",
    input: "Parts on: who gave it (`owner`).",
    subgroup: "Briefs",
    when: "An assignment's first turn, in its packet (`firstTurnOf`, `agent-service/assignments/first-turns.ts`).",
  },
  "host-access": {
    frame: "brief",
    input:
      "Parts on: `main` or `worker`. Fills: the `host` (macOS or Windows).",
    subgroup: "Briefs",
    when: "On the owner's own Life, in the instructions of every full turn, main session and workers alike, never a read-only one (`instructionsOf`, `agent-service/runtimes/t3/t3-runtime.ts`).",
  },
  "import-keep": {
    input:
      "Input: the `assistant`'s name and its `conversations` (`id`, `title`, `text`). Context: the owner and their areas.",
    subgroup: "Imports",
    when: "On `life import <file or folder>` of an assistant chat export (`importFolder`, `memory/intake/imports.ts`).",
  },
  "life-first-message": {
    input:
      "Input: `now` with its weekday, `today`, his `situation`, the open `matters`, his agents' open cards (`waitingForAnswer`: `firstMessage` in `DRAFT_READERS`, none on a sensitive subject), what he owes on none (`owed`), what was `noted` since yesterday on none of these, what Life `said` first before and what he did next, his last `asks` and today's, his standing `instructions`, his `interruptions` level, the `moment`, open `reminders`, which open cards `notified` his phone and which reminders `rang` today, what Life `told` him now before, and `mayWrite`. Context: `me`, `areas`, Life's `voice`.",
    subgroup: "Matters",
    when: "Last in the day pass and the night, step `first message`: when nothing is prepared, what is prepared no longer holds, a matter, card or owed record or its deadline is new, or what the call is shown changed and two hours passed (`prepareFirstMessage`, `host/life-thread/first-message.ts`); also `life memory first-message`, a dry run.",
  },
  "life-voice": {
    frame: "voice",
    subgroup: "Briefs",
    when: "Every agent request uses the current preference or the corresponding default once (`lifeVoice`, `readInForce`).",
  },
  "live-voice": {
    frame: "brief",
    input:
      "Input: `instructions` (`LIVE_VOICE_PROMPT`, the last 6 exchanges from `readLifeConversation`); no names: the voice looks one up as it hears it (`lookUpNameForVoice`).",
    subgroup: "Briefs",
    when: "When a live voice conversation opens (`readLiveVoiceContext`, `host/http/live-voice/live-voice-context.ts`).",
  },
  "main-session": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The main session’s environment, tool acquisition, authority, phone components and continuity options (Ask Life), read at each open and dispatch (`readMainBrief`, `agent-service/assignments/agent-packet.ts`).",
  },
  "main-session-carried": {
    frame: "brief",
    input:
      "Fills: what was said before this session (`exchanges`, oldest first, as much as fits): per entry `asked`, the newest ones' `answered`, what it `changed`, how it `ended` without an answer, `files`, or what an agent posted; and what is `open`: handed work owed, cards waiting on him.",
    subgroup: "Briefs",
    when: "A fresh main session's first message, before his ask (`carriedOf`, `agent-service/main-session/main-session-fresh.ts`).",
  },
  "main-session-health": {
    frame: "brief",
    input:
      "Only confirmed issues, with versions and confirmation location, provider families or messaging reach.",
    subgroup: "Briefs",
    when: "On a main-session ask or steer with fresh problems observed by background checks.",
  },
  "main-session-steer": {
    frame: "brief",
    input: "After it, his new message.",
    subgroup: "Briefs",
    when: "His words that come while the main session's turn runs, steered into it (`steeredOf`, `agent-service/main-session/main-session-prompt.ts`).",
  },
  "matter-briefing": {
    input:
      "Input: the open matter's name, goal, body, status, deadline, next step, visible people, sources and steps, unknowns and watch, its open `requests` and `allowedRefs`.",
    subgroup: "Matters",
    when: "Every 5 minutes and as a request opens or closes, for each open matter whose words or requests changed or one of whose days passed (`writeMatterBriefingsNow`, `host/matters/matter-briefing-inputs.ts`).",
  },
  "memory-appointments": {
    input:
      "Input: `held` appointments, upcoming `observations`, the owner's zone (`here`), `today`.",
    subgroup: "Matters",
    when: "Night step `appointments`, while `appointmentsCalendar` is on; also `life memory appointments`.",
  },
  "memory-arrival-appointment": {
    input:
      "Input: the unit's new `lines`, their first and last day (`firstDay`, `lastDay`), the owner's zone (`here`), and optional upcoming `held` appointments.",
    subgroup: "Arrivals",
    when: "By day, on each arrival the matter pipeline reads, while `appointmentsCalendar` is on (`runAppointmentReads`, `memory/observer/matter-arrival.ts`).",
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
  "memory-learned-skills": {
    input:
      "Input: `feedback` (new owner feedback since the cursor), `recentDrafts` (the drafts he changed or replaced in the two weeks before, only beside a new one), `existing` learned skills, active `instructions`, and `now`.",
    subgroup: "Night reading",
    when: "Night step `learned skills`, at most one bounded tool-free call when new owner feedback exists (`learnSkills`, `memory/observer/learn-skills-writer.ts`).",
  },
  "memory-matter-observer": {
    input:
      "Input: the `items` (with optional `chatState`), the `matters` they touch, the open index (`openIndex`), `projects`, earlier read results (`reads`), the owner's standing instructions in words (`instructions`), rounds left (`roundsRemaining`); optional `learnedSuggestions` (`index`, `read`) when active learned skills match the batch; when at least one meaning wait is open, `meaningWaits` (`id`, `meaning`, optional `person`, `since`).",
    subgroup: "Arrivals",
    when: "On each arrival chunk, in rounds; on each matter an episode shows to be behind (`showEpisodesToMatters`); and in the night's matter sweep (`sweepMatters`), with no `items`.",
  },
  "memory-meaning-waits": {
    input:
      "Input: skipped arriving `items` (`ref`, `at`, `channel`, optional `chat`, `text`), open `meaningWaits` (`id`, `meaning`, optional `person`, `since`), and `now`.",
    subgroup: "Arrivals",
    when: "On items the arrival gate skips (voice the owner did not speak in, automated mail, groups not naming the owner) while at least one meaning wait is open (`observeMeaningOnly`, `memory/observer/meaning-waits.ts`).",
  },
  "memory-matters-behind": {
    input:
      "Input: open `matters` (title, goal, next step, the day of its newest words), 20 a call; `accounts`, the episodes to read them against; `now`.",
    subgroup: "Matters",
    when: "By day after each pass with a new or changed episode, against those; at night against the whole window (`showEpisodesToMatters`).",
  },
  "memory-mentions": {
    input:
      "Input: a one-to-one chat's exchange `lines`, with the person's `name` and `relation` (`with`).",
    subgroup: "People",
    when: "Night step `exchange reads` (`memory/people/exchange-reads.ts`).",
  },
  "memory-owner-step-look": {
    input:
      "Input: the owner `steps` on no matter (`words`, `notes`, `due`, the line each came from), every open matter (`matters`), earlier read results (`reads`), the owner's standing instructions in words (`instructions`), reads and rounds left; on a second try, why code refused each step's verdict (`refused`).",
    subgroup: "Matters",
    when: "Night step `matters`, before the held arrivals and the sweep, for owner steps new or changed since their last look (`lookAtOwnerSteps`, `memory/observer/owner-step-look.ts`); also `life memory look-at --owner-steps`.",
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
    when: "Day pass and night step `project situations`; also `life memory project-situations`.",
  },
  "memory-rule-matches": {
    input:
      "Input: the open `matters` and the new `rule` (`said`, `scope`, `text`).",
    subgroup: "Matters",
    when: "When the owner records a rule (`apply_owner_instruction` or the terminal → `applyInstruction` → `applyRuleToOpenMatters`, `memory/matters/apply-instruction.ts`); also `life memory rule-matches` on a copy.",
  },
  "memory-owner-situation": {
    input:
      "Input: the owner's episodes, facts, page, persona and date, plus eligible wording from earlier today for phrasing only.",
    subgroup: "People",
    when: "Day pass and night step `situations`, for the owner. Ask Life receives the full situation and subsequent amendments.",
  },
  "memory-situation": {
    input:
      "Input: the person's `episodes` (the last ten days' with their `facts`), `page`, `persona`, `story`, `today`. Context: the directory.",
    subgroup: "People",
    when: "Day pass and night step `situations`; for other people and organizations.",
  },
  "memory-voice-naming": {
    input:
      "Input: the `day`, `lines` of unnamed voices, `calls`, `messages`, candidate `people`, the `place`, the `voices`.",
    subgroup: "Night reading",
    when: "While `voiceNaming` is on: by day by the watcher (`nameVoicesOnArrival`), and at night inside `conversation summaries`.",
  },
  "hey-life-request-end": {
    input:
      "Input: the words heard since the wake as numbered `lines` (`line`, `text`), nothing else.",
    subgroup: "Arrivals",
    when: 'While a "Hey Life" ask listens (on his phone\'s `read_hey_life_request_end`) and before an initial wake-word ask runs on the live or batch path (`host/status/hey-life-request-end.ts`), on the instant tier, at most 3 seconds, once.',
  },
  "message-file-description": {
    input:
      "Input: the `files` (`id`, `name`, `type`, `pages`), each image attached (a scanned PDF: its first pages).",
    subgroup: "Files and photos",
    when: "By day on arrival (`describeFilesOnArrival`), at night for recent files (`gather`), and in an Instagram import.",
  },
  "messaging-chat-filters": {
    input:
      "Input: his chat filters that are on, in his words, and up to 15 chats: name, app, how many people, who Life knows them as, and the last 12 messages, oldest first.",
    subgroup: "Chat filters",
    when: "Each minute in the watcher while a chat filter is on, for chats with news or not yet asked about a filter (`host/watcher/chat-filter-reader.ts`), at most 20 calls an hour.",
  },
  "messaging-translate-received": {
    input:
      "Input: the target language, the languages he reads, and a stretch of one chat oldest first, each message to translate with an `id`.",
    subgroup: "Replies",
    when: "In the watcher, when a message in a language he doesn't read arrives in a chat he follows, or when he opens a chat with one not translated yet (`host/watcher/message-translator.ts`).",
  },
  "messaging-translate": {
    input:
      "Input: his text, the target language, the chat's communication style and its last 10 messages oldest first.",
    subgroup: "Replies",
    when: "On his tap of Send in a chat he writes to in another language, for him to read over before it goes (`adapt_message_to_chat_language`, `host/messaging/translate-text.ts`).",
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
  "person-now": {
    input:
      "Input: the page's `name`, `kind`, its shown `texts` (its situation, an organization's projects), `today`, and `instructions`, the owner's standing instructions that reach a page, when there are any.",
    subgroup: "People",
    when: "The watcher's `watch.person-now`: at host start and every 5 minutes, only for a page whose shown texts or instructions changed (`writePersonNowPages`, `host/matters/person-now-inputs.ts`).",
  },
  "person-portrait": {
    input:
      "Input: the person's `name`, `material` (their closed `months` with quotes and who wrote each, `story`, `persona` and `daysByYear`), `today`, and `instructions`, the owner's standing instructions that reach a page, when there are any.",
    subgroup: "People",
    when: "The watcher's `watch.person-portrait`: at host start and every 5 minutes, only for a person whose months, story, persona, counted days or instructions changed, and only on Claude (`writePersonPortraits`, `host/matters/person-portrait-inputs.ts`).",
  },
  "photo-description": {
    frame: "local",
    subgroup: "Files and photos",
    when: "Every 10 minutes by the watcher, while `describePhotos.from` is set (`describeNew`).",
  },
  "send-guard-t3-refusal": {
    frame: "brief",
    subgroup: "Briefs",
    when: "When the send guard refuses a non-task call on Life's embedded `t3-code` MCP server (`t3RefusalOf`, `agent-service/runtimes/tool-guard.ts`).",
  },
  "reminder-judge": {
    frame: "brief",
    input:
      "The session's standing text; its first message holds the `reminder`, what came (the events' facts) and now with his moment (`reminderPacketOf`, `agent-service/assignments/reminder-packet.ts`).",
    subgroup: "Briefs",
    when: "A turn of the reserved `reminders` agent: something his reminder waits for came, or its time to look (`wakeDue`). It ends with `settle_reminder`.",
  },
  "draft-ask": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Added to his ask's message when a chat page asked for a draft (`draftAskLinesOf`, `agent-service/main-session/main-session-prompt.ts`): the sparkle, a suggestion he picked, or his own words on what it should be about.",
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
  "worker-brief": {
    frame: "brief",
    subgroup: "Briefs",
    when: "When the agent service registers a worker itself, for his words to an agent that ended while none stands (`readWorkerBrief`, `agent-service/assignments/role-agents.ts`).",
  },
};
