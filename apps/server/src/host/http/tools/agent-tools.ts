import { z } from "zod";
import { errorOf } from "../../../core/log-line";
import { off } from "../../../core/outputs";
import { asksAnswererOf } from "../../../core/settings";
import { hasAskFiles } from "../../../desk-store/ask-files";
import { BLOCKS } from "../../../records/answer-blocks";
import {
  isAskOf,
  type MainSessionAnswer,
  type MainSessionAsk,
  MainSessionAskFields,
  type MainSessionLine,
  OutsideAnswer,
} from "../../../records/main-session-wire";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
  WAIT_MS,
} from "../../change-registered-agent";
import { readRegisteredAgents } from "../../registered-agents";
import { withAgentSpending } from "../../spending-read";
import { DOOR_PORT, MAIN_SESSION_PATH } from "../http";
import { localKey } from "../local-key";
import { connectorTool } from "../mcp-tool";
import { connectorWriteOf, sharedWrite } from "./shared-write";

// The connector's agents: what his agents are doing (`read_registered_agents`) and his ask of the desk
// (`change_registered_agent`). And Ask Life (his decisions of 21 Nov 2026): `ask_main_session`, his app's token only. It hands his words
// and his screen's refs to the desk's main session over the door's loopback path, by the local key, and relays what the
// session streams as progress notifications; the call ends on its answer. Nothing is kept here: the desk keeps the
// turn, and a retry under the tap's key (`life/answerKey`) asks once.

/** Where the desk takes his words: the door's one other path, on loopback. */
const MAIN_SESSION_URL = `http://127.0.0.1:${DOOR_PORT}${MAIN_SESSION_PATH}`;

const error = (
  what: string,
  code?: "desk_off" | "desk_unreachable"
): MainSessionAnswer => ({ kind: "error", what, ...(code && { code }) });

/** Each NDJSON line of `body` as it arrives. */
async function* linesOf(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    yield* lines.filter(Boolean);
  }
  if (rest) {
    yield rest;
  }
}

/**
 * Hands `ask` to the desk at `url`: with words or files (each uploaded first, `POST /files`), each line it streams goes to `report` and its answer is returned; with
 * none, his Stop, his reaction or his presence (`{done, why}`). A desk that is off, can't be reached, or ends with no
 * answer, answers an error.
 */
export async function askDesk(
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
      `Life's desk can't be reached: ${errorOf(e).error}`,
      "desk_unreachable"
    );
  }
  if (!(res.ok && res.body)) {
    return error(`Life's desk refused: ${res.status}`, "desk_unreachable");
  }
  if (!isAskOf(ask)) {
    return (await res.json()) as { done: boolean; why?: string };
  }
  for await (const text of linesOf(res.body)) {
    const line = JSON.parse(text) as MainSessionLine;
    if (line.kind === "answer") {
      return line.answer;
    }
    report(line);
  }
  return error("Life's desk ended with no answer.", "desk_unreachable");
}

/** The blocks Life's components are, as the page of `ask_main_session` lists them. */
const BLOCK_KINDS = Object.keys(BLOCKS)
  .map((kind) => `\`${kind}\``)
  .join(", ");

/**
 * His word about his registered agents, as an ask of the desk; at the door, never on the main session itself, nor
 * opening an agent on his Mac (his app's alone). Kept as the main session's act only when the desk did or took it: an
 * unconfirmed change is said in words alone.
 */
