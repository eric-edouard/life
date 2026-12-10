// The prompt catalog (docs/glossary.md): every prompt Life sends a model or an agent, grouped, with when it runs and
// what a call puts around it, written to docs/prompts.md. Only what code can't derive is written here; versions,
// paths, params, parts, callers and the text are read from prompts/ and apps/. `prompts-doc.test.ts` keeps both true,
// and checks that every name the hand-written text puts in backticks (a file, a function, a setting, a night step, a
// command) is still in the code; an input key in a prompt's Shown line, in the code that builds its calls.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import { partsIn } from "@life/server/src/models/prompt-parts";
import { readPromptVersions, SUITES } from "./evals/prompt-versions";

export const PROMPTS_DOC = "docs/prompts.md";

/** The groups in the order the page shows them: memory first, then agents, then Messaging, each with its subgroups. */
const GROUPS = [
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
type Subgroup = (typeof GROUPS)[number]["subgroups"][number];

/** How a prompt reaches the model: what its loader puts before and after its text. Shown once, linked from each prompt. */
const FRAMES = {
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

interface Entry {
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
    when: "The main session's brief opens with it how an answer to his ask begins, as its `answerFirst` fill (`readMainBrief`, `desk/main-session/main-session-prompt.ts`).",
  },
  "ask-pages": {
    frame: "brief",
    input:
      "One page for each heading: `draft`, `options`, `payment`, `plan`. Fills: the `recipientRule`, the `answerIcons`, the `lifeActIcons`.",
    subgroup: "Cards",
    when: 'An agent opens a page of the ask contract with `fetch("ask/<name>")` (`askPageOf`, `memory/decisions/decision-request.ts`).',
  },
  "caretaker-brief": {
    frame: "brief",
    input:
      "Parts on: `lifeWork` on his own Life with Life work threads, else `audit`. Fill: Life's developer contact (`developerContact`).",
    subgroup: "Briefs",
    when: "The caretaker's brief, read fresh for each session (`caretakerBriefOf`, `desk/assignments/role-agents.ts`; `rulesOf`).",
  },
  "caretaker-first-turn": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The caretaker's first turn on an assignment (`firstTurnOf`, `desk/assignments/first-turns.ts`).",
  },
  "decision-rules": {
    frame: "brief",
    input:
      "Fills: the self-check (`selfCheck`), the `changes`, the kinds of need (`needKinds`) and `doneSeenBy`.",
    subgroup: "Cards",
    when: "Every tool that asks a card shows it: the connector's and the door's `request_decision`, and `fetch(\"ask/decision\")` (`DECISION_RULES`, `memory/decisions/decision-request.ts`).",
  },
  "decision-self-check": {
    frame: "brief",
    subgroup: "Cards",
    when: "First in the card's rules, and in the preview of a card an agent asks (`DECISION_SELF_CHECK`, `memory/decisions/decision-request.ts`; `memory/decisions/decision-preview.ts`).",
  },
  "desk-brief": {
    frame: "brief",
    input:
      "Parts on: own Life or a second one (`ownLife`, `otherLife`), its reads (`secondLifeReading`), repos it may post on (`agentPostRepos`), Apify (`apify`). Fills: its `id`, Life's voice (`lifeVoice`), the `recipientRule`, the `repos`, the `signature`. Before it, the agent's own brief.",
    subgroup: "Briefs",
    when: "Every session of a registered agent, after its own brief (`contractOf`, `rulesOf`, `desk/assignments/agent-packet.ts`).",
  },
  "desk-gate": {
    input:
      "Input: the `card` (`title`, `question`, `draft`, `options`, `recommended`, `deadline`, `context`), the owner's `instructions`, `now`, its `state` and `waiting`.",
    subgroup: "Cards",
    when: "On the desk's tick, for each card an agent left pending, before it reaches the owner (`gateDecisions`, `desk/desk-tick.ts`).",
  },
  "eval-judge": {
    input:
      "Input: the `facts` to judge and the memory's lines (`memoryLines`).",
    subgroup: "Evals",
    when: "Only in evals and benches (`judge`, `memory/runs/tally.ts`; `scripts/eval.ts`, `scripts/question-cases.ts`).",
  },
  "first-turn": {
    frame: "brief",
    input:
      "Parts on: who gave it (`desk` or `owner`) and his mode on the matter (`out`, `prepare`, `tell`).",
    subgroup: "Briefs",
    when: "An assignment's first turn, in its packet (`firstTurnOf`, `desk/assignments/first-turns.ts`).",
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
    when: "Each message Life sends one of his Life work threads in T3 (`handLifeWork`, `desk/t3/life-work.ts`).",
  },
  "main-session": {
    frame: "brief",
    subgroup: "Briefs",
    when: "The main session's rules (Ask Life), read at each open and dispatch (`readMainBrief`, `desk/assignments/agent-packet.ts`).",
  },
  "main-session-carried": {
    frame: "brief",
    input:
      "Fill: his last exchanges before this session (`exchanges`), each as JSON with `answered`, `asked` and `files` when it had some.",
    subgroup: "Briefs",
    when: "A fresh main session's first message, before his ask (`carriedOf`, `desk/main-session/main-session-fresh.ts`).",
  },
  "main-session-steer": {
    frame: "brief",
    input: "After it, his new message.",
    subgroup: "Briefs",
    when: "His words that come while the main session's turn runs, steered into it (`steeredOf`, `desk/main-session/main-session-prompt.ts`).",
  },
  "matter-words": {
    frame: "brief",
    subgroup: "Briefs",
    when: "His words in a matter's conversation while no agent works on the matter, after the line saying so (`tellMatter`; `desk/main-session/main-session-prompt.ts`).",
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
    when: "When the owner records a rule (`record_instruction` or the terminal → `applyInstruction` → `applyRuleToOpenMatters`, `memory/ledger/apply-instruction.ts`); also `life memory rule-matches` on a copy.",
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
    when: "On his tap of Better wording in a chat's composer (`translate_text`, `host/messaging/translate-text.ts`).",
  },
  "move-lines": {
    frame: "brief",
    input:
      "Parts on: one of `moved` (a matter moved to it, `movedLink` with its old session), `runtimeSwitched` or `backHome` (`lastSession` with its old session), `movedBrief` (a new holder's brief) or `workspaceFirst` (every move's last line). Fills: `from`, `runtime`, `link`, `name`.",
    subgroup: "Briefs",
    when: "An agent's first turn after a move or a return from a fallback, and a new holder's brief (`movedLinesOf`, `desk/moves/moved-lines.ts`).",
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
    when: "Added to his ask's message while his phone shows Life's setup question (`setupInterviewLineOf`, `desk/main-session/main-session-prompt.ts`).",
  },
  "spending-stop": {
    frame: "brief",
    input:
      "Fills: what the work spent (`usd`), its `stop`, the `next` stop, the two option ids (`keepGoing`, `stopHere`).",
    subgroup: "Briefs",
    when: "Inside a turn that reached its assignment's spending stop (`desk/decisions/spending-stop.ts`).",
  },
  "spending-stop-waiting": {
    frame: "brief",
    subgroup: "Briefs",
    when: "Inside a turn whose assignment's spending stop card is still open (`spendingStopInTurn`, `desk/decisions/spending-stop.ts`): every call but the door's is refused with it.",
  },
  "t3-thread-opening": {
    frame: "brief",
    input: "After it, the agent's brief for the coding step.",
    subgroup: "Briefs",
    when: "Each T3 thread Life opens for a coding step (`desk/t3/t3-thread.ts`).",
  },
  "worker-brief": {
    frame: "brief",
    subgroup: "Briefs",
    when: "When the desk registers a worker itself, for his words to an agent that ended while none stands (`readWorkerBrief`, `desk/assignments/role-agents.ts`).",
  },
};

