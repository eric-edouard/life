import { z } from "zod";
import { hasAskFiles } from "../../../agent-service-reads/ask-files";
import { clock } from "../../../core/clock";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { linesFrom } from "../../../core/line-stream";
import { errorOf } from "../../../core/log-line";
import { off } from "../../../core/outputs";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { notDone } from "../../../core/refused";
import { BLOCKS } from "../../../wire/answer-blocks";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
} from "../../../wire/main-session-wire";
import { isAskOf, MainSessionAskFields } from "../../../wire/main-session-wire";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
  WAIT_MS,
} from "../../agents/change-registered-agent";
import { readRegisteredAgents } from "../../agents/registered-agents";
import {
  AGENT_TOOL_PORT,
  MAIN_SESSION_PATH,
} from "../../connector/connector-http";
import { localKey } from "../../connector/local-key";
import { withAgentSpending } from "../../outputs/spending-read";
import { connectorTool } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// The connector's agents: what his agents are doing (`read_registered_agents`) and his ask of the agent service
// (`change_registered_agent`). And Ask Life (his decisions of 21 Nov 2026): `ask_life`, his app's token only. It hands his words
// and his screen's refs to the agent service's main session over the agent tool server's loopback path, by the local key, and relays what the
// session streams as progress notifications; the call ends on its answer. Nothing is kept here: the agent service keeps the
// turn, and a retry under the tap's key (`life/answerKey`) asks once.

/** Where the agent service takes his words: the agent tool server's one other path, on loopback. */
const MAIN_SESSION_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${MAIN_SESSION_PATH}`;

const error = (
  what: string,
  code?: "desk_off" | "desk_unreachable"
): MainSessionAnswer => ({ kind: "error", what, ...(code && { code }) });

/**
 * Hands `ask` to the agent service at `url`: with words or files (each uploaded first, `POST /files`), each line it streams goes to `report` and its answer is returned; with
 * none, his Stop, his reaction or his presence (`{done, why}`). An agent service that is off, can't be reached, or ends with no
 * answer, answers an error.
 */
export async function askLifeMainSession(
  ask: MainSessionAsk,
  report: (line: MainSessionLine) => void,
  url = MAIN_SESSION_URL
) {
  const why = off("desk");
  if (why) {
    return error(why, "desk_off");
  }
  if (ask.files && !hasAskFiles(ask.files)) {
    return error("A file of this ask is not on the Mac: attach it again.");
  }
  let res: Response;
  try {
    res = await fetch(url, {
      body: JSON.stringify(ask),
      headers: { authorization: `Bearer ${localKey()}` },
      method: "POST",
      // A turn may read for minutes: the stream is its own clock.
      timeout: false,
    });
  } catch (e) {
    return error(
      `Life’s agent service can't be reached: ${errorOf(e).error}`,
      "desk_unreachable"
    );
  }
  if (!(res.ok && res.body)) {
    return error(
      `Life’s agent service refused: ${res.status}`,
      "desk_unreachable"
    );
  }
  if (!isAskOf(ask)) {
    return (await res.json()) as { done: boolean; why?: string };
  }
  for await (const text of linesFrom(res.body)) {
    // A blank line between two NDJSON records is nothing.
    const line = text ? (JSON.parse(text) as MainSessionLine) : undefined;
    if (line?.kind === "answer") {
      return line.answer;
    }
    if (line) {
      report(line);
    }
  }
  return error(
    "Life’s agent service ended with no answer.",
    "desk_unreachable"
  );
}

/** The blocks Life's components are, as the page of `ask_life` lists them. */
const BLOCK_KINDS = Object.keys(BLOCKS)
  .map((kind) => `\`${kind}\``)
  .join(", ");

/**
 * His word about his registered agents, as an ask of the agent service; through the agent tool server, never on the main session itself, nor
 * opening an agent on his Mac (his app's alone). Kept as the main session's act only when the agent service did or took it: an
 * unconfirmed change is said in words alone.
 */
