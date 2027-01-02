import { z } from "zod";

import { hasAskFiles } from "../../../agent-service-reads/ask-files";
import type { ShownReminder } from "../../../agent-service-reads/reminder-reads";
import { clock } from "../../../core/clock";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { linesFrom } from "../../../core/line-stream";
import { errorOf } from "../../../core/log-line";
import { off } from "../../../core/outputs";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone } from "../../../core/refused";
import { settings } from "../../../core/settings";
import { readPluginPillBlocks } from "../../../plugins/loader";
import { BLOCKS } from "../../../wire/answer-blocks";
import type { LiveVoiceExchange } from "../../../wire/live-voice";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../../wire/main-session-wire";
import {
  ASSISTANT_ASK_HEADER,
  IN_APP_HEADER,
  isAskOf,
  MainSessionAsk,
  MainSessionAskFields,
} from "../../../wire/main-session-wire";
import { readAgentWork } from "../../agents/agent-work";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
  startOnOwnerAsk,
  WAIT_MS,
} from "../../agents/change-registered-agent";
import { readRegisteredAgents } from "../../agents/registered-agents";
import {
  AGENT_TOOL_PORT,
  LIVE_VOICE_EXCHANGE_PATH,
  MAIN_SESSION_PATH,
} from "../../connector/connector-http";
import { localKey } from "../../connector/local-key";
import { ringingAnswerOf } from "../../connector/reminder-ringing-writes";
import { isOwnersApp } from "../../connector/tool-call";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../messaging/hidden-in-life";
import { withAgentSpending } from "../../status/spending-read";
import { confirmRefusedWake } from "../../watcher/spoken-ask/wake/confirmed-wake";
import { connectorTool } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// The connector's agents: what his agents are doing (`read_registered_agents`) and his ask of the agent service
// (`change_registered_agent`). And Ask Life (his decisions of 21 Nov 2026): `ask_life`, his app's token only. It hands his words
// and his screen's refs to the agent service's main session over the agent tool server's loopback path, by the local key, and relays what the
// session streams as progress notifications; the call ends on its answer. Nothing is kept here: the agent service keeps the
// turn, and a retry under the tap's key (`life/answerKey`) asks once.