export const CHANGE_REGISTERED_AGENT = sharedWrite({
  access: "write",
  doorRoles: ["main"],
  input: RegisteredAgentChange,
  isHisOnly: true,
  name: "change_registered_agent",
  run: async ({ said, ...change }, caller) => {
    if (caller.surface === "door") {
      if (change.agent === caller.agent) {
        throw new Error("Not done: the main session never changes itself.");
      }
      if (change.action === "continue_on_mac") {
        throw new Error("Not done: only his app opens an agent on his Mac.");
      }
    }
    const words = caller.hisWords(said);
    const done = await changeRegisteredAgent(
      { ...change, said: words },
      caller,
      WAIT_MS,
      caller.askLifeRefOf("change_registered_agent", { change, words })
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
    'His token only, his ask of the desk: start on a matter (`step`; his words its goal), start a new agent (his words its brief), `stop` or `resume` one, `re_point`, `rename`, `change_model`, `hand_over`, `continue_on_mac` (his app only). The desk acts within seconds; returns what it did or why not. Each change: `fetch("ask/change_registered_agent")`.',
    [
      "Start on a matter (`step`: the matter's id or a step's; it goes to the agent that takes it: a coding-capable one when its project has a repo, else the default; his words, verbatim, are its goal, saved as his), or start a new agent (in `folder`, else a folder of its own), with `name`, `runtime`, `model`, `effort`, else the desk's defaults, his words its brief; `stop` or `resume` one; `re_point` it to another matter (`step`); `rename` it (`name`); `change_model`; `hand_over` (`step` with `agent`, the",
      "matter to that agent; `step` with `runtime`, the matter to a new agent of its own there; `agent` with `runtime`, the whole agent there; the new holder is told what the old session did since its notes, and the move's phase is then on `read_matter`); `continue_on_mac` (his app only). At the door, never on the main session itself. Recorded as his ask of the desk, which acts within seconds (Ask Life only: the same change twice in one ask is done once); returns what it did or why not.",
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
      'What his agents are doing (JSON): every agent the desk keeps (active, stopped, ended in the last 7 days): its work, status, runtime and model, what it waits for, last turn, link, spending, what wakes it, and its `health`; `refused`, his changes the desk refused in the last day; `desk` and `helper`, whether the desk runs. What waits on him: `read_inbox`. Fields: `fetch("ask/read_registered_agents")`.',
      [
        "What his agents are doing (JSON): every registered agent the desk keeps (active, stopped, and those ended in the last 7 days): what it works on (its matter, or a project), status (running, waiting, stopped, ended), its runtime and model, what it waits for and until when, its last turn, its notes' first line, its link (opens its session) and what shows amber; `sessionOpenIn` (`claude_app`, `claude_code`, `terminal`: pi continued on his Mac) and `sessionOpenSince` while its",
        "session is open outside the desk, so its wakes wait until that lets go; `spending`, its current session's: `since`, `tokens`, `equivalent` (an amount at list price, basis `equivalent`, never billed), `billed` (on pi: what OpenRouter billed, basis `billed`), `reported` and `provider` (claude, codex, openrouter: an agent on pi). `wakesOn`: what will wake it, exhaustively (each message or call it listens for, by person, chat, app or words; a payment; his answer to its open card;",
        "anything near its matter), and `statusSince`. `refused`: his changes (`change_registered_agent`) the desk refused in the last day, and why. `health` on each agent and on the answer (the desk's own): `verdict` `fine`, `attention` or `broken`, and `why`, plain lines, broken first: its runtime can't run, it never started, failed turns, held open outside the desk with its wakes waiting, not listening (events unheard), listed in his Claude app but not in its Life Agents group; for",
        "the desk: off, its helper down, the main session or the caretaker missing, the Life plugin off. `desk` says whether the desk is on and readable, `helper` whether it runs. What waits on him: `read_inbox`.",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorWriteOf(CHANGE_REGISTERED_AGENT),
  connectorTool({
    access: "reversible",
    input: MainSessionAskFields.omit({ answer: true, key: true }),
    isHisOnly: true,
    name: "ask_main_session",
    run: async (ask, call) => {
      // Each line is a step of the call's log, named by its kind, never its words.
      return await askDesk({ ...ask, key: call.answerKey }, (line) =>
        call.report({ ...line, step: line.kind })
      );
    },
    says: [
      "His app's token only: Ask Life. His `words` (with any `files`, `screen`, `catalog`) to Life's main session, or with `matter` to that matter's worker; an ask while one runs waits its turn. Progress streams as JSON lines; returns `reply` or `error`. Without `words`: `stop` the running ask, or `react` on one of Life's entries. It acts on his words when he asks (his agents, cards, a matter done, a correction, a complaint) and never sends: anything outward is a card he taps. Arguments, stream and reply: `fetch(\"ask/ask_main_session\")`.",
      [
        "His app's token only: Ask Life. His `words` (as he sent them, verbatim) to Life's main session, and `files`, the files he attached (up to 10, in his order: each `id` as `POST /files` answered it, its `name` and `type`; with his words or alone), with `screen`, the refs on his screen (`tab`, `open`: the ref open, `visible`: up to 20 refs in view; never text), and `catalog`, the version of Life's blocks his phone draws. With `words` only:",
        "`phoneChanges`, what changed on his phone since his last ask (`at`, `key`, `value`, from closed lists; data for the prompt, never his words), and `wroteAt`, when he wrote them (words sent late). With `words` only, `matter` (a matter's id): his words in that matter's conversation, told to its worker as he sent them, no main session turn (a change of its draft when one waits for him); the reply says whom it told, or an error when no agent works on it yet. An ask",
        `while one runs waits its turn. Its progress notifications stream what it does as it goes, each a JSON line: \`thinking\`; \`step\` (\`verb\`, \`what\`: what it does now); \`words\` (\`text\`, a chunk of its Markdown); \`block\` (\`type\`, \`block\`: one of Life's components, once checked: ${BLOCK_KINDS}); \`reaction\` (\`with\`: Life's reaction to his words). A \`step\` after words starts the words and blocks again. Returns its answer (JSON): \`reply\` (\`entry\`, its thread`,
        "entry; `text`, its Markdown with its checked blocks fenced as ```life:<type>; `refs`, the `life:` refs it cites; `acts`, what it did, in order: `done`, `agent`, `decision`, `fix`, `setting` (`key`, `value`: a phone setting to set now), `aura` (the edge's look to draw now); `reaction`) or `error` (`what`; his words stay his to send again). Without `words`: `stop` true stops the running ask; `react` (`entry`, `with`) puts his reaction",
        "on one of Life's entries (never his word for an act, and it starts no turn); neither is his presence on the screen, which keeps the session open (`{done, why}`). The tap's `life/answerKey` makes a retry ask once. It acts on his words when he asks (his agents, his cards, a matter done, a correction, a complaint to the caretaker); it never sends: anything outward is a card he taps.",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
  // Ask Life answered from outside (his yes of 4 Dec 2026): the one paired agent `desk.asksAnsweredBy` names, and no
  // other token, posts an answer to his ask, once, its words streamed as it grows and the tools it calls meanwhile shown as
  // Life's steps, then up to 5 follow-ups within a day (`desk/main-session/main-session-outside.ts`).
  connectorTool({
    access: "reversible",
    input: OutsideAnswer,
    name: "answer_ask",
    run: async (answer, { agent }) => {
      if (!agent || agent !== asksAnswererOf()) {
        throw new Error(
          "Not done: only the agent that answers his asks (`desk.asksAnsweredBy`) can."
        );
      }
      const r = await askDesk({ answer }, () => undefined);
      if ("why" in r && r.why) {
        throw new Error(r.why);
      }
      if ("kind" in r && r.kind === "error") {
        throw new Error(r.what);
      }
      return { done: true };
    },
    says: [
      'Only the paired agent `desk.asksAnsweredBy` names: answer his ask `entry` (from `ask.received`). No `text`: you picked it up (within 20 s); `text`: your answer, once, within 5 minutes, Markdown with Life\'s blocks; `partial` streams it as it grows; `follows` brings back work you started from it (within a day, 5 at most); `step` alone names a tool you call meanwhile. It sends nothing to anyone. Timing and each mode: `fetch("ask/answer_ask")`.',
      [
        "Only the paired agent Life's `desk.asksAnsweredBy` setting names: answer his ask `entry` (from `ask.received`). Without `text`, you picked it up (his phone shows Life is on it; within 20 s of his ask, or 5 minutes for one Life resumed after a restart, else it ends unanswered); with `text`, your answer, once, within 5 minutes of the pick-up: Markdown in his language, Life's blocks fenced as ```life:<type>, checked before he sees them. With `partial` true, `text` is your answer",
        "so far, sent again whole as it grows: his phone shows what it adds (one that doesn't extend it starts the words again); then `text` alone, the whole answer, ends it. With `follows` true (his yes of 4 Dec 2026), `text` follows an ask you answered: work you started from it brought back to him, a question for him included, shown under it; within a day of his ask, 5 at most. With `step` alone (his yes of 4 Dec 2026), the bare name of a tool you call while his ask waits for your",
        "answer: his phone shows Life's own line for it (\"Reading your chats\"), at most one a second. It sends nothing to anyone: anything for someone else is a card's draft (`request_decision`).",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