export const CHANGE_REGISTERED_AGENT = sharedWrite({
  access: "write",
  allowedAgentRoles: ["main"],
  input: RegisteredAgentChange,
  isHisOnly: true,
  name: "change_registered_agent",
  run: async ({ said, ...change }, caller) => {
    if (caller.agent !== undefined && change.agent === caller.agent) {
      throw notDone("the main session never changes itself.");
    }
    if (!caller.canContinueOnMac && change.action === "continue_on_mac") {
      throw notDone("only his app opens an agent on his Mac.");
    }
    const words = caller.hisWords(said);
    const ref = caller.askLifeRefOf("change_registered_agent", {
      change,
      words,
    });
    const done = await changeRegisteredAgent(
      { ...change, said: words },
      caller,
      WAIT_MS,
      ref ? { ref, via: "ask-life" } : { via: "connector" }
    );
    if (["started", "done", "asked"].includes(done.state)) {
      caller.acted({
        agent: caller.agentNameOf(done.agent),
        kind: "agent",
        told: words,
      });
    }
    return done;
  },
  says: [
    "His ask of the agent service: start on a matter (`step`; his words its brief), start a new agent (his words its brief), `stop` or `resume` one, `re_point`, `rename`, `change_model`, `hand_over`, `continue_on_mac` (his app only). The agent service acts within seconds; returns what it did or why not.",
    [
      "Start on a matter (`step`: the matter's id or a step's; it goes to the agent that takes it: a coding-capable one when its project has a repo, else the default; his words, verbatim, reach the agent as its brief), or start a new agent (in `folder`, else a folder of its own), with `name`, `runtime`, `model`, `effort`, else the agent service's defaults, his words its brief; `stop` or `resume` one; `re_point` it to another matter (`step`); `rename` it (`name`); `change_model`; `hand_over` (`step` with `agent`, the",
      "matter to that agent; `step` with `runtime`, the matter to a new agent of its own there; `agent` with `runtime`, the whole agent there; the new holder is told what the old session did since its notes, and the move's phase is then on `read_matter` or the agent's `switch`); `continue_on_mac` (his app only). Through the agent tool server, never on the main session itself. Recorded as his ask of the agent service, which acts within seconds (Ask Life only: the same change twice in one ask is done once); returns what it did or why not.",
    ].join(" "),
  ],
});