/** Where the agent service takes his words: the agent tool server's one other path, on loopback. */
const MAIN_SESSION_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${MAIN_SESSION_PATH}`;

/** No AI chosen yet: his next step is setup, never a switch he turned off. */
const setupNeeded = (): MainSessionAnswer => ({
  action: "set_up_ai",
  kind: "error",
  what: "Set up AI to ask Life questions.",
});

/** He paused automatic work himself. */
const pausedAsk = (): MainSessionAnswer => ({
  code: "agent_service_off",
  kind: "error",
  what: "Automatic work is off, so Life can’t answer.",
});

const error = (
  what: string,
  code?: "agent_service_off" | "agent_service_unreachable"
): MainSessionAnswer => ({ kind: "error", what, ...(code && { code }) });

/** Leaves what a voice answered him by itself in his chat, through the agent service, the one writer of its store. */
export async function keepVoiceExchange(
  exchange: LiveVoiceExchange,
  url = `http://127.0.0.1:${AGENT_TOOL_PORT}${LIVE_VOICE_EXCHANGE_PATH}`
): Promise<void> {
  const res = await fetch(url, {
    body: JSON.stringify(exchange),
    headers: { authorization: `Bearer ${localKey()}` },
    method: "POST",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw notDone(`the agent service refused: ${res.status}`);
  }
}

type NonAskReply = {
  done: boolean;
  ended?: boolean;
  outcome?: string;
  reminder?: ShownReminder | null;
  spoke?: boolean;
  why?: string;
};

const isNonAskReply = (value: unknown): value is NonAskReply =>
  typeof value === "object" &&
  value !== null &&
  "done" in value &&
  typeof value.done === "boolean";

const isMainSessionLine = (value: unknown): value is MainSessionLine =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  typeof value.kind === "string";

/**
 * Hands `ask` to the agent service at `url`: with words or files (each uploaded first, `POST /files`), each line it streams goes to `report` and its answer is returned; with
 * none, his Stop, his reaction or his presence (`{done, why}`). An agent service that is off, can't be reached, or ends with no
 * answer, answers an error.
 */
export async function askLifeMainSession(
  ask: MainSessionAsk,
  report: (line: MainSessionLine) => void,
  url = MAIN_SESSION_URL,
  left?: AbortSignal,
  isInApp = false,
  isFromConnectedAssistant = false
) {
  const why = off("agentService");
  if (why !== undefined) {
    if (isAskOf(ask)) {
      return settings().agentService === undefined
        ? setupNeeded()
        : pausedAsk();
    }
    return error(why, "agent_service_off");
  }
  if (ask.files && !hasAskFiles(ask.files)) {
    return error("A file of this ask is not on the Mac: attach it again.");
  }
  let res: Response;
  try {
    res = await fetch(url, {
      body: JSON.stringify(ask),
      headers: {
        authorization: `Bearer ${localKey()}`,
        ...(isInApp ? { [IN_APP_HEADER]: "1" } : {}),
        ...(isFromConnectedAssistant ? { [ASSISTANT_ASK_HEADER]: "1" } : {}),
      },
      method: "POST",
      // His phone going ends the relay, never the turn: the agent service then notifies him of the answer.
      signal: left,
      // A turn may read for minutes: the stream is its own clock.
      timeout: false,
    });
  } catch (e) {
    return error(
      `Life’s agent service can't be reached: ${errorOf(e).error}`,
      "agent_service_unreachable"
    );
  }
  if (!(res.ok && res.body)) {
    return error(
      `Life’s agent service refused: ${res.status}`,
      "agent_service_unreachable"
    );
  }
  if (!isAskOf(ask)) {
    try {
      const parsed: unknown = await res.json();
      if (!isNonAskReply(parsed)) {
        return error(
          "Life’s agent service sent an unreadable response.",
          "agent_service_unreachable"
        );
      }
      return parsed;
    } catch (e) {
      return error(
        `Life’s agent service sent an unreadable response: ${errorOf(e).error}`,
        "agent_service_unreachable"
      );
    }
  }
  try {
    for await (const text of linesFrom(res.body)) {
      // A blank line between two NDJSON records is nothing.
      const raw: unknown = text ? JSON.parse(text) : undefined;
      const line = isMainSessionLine(raw) ? raw : undefined;
      if (line?.kind === "answer") {
        return line.answer;
      }
      if (line) {
        report(line);
      }
    }
  } catch (e) {
    return error(
      `Life’s agent service stream broke: ${errorOf(e).error}`,
      "agent_service_unreachable"
    );
  }
  return error(
    "Life’s agent service ended with no answer.",
    "agent_service_unreachable"
  );
}

/** The blocks Life's components are, as the page of `ask_life` lists them. */
const BLOCK_KINDS = Object.keys(BLOCKS)
  .map((kind) => `\`${kind}\``)
  .join(", ");

/**
 * His word about his registered agents, as an ask of the agent service; through the agent tool server, never on the main session itself. Kept as the main session's act only when the agent service did or took it: an
 * unconfirmed change is said in words alone.
 */
export const CHANGE_REGISTERED_AGENT = sharedWrite({
  access: "write",
  allowedAgentRoles: ["main", "worker"],
  input: RegisteredAgentChange,
  isHisOnly: true,
  isLoadedAtStart: ["main"],
  name: "change_registered_agent",
  run: async ({ said, ...change }, caller) => {
    if (caller.agent !== undefined && change.agent === caller.agent) {
      throw notDone("an agent never changes itself.");
    }
    if (caller.can.word === "agent" && caller.isMainSession(change.agent)) {
      throw notDone("only the owner changes the main session.");
    }
    const { context, ...keyed } = change;
    if (context !== undefined && change.action !== "start") {
      throw notDone("`context` goes with a start alone.");
    }
    const words = caller.hisWords(said);
    // An agent started on his words is an ask of his, handed to it, a tapped answer too: its result comes back to him.
    const entry =
      change.action === "start" ? caller.hisWordsEntryOf(words) : undefined;
    // The same start again is one start, however Life words its note.
    const ref = caller.askLifeRefOf("change_registered_agent", {
      change: keyed,
      words,
    });
    const startedBy = caller.can.word === "agent" ? caller.agent : undefined;
    const done =
      change.action === "start" && ref !== undefined && entry !== undefined
        ? await startOnOwnerAsk(
            { ...change, action: "start", said: words },
            caller,
            { entry, ref, startedBy }
          )
        : await changeRegisteredAgent(
            { ...change, said: words },
            caller,
            WAIT_MS,
            ref !== undefined
              ? { entry, ref, startedBy, via: "ask-life" }
              : { via: "connector" }
          );
    if (["started", "handed", "done", "asked"].includes(done.state)) {
      caller.acted({
        agent: caller.agentNameOf(done.agent),
        kind: "agent",
        told: words,
      });
    }
    return done;
  },
  says: [
    "Manage {{owner}}'s registered agents (Life's durable workers) on {{owner}}'s word: `start` one on a Matter (`step`) or a new one, {{owner}}'s words its brief; `stop`, `resume`, `rename`, `change_model`; `re_point` or `hand_over` work to another Matter, agent or runtime. A new task for an existing agent is {{owner}}'s ask passed on, not a new agent. Acts within seconds; returns what it did or why not.",
    [
      "Start on a matter (`step`: the matter's id or a step's; it goes to {{owner}}'s pick, its active last worker, its project's owner, or a new worker named after the matter; {{owner}}'s words, verbatim, reach the agent as its brief), start a lasting project owner (`project`: a project id from `truth/`; returns the existing active owner if one already exists), or start a new agent (in `folder`, else a folder of its own), with `name`, `runtime`, `model`, `options` (its effort or speed), else the agent service's defaults, {{owner}}'s words its brief; `stop` or `resume` one; `re_point` it to another matter (`step`); `rename` it (`name`); `change_model`; `hand_over` (`step` with `agent`, the",
      "matter to that agent; `step` with `runtime`, the matter to a new agent of its own there; `agent` with `runtime`, the whole agent there; the new holder is told which agent or runtime it came from, with a link to the old session, and that its workspace beats what it was told, and the move's phase is then on `read_matter` or the agent's `switch`). Through the agent tool server, never on the main session itself. Recorded as {{owner}}'s ask of the agent service, which acts within seconds (Ask Life only: the same change twice in one ask is done once); returns what it did or why not. A start on {{owner}}'s ask is `handed` (assigned, not done): `next` says whether it is picked up now or waits, `result` where it goes, so there is nothing to poll.",
    ].join(" "),
  ],
});

export const AGENT_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({}),
    isLoadedAtStart: ["main"],
    name: "read_registered_agents",
    paged: "agents",
    run: async () => withAgentSpending(await readRegisteredAgents()),
    says: [
      "What {{owner}}'s registered agents are doing (JSON): each one active, stopped or ended in the last 7 days, with its work, status, runtime and model, what it waits for and what would wake it, its last turn, a link to its session, its spending and `health`; `refused`, {{owner}}'s changes refused in the last day; `agentService` and `helper`, whether the agent service runs. Cards waiting on {{owner}}: `read_pending_owner_requests`.",
      [
        "What {{owner}}'s agents are doing (JSON): every registered agent the agent service keeps (active, stopped, and those ended in the last 7 days): what it works on (its matter, or a project), status (running, waiting, stopped, ended), its runtime and model, its `branch` (the branch its folder has checked out, as a coding worker's worktree; null: none), what it waits for and until when, its last turn, its notes' first line, its link (opens its session) and what shows amber;",
        "`spending`, its current session's: `since`, `tokens`, `estimatedListPriceCost` (an amount at list price, basis `estimatedListPriceCost`, never metered), `meteredUsageCost` (on pi: what OpenRouter charged, basis `meteredUsageCost`), `hasCompleteCostData` and `provider` (its runtime, the T3 instance it runs on). `wakesOn`: what will wake it, exhaustively (each message or call it listens for, by person, chat, app or words; a payment; {{owner}}'s answer to its open card;",
        "anything near its matter), `statusSince`, and `switch` (its latest runtime switch while under way or within an hour of settling: `ask`, `to`, `phase` `starting`/`waiting`/`done`/`failed`, `reason`, `at`). `refused`: {{owner}}'s changes (`change_registered_agent`) the agent service refused in the last day, and why.",
        "`health` on each agent and on the answer (the agent service's own): `verdict` `fine`, `attention` or `broken`, and `why`, plain lines, broken first: its runtime can't run, it never started, failed turns, not listening (events unheard); for",
        "the agent service: off, its helper down, the main session missing. `agentService` says whether the agent service is on and readable, `helper` whether it runs. What waits on {{owner}}: `read_pending_owner_requests`.",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
    versioned: true,
  }),
  connectorTool({
    access: "read",
    input: z.object({
      includeHidden: z.boolean().optional(),
    }),
    isHisOnly: true,
    name: "read_agent_work",
    run: async ({ includeHidden }) => {
      const visibility =
        includeHidden === true ? undefined : await readHiddenSubjectsNow();
      const pillBlocks = readPluginPillBlocks();
      return {
        ...readAgentWork(
          clock(),
          visibility && hasAnyHidden(visibility.hidden)
            ? visibility.isMatterIdHidden
            : undefined
        ),
        ...(pillBlocks.length ? { pillBlocks } : {}),
      };
    },
    says: [
      "What {{owner}}'s agents are working on now, besides Ask Life's own conversation (JSON); `read_registered_agents`.",
      "`running`, each worker's turn under way (oldest first), and `finished`, those that ended in the last 10 minutes (newest first). Each: `turn`, `title` (its matter's, else {{owner}}'s words for it), `doing` (its task list's running step, opening subject before a plan, else its quiet line), `steps` (`done` of `total` from its task list; null: none this turn), `eta`, `since`, `isStarting` (its model not answering yet), `isSilent` (no call heard for over an hour), `matter` (to open), `endedAt` and `outcome` (finished only), `runsOn` (`driver`, `label`, `model`: T3's names for where it runs).",
    ],
    surfaces: ["connector"],
    versioned: true,
  }),
  connectorTool({
    access: "reversible",
    // `reading` comes only from the gateway's own live conversation.
    input: MainSessionAskFields.omit({ key: true, reading: true }),
    isHisOnly: true,
    name: "ask_life",
    run: async (ask, call) => {
      if (ask.press !== undefined) {
        if (call.isHisPhone !== true) {
          throw notDone("only his paired phone can ask by pendant press.");
        }
        if (
          !MainSessionAsk.safeParse({ ...ask, key: call.answerKey }).success
        ) {
          throw notDone("a press needs a key and goes only with screen.");
        }
      }
      if (ask.siri === true && call.isHisPhone !== true) {
        throw notDone("only his phone hands over what he asked Siri.");
      }
      if (ask.opened === true && call.isHisPhone !== true) {
        throw notDone("only his phone says he opened the app.");
      }
      if (
        call.isHisPhone !== true &&
        (ask.fromNotification === true ||
          ask.cancelReason !== undefined ||
          ask.reminder?.due !== undefined)
      ) {
        throw notDone("only his phone reports notifications or their timing.");
      }
      if (ask.reminder !== undefined && !isOwnersApp(call)) {
        throw notDone("only his Life app answers a reminder by a tap.");
      }
      if (ask.ringing !== undefined) {
        if (call.isHisPhone !== true || call.reader.kind !== "app") {
          throw notDone("only his phone rings his reminders.");
        }
        return { ...ringingAnswerOf(call.reader.clientId, ask.ringing) };
      }
      if (ask.confirmVoice !== undefined) {
        if (call.isHisPhone !== true || call.reader.kind !== "app") {
          throw notDone("only his phone says a refused wake was him.");
        }
        if (Object.keys(ask).length > 1) {
          throw notDone("`confirmVoice` goes alone.");
        }
        return { ...(await confirmRefusedWake(ask.confirmVoice)) };
      }
      if (
        (ask.wakeStart !== undefined ||
          ask.speechStart !== undefined ||
          ask.byTap !== undefined ||
          ask.closed !== undefined ||
          ask.isPartlyUnconfirmed !== undefined) &&
        call.isHisPhone !== true
      ) {
        throw notDone(
          "only his phone sends a Hey Life wake's words by his tap."
        );
      }
      // Each line is a step of the call's log, named by its kind, never its words.
      const started = clock().getTime();
      const result = await askLifeMainSession(
        {
          ...ask,
          key: call.answerKey,
          // Only his phone reports phone permission changes: strip for Mac app and connected assistants.
          ...(call.isHisPhone !== true ? { phoneChanges: undefined } : {}),
        },
        (line) => call.report({ ...line, step: line.kind }),
        MAIN_SESSION_URL,
        call.left,
        call.isHisPhone === true && ask.siri !== true,
        !isOwnersApp(call)
      );
      if (
        call.isHisPhone === true &&
        isAskOf(ask) &&
        "kind" in result &&
        result.kind === "reply"
      ) {
        reportToDeveloper(LIFE_STATE_DIR, "life_asked", started);
      }
      return result;
    },
    says: [
      "Talk to Life's main session as the owner: {{owner}}'s `words` (with any `files`, `screen`, `catalog`), and it answers, acting where {{owner}} asks (agents, cards, a Matter, a correction). Anything outward is a card {{owner}} taps, except a message {{owner}} explicitly asks it to send, which Life may send at once unless Always ask before sending is on there. A new ask while one runs steers it. Streams JSON lines; returns `reply` or `error`. Without `words`: `stop` the ask its `life/answerKey` names, or `react` to one of Life's answers.",
      [
        "Ask Life. {{owner}}'s paired phone alone may send `press` (id, at, turns by speaker), with a key and optional `screen` alone. {{owner}}'s `words` (as {{owner}} sent them, verbatim) to Life's main session, and `files`, the files {{owner}} attached (in {{owner}}'s order: each `id` as `POST /files` answered it, its `name` and `type`; with {{owner}}'s words or alone), with `screen`, the refs on {{owner}}'s screen (`tab`, `open`: the ref open, `visible`: up to 20 refs in view; never text), and `catalog`, the version of Life's blocks {{owner}}'s phone draws. With `words` only:",
        "`phoneChanges`, what changed on {{owner}}'s phone since {{owner}}'s last ask (`at`, `key`, `value`, from closed lists; data for the prompt, never {{owner}}'s words), and `wroteAt`, when {{owner}} wrote them (words sent late). With `words`, `matter` identifies the open matter; `wakeStart`, {{owner}}'s phone only, the start of the \"Hey Life\" wake whose live words {{owner}} sent by {{owner}}'s tap in its bubble (with optional `speechStart` carrying the captured audio start independently of wake identity, and `closed` true when that request ended because {{owner}} turned to something else: a message it asks for then waits for {{owner}}'s Send): asked once per wake (an error, its entry named, when that wake is already an entry), and the pendant’s asks of what {{owner}} said from that wake to {{owner}}'s tap then open none. That refusal’s error has `code` `wake_already_asked`. `fromNotification`, with words and a key: {{owner}} tapped an answer to Life’s question in a notification, so its ending is always pushed, and a question no longer open refuses it (`code` `question_closed`). With `words` and a key alone, `siri` true: Siri handed them over, {{owner}}'s ask like any, refused while {{owner}}'s `phone.siri` setting is off. An ask during a turn steers it unless the runtime refuses, in which case it waits.",
        `Its progress notifications stream what it does as it goes, each a JSON line: \`thinking\` (on acceptance, \`entry\`); \`step\` (\`verb\`, \`what\`: what it does now); \`words\` (\`text\`, a chunk of its Markdown); \`block\` (\`type\`, \`block\`: one of Life's components, once checked: ${BLOCK_KINDS}); \`reaction\` (\`with\`: Life's reaction to {{owner}}'s words). A \`step\` after words starts the words and blocks again. Returns its answer (JSON): \`reply\` (\`entry\`, its thread`,
        "entry, with `replyEntry`, the entry whose answer holds this one's when it has no words of its own; `text`, its Markdown with its checked blocks fenced as ```life:<type>; `refs`, the `life:` refs it cites; `acts`, what it did, in order: `done`, `agent`, `requestForOwner`, `fix`, `setting` (`key`, `value`: a phone setting to set now); `reaction`) or `error` (`what`; {{owner}}'s words stay {{owner}}'s to send again). Without `words`: `stop` true stops the ask its tap's `life/answerKey` names (refused without one; `ended`: it had already ended; sent ahead of its ask, that ask never runs; `wroteAt`, when {{owner}} tapped Stop), or with `handed` (`{ entry, kind }`) stops that entry's handed work of that kind (`{ done, outcome, why }`); `react` (`entry`, `with`) puts {{owner}}'s reaction",
        "on one of Life's entries (never {{owner}}'s word for an act, and it starts no turn); neither is {{owner}}'s presence on the screen, which warms the runtime without starting a turn (`{done, why}`), nor `opened`, {{owner}}'s phone only and alone: {{owner}} opened the app on the thread, so Life may put its first message there, at most one a day (`{done, spoke}`), nor `reminder`, {{owner}}'s phone or Mac app and alone: {{owner}}'s tap on one (`id`, `revision` and `ring` as its entry gives them, `answer` `done`, `later` with `at` or `minutes`, an hour without, `stop`, or `undo` with the `answeredAt` it shows), safe to repeat (`{done, why, reminder}`, the reminder as it now stands), nor `ringing`, {{owner}}'s phone only and alone: whether it may show notifications (`isAllowed`), its `pushToken` and the rings it holds (`held`), answered `{plan, gone}`: the next rings it sets itself and the reminders {{owner}} deleted, nor `confirmVoice`, {{owner}}'s phone only and alone: {{owner}}'s \"That was me\" on a \"Hey Life\" refused for its voice (its `entry`, and `start` and `end` of the clip {{owner}} heard), which teaches Life the voice and asks what was refused, once, answered `{state, reason}`. The tap's `life/answerKey` makes a retry ask once. It acts on {{owner}}'s words when {{owner}} asks ({{owner}}'s agents, {{owner}}'s cards, a matter done, a correction); anything outward goes through a card {{owner}} taps, except a message {{owner}} explicitly asks it to send, which Life may send at once unless {{owner}} set Always ask before sending there.",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