/** A prompt file's name and version. */
const FILE = /^(.+?)\.v(\d+)\.md$/;
/** A prompt's name as code writes it: a versioned name in quotes. */
const CALL = /["'`]([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\.v(\d+)["'`]/g;
const PARAM = /\{\{(\w+)\}\}/g;
const BACKTICKS = /`+/g;
/** A comment line, whose prompt names may be history (a retired prompt's), never a call. */
const COMMENT = /^\s*(\/\/|\/\*|\*)/;
const MD = /\.md$/;
const TRAILING_LINES = /\n+$/;

interface PromptFile {
  file: string;
  name: string;
  version: number;
}

export const readPromptFiles = (): PromptFile[] =>
  readdirSync(join(LIFE_CODE_DIR, "prompts")).flatMap((file) => {
    const m = file.match(FILE);
    return m ? [{ file, name: m[1] as string, version: Number(m[2]) }] : [];
  });

/** Life's code: `apps/`, tests and dependencies left out. */
const readCodeFiles = () =>
  repoFiles(LIFE_CODE_DIR, ["apps"], [".ts"]).filter(
    (f) => !(f.endsWith(".test.ts") || f.includes("/node_modules/"))
  );

interface Call {
  /** What its line binds the name to, used elsewhere: an exported constant, or a map's key (`READS`'s read). */
  bound?: string;
  file: string;
  line: number;
  name: string;
  version: number;
}

/** An exported constant bound to a prompt's name, or a map's key whose `prompt` it is. */
const BINDS =
  /export const (\w+) = ["'`][a-z][\w-]*\.v\d+|(\w+): \{ prompt: ["'`][a-z][\w-]*\.v\d+/;

/**
 * Every prompt name Life's code writes (`apps/`, tests and comments left out), where it writes it: a reference
 * inventory, not a trace of calls. A catalog entry whose file is gone fails on its own.
 */
export const readPromptCalls = (): Call[] =>
  readCodeFiles().flatMap((file) =>
    readFileSync(join(LIFE_CODE_DIR, file), "utf8")
      .split("\n")
      .flatMap((text, i) =>
        [...(COMMENT.test(text) ? [] : text.matchAll(CALL))].map((m) => {
          const bound = text.match(BINDS);
          return {
            ...(bound ? { bound: (bound[1] ?? bound[2]) as string } : {}),
            file,
            line: i + 1,
            name: m[1] as string,
            version: Number(m[2]),
          };
        })
      )
  );

/** What the catalog's backticked names are checked against: the code's words, the night's steps, the files there are. */
interface CodeNames {
  hasFile: (path: string) => boolean;
  nightSteps: Set<string>;
  /** A Shown line's names, by prompt: the words of the code building its calls, and its parts. */
  shownWords: Map<string, Set<string>>;
  words: Set<string>;
}

/** A night step as `host/night/nightly.ts` names it: `steps.at = "…"` or `steps.step("…", …)`. */
const NIGHT_STEP = /steps\.(?:at = |step\()"([^"]+)"/g;
const CODE_WORD = /[A-Za-z_][\w-]*/g;
const BACKTICKED = /`([^`]+)`/g;
const PATH = /^[\w./-]+\.(?:md|ts)$/;
const IDENTIFIER = /^[A-Za-z_][\w.]*$/;
const COMMAND_WORD = /^[a-z][\w-]*$/;
const NIGHT_STEP_NAMED = /Night step `([^`]+)`/g;

/** A constant's name, as code writes one; a read's key is lower case. */
const CONSTANT = /^[A-Z]/;

/**
 * The words of the code that may build a prompt's calls, by prompt: the files naming it, and those using what binds it
 * there (its exported constant; its read's key, `READS.<key>` or a constant set to `"<key>"`), with its parts' names.
 */
const readShownWords = (
  code: Map<string, string>,
  calls: Call[],
  files: PromptFile[]
) => {
  // A bound name is a word (`BINDS`): no escaping.
  const uses = (bound: string, text: string) =>
    new RegExp(`\\b${bound}\\b`).test(text);
  const keyUses = (key: string) => {
    const aliases = [...code.values()].flatMap((text) =>
      [...text.matchAll(new RegExp(`(\\w+) = ["'\`]${key}["'\`]`, "g"))].map(
        (m) => m[1] as string
      )
    );
    return (text: string) =>
      new RegExp(`\\bREADS\\.${key}\\b`).test(text) ||
      aliases.some((a) => uses(a, text));
  };
  return new Map(
    [...new Set(calls.map((c) => c.name))].map((name) => {
      const own = calls.filter((c) => c.name === name);
      const isUsing = own.flatMap((c) => {
        const { bound } = c;
        if (!bound) {
          return [];
        }
        return CONSTANT.test(bound)
          ? [(text: string) => uses(bound, text)]
          : [keyUses(bound)];
      });
      const shown = [...code].filter(
        ([file, text]) =>
          own.some((c) => c.file === file) || isUsing.some((u) => u(text))
      );
      const [latest] = files
        .filter((f) => f.name === name)
        .toSorted((a, b) => b.version - a.version);
      return [
        name,
        new Set([
          ...shown.flatMap(([, text]) => text.match(CODE_WORD) ?? []),
          ...(latest
            ? partsIn(
                readFileSync(
                  join(LIFE_CODE_DIR, "prompts", latest.file),
                  "utf8"
                )
              )
            : []),
        ]),
      ];
    })
  );
};

/** The code's names: every word of `apps/` (tests left out), the night's steps, and where a path in the catalog may live. */
export const readCodeNames = (): CodeNames => {
  const code = new Map(
    readCodeFiles().map((f) => [
      f,
      readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
    ])
  );
  const nightly = readFileSync(
    join(LIFE_CODE_DIR, "apps/server/src/host/night/nightly.ts"),
    "utf8"
  );
  return {
    hasFile: (path) =>
      ["", "apps/server/src", "prompts", "scripts"].some((dir) =>
        existsSync(join(LIFE_CODE_DIR, dir, path))
      ),
    nightSteps: new Set([
      ...[...nightly.matchAll(NIGHT_STEP)].map((m) => m[1] as string),
      ...PROCESSING_STEPS.filter((s) => s.inNight).map(
        (s) => s.nightName ?? s.name
      ),
    ]),
    shownWords: readShownWords(code, readPromptCalls(), readPromptFiles()),
    words: new Set(
      [...code.values()].flatMap((text) => text.match(CODE_WORD) ?? [])
    ),
  };
};

/** Whether one backticked name is still in the code: a file that exists, a word the code writes, a night step, or a
 * `life …` command whose words the code writes. Anything else (`{{owner}}`, `<context>`) names no code. */
const isNameInCode = (name: string, code: CodeNames) => {
  if (code.nightSteps.has(name)) {
    return true;
  }
  if (PATH.test(name)) {
    return code.hasFile(name);
  }
  if (name.startsWith("life ")) {
    return name
      .split(" ")
      .slice(1)
      .filter((w) => COMMAND_WORD.test(w))
      .every((w) => code.words.has(w));
  }
  if (IDENTIFIER.test(name)) {
    return name.split(".").every((w) => code.words.has(w));
  }
  return !name.includes(" ");
};

/** The backticked names of `text` that `isIn` refuses, one line each. */
const missingNamesOf = (
  name: string,
  text: string,
  isIn: (n: string) => boolean
) =>
  [...text.matchAll(BACKTICKED)]
    .map((m) => m[1] as string)
    .filter((n) => !isIn(n))
    .map((n) => `${name}: names \`${n}\`, which the code doesn't have`);

/**
 * Each backticked name of the catalog's hand-written text (an entry's `when` and `input`, a frame's lines) that the
 * code no longer has, and each "Night step `x`" that names no step of the night: one line each. An input key, part or
 * fill (a Shown line's word) is looked for in its own prompt's callers alone (`shownWords`).
 */
export const catalogNameProblemsOf = (
  catalog: Record<string, Pick<Entry, "input" | "when">>,
  code: CodeNames
) => {
  const inCode = (n: string) => isNameInCode(n, code);
  return [
    ...Object.entries(FRAMES).flatMap(([key, f]) =>
      missingNamesOf(
        `${key} frame`,
        [f.title, f.before, f.after].join(" "),
        inCode
      )
    ),
    ...Object.entries(catalog).flatMap(([name, e]) => {
      const shown = code.shownWords.get(name) ?? new Set<string>();
      return [
        ...missingNamesOf(name, e.when, inCode),
        ...missingNamesOf(name, e.input ?? "", (n) =>
          IDENTIFIER.test(n)
            ? n.split(".").every((w) => shown.has(w))
            : inCode(n)
        ),
        ...[...`${e.when} ${e.input}`.matchAll(NIGHT_STEP_NAMED)]
          .map((m) => m[1] as string)
          .filter((n) => !code.nightSteps.has(n))
          .map(
            (n) => `${name}: night step \`${n}\` is not a step of the night`
          ),
      ];
    }),
  ];
};

/** What is wrong between the catalog, prompts/ and the code, one line each; empty when they agree. */
export const catalogProblemsOf = (files: PromptFile[], calls: Call[]) => {
  const names = new Set(files.map((f) => f.name));
  const fileNames = new Set(files.map((f) => f.file.replace(MD, "")));
  const latest = (name: string) =>
    Math.max(...files.filter((f) => f.name === name).map((f) => f.version));
  return [
    ...[...names]
      .filter((n) => !CATALOG[n])
      .map((n) => `prompts/${n}: no catalog entry in scripts/prompts-doc.ts`),
    ...Object.keys(CATALOG)
      .filter((n) => !names.has(n))
      .map((n) => `${n}: in the catalog, no file in prompts/`),
    ...calls
      .filter((c) => !fileNames.has(`${c.name}.v${c.version}`))
      .map(
        (c) =>
          `${c.file}:${c.line} names ${c.name} v${c.version}: no such file in prompts/`
      ),
    ...[...names]
      .filter(
        (n) => !calls.some((c) => c.name === n && c.version === latest(n))
      )
      .map((n) => `${n} v${latest(n)}: no code names the latest version`),
  ];
};

const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

/** docs/prompts.md as the catalog, prompts/ and the code make it. */
export const promptsDoc = (
  files = readPromptFiles(),
  calls = readPromptCalls(),
  versions = readPromptVersions()
) => {
  const prompts = Object.entries(CATALOG)
    .map(([name, entry]) => {
      const own = files
        .filter((f) => f.name === name)
        .toSorted((a, b) => b.version - a.version);
      const latest = own[0] as PromptFile;
      const text = readFileSync(
        join(LIFE_CODE_DIR, "prompts", latest.file),
        "utf8"
      ).trim();
      const frame = entry.frame ?? "ask";
      const recorded = versions[latest.file];
      const params = [
        ...new Set([
          ...(FRAMES[frame].hasOwnerRule ? ["owner"] : []),
          ...[...text.matchAll(PARAM)].map((m) => m[1] as string),
        ]),
      ].toSorted();
      return {
        ...entry,
        calledFrom: [
          ...new Set(
            calls
              .filter((c) => c.name === name && c.version === latest.version)
              .map((c) => c.file)
          ),
        ].toSorted(),
        frame,
        latest,
        name,
        older: own.slice(1),
        params,
        parts: partsIn(text),
        recorded,
        suite: SUITES[name],
        text,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const inSubgroup = (s: Subgroup) => prompts.filter((p) => p.subgroup === s);
  const link = (file: string) => `[${file}](../${file})`;
  const fence = "`".repeat(
    Math.max(
      3,
      ...prompts.map(
        (p) =>
          Math.max(
            0,
            ...[...p.text.matchAll(BACKTICKS)].map((m) => m[0].length)
          ) + 1
      )
    )
  );
  const detail = (p: (typeof prompts)[number]) => [
    `#### ${p.name}`,
    "",
    "| | |",
    "|---|---|",
    `| File | ${link(`prompts/${p.latest.file}`)}, v${p.latest.version}${p.older.length ? ` (older on disk: ${p.older.map((o) => `v${o.version}`).join(", ")})` : ""} |`,
    `| Used when | ${cell(p.when)} |`,
    `| Re-checked | ${cell(p.recorded?.rechecked ?? "not recorded")}${p.suite ? ` (cases: ${link(p.suite)})` : ""} |`,
    `| Called from | ${p.calledFrom.map((f) => link(f)).join(", ")} |`,
    `| Frame | [${FRAMES[p.frame].title.split(" (")[0]}](#${p.frame}-frame) |`,
    ...(p.input ? [`| Shown | ${cell(p.input)} |`] : []),
    `| Parts | ${p.parts.length ? p.parts.map((x) => `\`${x}\``).join(", ") : "none"} |`,
    `| Params | ${p.params.length ? p.params.map((x) => `\`{{${x}}}\``).join(", ") : "none"} |`,
    "",
    "<details><summary>Full text</summary>",
    "",
    `${fence}md`,
    p.text,
    fence,
    "",
    "</details>",
    "",
  ];
  return [
    "# Prompts",
    "",
    "Reference: every prompt Life sends a model or an agent, by group, with when it runs and what a call puts around it.",
    "Generated by `bun scripts/prompts-doc.ts` from its catalog, `prompts/` and the code; `bun run check` fails when",
    "this page is stale, a prompt has no catalog entry, the code names a prompt with no file, no code names a prompt's latest version,",
    "or the catalog's text names a file, function, setting, night step or command the code no longer has (a Shown line's",
    "input key, part or fill: one its own prompt's callers no longer write).",
    "",
    "## How a prompt reaches the model",
    "",
    "Each prompt is sent inside one of these frames; its entry below names which, and what its call shows.",
    "",
    "| Frame | Before the text | After the text |",
    "|---|---|---|",
    ...Object.entries(FRAMES).map(
      ([key, f]) =>
        `| <a id="${key}-frame"></a>${cell(f.title)} | ${cell(f.before)} | ${cell(f.after)} |`
    ),
    "",
    "## Contents",
    "",
    "| Group | Prompts |",
    "|---|---|",
    ...GROUPS.flatMap(({ group, subgroups }) =>
      subgroups.map(
        (s) =>
          `| ${group} · ${s} | ${inSubgroup(s)
            .map((p) => `[${p.name}](#${p.name})`)
            .join(", ")} |`
      )
    ),
    "",
    ...GROUPS.flatMap(({ group, subgroups }) => [
      `## ${group}`,
      "",
      ...subgroups.flatMap((s) => [
        `### ${s}`,
        "",
        "| Prompt | Version | Used when |",
        "|---|---|---|",
        ...inSubgroup(s).map(
          (p) =>
            `| [${p.name}](#${p.name}) | v${p.latest.version} | ${cell(p.when)} |`
        ),
        "",
        ...inSubgroup(s).flatMap(detail),
      ]),
    ]),
  ]
    .join("\n")
    .replace(TRAILING_LINES, "\n");
};

if (import.meta.main) {
  await Bun.write(join(LIFE_CODE_DIR, PROMPTS_DOC), promptsDoc());
}