export const AGENT_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({}),
    name: "read_registered_agents",
    run: async () => withAgentSpending(await readRegisteredAgents()),
    says: [
      "What his agents are doing (JSON): every agent the agent service keeps (active, stopped, ended in the last 7 days): its work, status, runtime and model, what it waits for, last turn, link, spending, what wakes it, and its `health`; `refused`, his changes the agent service refused in the last day; `desk` and `helper`, whether the agent service runs. What waits on him: `read_pending_owner_requests`.",
      [
        "What his agents are doing (JSON): every registered agent the agent service keeps (active, stopped, and those ended in the last 7 days): what it works on (its matter, or a project), status (running, waiting, stopped, ended), its runtime and model, what it waits for and until when, its last turn, its notes' first line, its link (opens its session) and what shows amber; `sessionOpenIn` (`claude_app`, `claude_code`, `terminal`: pi continued on his Mac), `sessionOpenSince` and `queued` (what waits for it, oldest first, at most 10, in words) while its",
        "session is open outside the agent service, so its wakes wait until that lets go; `spending`, its current session's: `since`, `tokens`, `equivalent` (an amount at list price, basis `equivalent`, never billed), `billed` (on pi: what OpenRouter billed, basis `billed`), `reported` and `provider` (claude, codex, openrouter: an agent on pi). `wakesOn`: what will wake it, exhaustively (each message or call it listens for, by person, chat, app or words; a payment; his answer to its open card;",
        "anything near its matter), `statusSince`, and `switch` (its latest runtime switch while under way or within an hour of settling: `ask`, `to`, `phase` `starting`/`waiting`/`done`/`failed`, `reason`, `at`). `refused`: his changes (`change_registered_agent`) the agent service refused in the last day, and why.",
        "`health` on each agent and on the answer (the agent service's own): `verdict` `fine`, `attention` or `broken`, and `why`, plain lines, broken first: its runtime can't run, it never started, failed turns, held open outside the agent service with its wakes waiting, not listening (events unheard), listed in his Claude app but not in its Life Agents group; for",
        "the agent service: off, its helper down, the main session or the caretaker missing, the Life plugin off. `desk` says whether the agent service is on and readable, `helper` whether it runs. What waits on him: `read_pending_owner_requests`.",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
    versioned: true,
  }),
  connectorTool({
    access: "reversible",
    input: MainSessionAskFields.omit({ key: true }),
    isHisOnly: true,
    name: "ask_life",
    run: async (ask, call) => {
      // Each line is a step of the call's log, named by its kind, never its words.
      const started = clock().getTime();
      const result = await askLifeMainSession(
        { ...ask, key: call.answerKey },
        (line) => call.report({ ...line, step: line.kind })
      );
      if (call.isHisPhone && isAskOf(ask) && "reply" in result) {
        reportToDeveloper(LIFE_STATE_DIR, "life_asked", started);
      }
      return result;
    },
    says: [
      "Ask Life. His `words` (with any `files`, `screen`, `catalog`) to Life's main session, or with `matter` to that matter's worker; an ask while one runs waits its turn. Progress streams as JSON lines; returns `reply` or `error`. Without `words`: `stop` the ask its `life/answerKey` names (refused without one), or `react` on one of Life's entries. It acts on his words when he asks (his agents, cards, a matter done, a correction, a complaint) and never sends: anything outward is a card he taps.",
      [
        "Ask Life. His `words` (as he sent them, verbatim) to Life's main session, and `files`, the files he attached (up to 10, in his order: each `id` as `POST /files` answered it, its `name` and `type`; with his words or alone), with `screen`, the refs on his screen (`tab`, `open`: the ref open, `visible`: up to 20 refs in view; never text), and `catalog`, the version of Life's blocks his phone draws. With `words` only:",
        "`phoneChanges`, what changed on his phone since his last ask (`at`, `key`, `value`, from closed lists; data for the prompt, never his words), and `wroteAt`, when he wrote them (words sent late). With `words` only, `matter` (a matter's id): his words in that matter's conversation, told to its worker as he sent them, no main session turn (a change of its draft when one waits for him); the reply says whom it told, or an error when no agent works on it yet. An ask",
        `while one runs waits its turn. Its progress notifications stream what it does as it goes, each a JSON line: \`thinking\`; \`step\` (\`verb\`, \`what\`: what it does now); \`words\` (\`text\`, a chunk of its Markdown); \`block\` (\`type\`, \`block\`: one of Life's components, once checked: ${BLOCK_KINDS}); \`reaction\` (\`with\`: Life's reaction to his words). A \`step\` after words starts the words and blocks again. Returns its answer (JSON): \`reply\` (\`entry\`, its thread`,
        "entry; `text`, its Markdown with its checked blocks fenced as ```life:<type>; `refs`, the `life:` refs it cites; `acts`, what it did, in order: `done`, `agent`, `decision`, `fix`, `setting` (`key`, `value`: a phone setting to set now); `reaction`) or `error` (`what`; his words stay his to send again). Without `words`: `stop` true stops the ask its tap's `life/answerKey` names (refused without one); `react` (`entry`, `with`) puts his reaction",
        "on one of Life's entries (never his word for an act, and it starts no turn); neither is his presence on the screen, which keeps the session open (`{done, why}`). The tap's `life/answerKey` makes a retry ask once. It acts on his words when he asks (his agents, his cards, a matter done, a correction, a complaint to the caretaker); it never sends a message. Only his explicit choice of the outgoing option on the exact draft authorizes sending.",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
