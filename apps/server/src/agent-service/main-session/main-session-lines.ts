import {
  isAskFileId,
  keptFileSizeOf,
  keptPictureTypeOf,
  readKeptPictureSize,
} from "../../agent-service-reads/ask-files";
import { reminderById } from "../../agent-service-reads/reminder-reads";
import { readThreadVisual } from "../../agent-service-reads/thread-visual-reads";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { recordSpan } from "../../core/trace";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import type { SharedReads } from "../../memory/lookups/find-refs";
import { readRefsProblem, readsOnce } from "../../memory/lookups/find-refs";
import { isReminderRef, lifeRefsOf, parseRef } from "../../memory/refs/refs";
import { SubjectRef } from "../../records/fields";
import type {
  AnswerBlock,
  ContactBody,
  FencedBlock,
  FilesBody,
  VisualBody,
} from "../../wire/answer-blocks";
import {
  BLOCKS,
  blockRefsOf,
  blockSplitter,
  contactOf,
  fileNamesOf,
  filesOf,
  parseBlock,
  questionWordsOf,
  unsizedRefOf,
  visualOf,
} from "../../wire/answer-blocks";
import type { MainSessionLine } from "../../wire/main-session-wire";
import type { Update } from "../contracts/contract";
import type { AgentService } from "../store/agent-service-writes";
import { holdThreadEntryRefs } from "../store/thread-writes";
import { matterListAnswer } from "./matter-list-answer";

// What a main session's turn shows his phone beside its words (`main-session.ts`): a step for each tool call, written by
// code from the tool and its arguments, and each block once it passed its checks.

/**
 * The requests an `items` block may name: those his phone draws, the open requests for the owner among `readLifeConversation`'s items, but one his
 * Later holds. Any other ref must be a matter (philosophy.md "Items and asks").
 */
async function readVisibleRequestsForOwner() {
  const t = await readLifeConversation();
  const held = "items" in t ? t.items : [];
  const refs = new Set<string>();
  for (const i of held) {
    if (i.kind === "ask" && i.isOpen && (i.later ?? "") === "") {
      refs.add(i.ref);
      const req: unknown = i.requestForOwner;
      if (
        typeof req === "object" &&
        req !== null &&
        "group" in req &&
        req.group === "voice"
      ) {
        refs.add("voices");
      }
    }
  }
  return refs;
}

type BlockCheck = { block: AnswerBlock; dropped: string[] } | { why: string };

/** A turn's log line for a block that failed (`block.miss`) or lost refs (`block.trim`, the `dropped` ones); none when drawn whole. */
export function logBlockCheck(
  entry: number,
  kind: string,
  c: BlockCheck,
  traceId?: string
) {
  if ("why" in c) {
    log("agent-service.turn", {
      block: kind,
      entry,
      ok: false,
      ...(typeof traceId === "string" && traceId !== "" ? { traceId } : {}),
      what: "block.miss",
      why: c.why,
    });
  } else if (c.dropped.length > 0) {
    log("agent-service.turn", {
      block: kind,
      dropped: c.dropped,
      entry,
      ok: true,
      ...(typeof traceId === "string" && traceId !== "" ? { traceId } : {}),
      what: "block.trim",
    });
  }
}

/**
 * What of block `f` can be drawn: the block, or `why` it can't (a ref of the wrong kind or that opens nothing, or a
 * check that threw: `check: <error>`, so the blocks and words after it still reach him). A list block (`items`,
 * `pictures`) keeps the refs that open and names the `dropped` ones, failing only when none is left; a `visual` stays,
 * without the refs that do not open.
 */
export const checkedBlockOf = (
  ...args: Parameters<typeof readBlockCheck>
): Promise<BlockCheck> =>
  readBlockCheck(...args).catch((e: unknown) => ({
    why: `check: ${errorOf(e).error}`,
  }));

/** What stands in the answer for block `f` that can't be drawn: a question's words, the files' names; nothing for the others. */
const wordsInsteadOf = (f: FencedBlock): string => {
  let words = "";
  if (f.kind === "question") {
    words = questionWordsOf(f);
  } else if (f.kind === "files") {
    words = fileNamesOf(f);
  }
  return words && `\n${words}\n\n`;
};

/** A contact block's body with any unverified `ref` (`life:` dropped) removed from its contacts; the contacts stay. */
const contactWithoutRefsOf = (
  body: ContactBody,
  dropped: string[]
): ContactBody => {
  if (dropped.length === 0) {
    return body;
  }
  const gone = new Set(dropped);
  return {
    contacts: body.contacts.map((c) => {
      if (c.ref === undefined || !gone.has(c.ref.slice("life:".length))) {
        return c;
      }
      const { ref: _gone, ...rest } = c;
      return rest;
    }),
  };
};

/** A visual's body with any `ref` among `dropped` (`life:` dropped) removed from its allowed `refs`; the visual stays. */
const visualWithoutRefsOf = (
  body: VisualBody,
  dropped: string[]
): VisualBody => {
  if (!body.refs) {
    return body;
  }
  const gone = new Set(dropped);
  const kept = body.refs.filter((r) => !gone.has(r.slice("life:".length)));
  if (kept.length === 0) {
    const { refs: _gone, ...rest } = body;
    return rest;
  }
  return { ...body, refs: kept };
};

/**
 * A `pictures` ref as his phone gets it: a made picture's with its true size after it (`#1536x1024`), whatever was
 * written there, so its room in the thread is final before its bytes come.
 */
async function readSizedRef(written: string) {
  const ref = unsizedRefOf(written);
  const id = ref.slice("life:file:".length);
  const size = isAskFileId(id) ? await readKeptPictureSize(id) : undefined;
  return size ? `${ref}#${size.width}x${size.height}` : ref;
}

/** A `files` block with the files still kept here, each with its true size and type, and the refs of the others. */
function keptFilesCheckOf(files: FilesBody): BlockCheck {
  const body = files.flatMap(({ file, name }) => {
    const size = keptFileSizeOf(file);
    return size === undefined
      ? []
      : [{ file, name, size, type: Bun.file(name).type }];
  });
  if (body.length === 0) {
    return { why: "refs" };
  }
  const kept = new Set(body.map((f) => f.file));
  return {
    block: { body, kind: "files" },
    dropped: files.flatMap((f) => (kept.has(f.file) ? [] : [`file:${f.file}`])),
  };
}

async function readBlockCheck(
  db: AgentService["db"],
  f: FencedBlock,
  isOpen: boolean | undefined,
  catalog: number | undefined,
  reads: SharedReads
): Promise<BlockCheck> {
  const b = isOpen === true ? { error: "open" } : parseBlock(f, catalog);
  if ("error" in b) {
    return { why: b.error };
  }
  if (b.kind === "visual" && !visualOf(b)) {
    return { why: "shape" };
  }
  const files = filesOf(b);
  if (files) {
    return keptFilesCheckOf(files);
  }
  const all = blockRefsOf(b);
  // An `items` ref is a request his phone draws (`readVisibleRequestsForOwner`), by the ref `read_pending_owner_requests` gives it, or a matter (never
  // its thread: his phone draws no row for one), or one of his reminders. The thread is read only when a ref is neither.
  const isShownReminder = (r: string) =>
    b.kind === "items" && isReminderRef(r) && reminderById(db, r) !== undefined;
  const isOther = (r: string) => {
    if (isReminderRef(r)) {
      return false;
    }
    const ref = parseRef(r);
    return "error" in ref || ref.kind !== "matter" || Boolean(ref.thread);
  };
  const requests =
    b.kind === "items" && all.some(isOther)
      ? await readVisibleRequestsForOwner()
      : new Set<string>();
  const isBad = async (r: string) => {
    if (requests.has(r) || isShownReminder(r)) {
      return false;
    }
    if (b.kind === "contact") {
      if (!r.startsWith("person:") || !SubjectRef.safeParse(r).success) {
        return true;
      }
      return (
        (await readRefsProblem([`${r}/now`], reads, (x) => x, "a ref")) !==
        undefined
      );
    }
    const ref = parseRef(r);
    // A made picture is a kept file, not a record of the memory: it opens while its image is kept.
    if (
      b.kind === "pictures" &&
      !("error" in ref) &&
      ref.kind === "file" &&
      isAskFileId(ref.file)
    ) {
      return keptPictureTypeOf(ref.file) === undefined;
    }
    const wrongKind =
      b.kind === "items"
        ? isOther(r)
        : "error" in ref || (b.kind === "pictures" && ref.kind !== "file");
    return (
      wrongKind ||
      (await readRefsProblem([r], reads, (x) => x, "a ref")) !== undefined
    );
  };
  const bad = await Promise.all(all.map(isBad));
  const isList = b.kind === "items" || b.kind === "pictures";
  // A list fails only when none of its refs opens; a visual never fails on refs (unverified refs are dropped).
  if (isList && bad.every(Boolean)) {
    return { why: "refs" };
  }
  const dropped = all.filter((_, i) => bad[i] === true);
  const visual = visualOf(b);
  const contact = contactOf(b);
  let block: AnswerBlock = b;
  if (b.kind === "items" || b.kind === "pictures") {
    const rawBody = Array.isArray(b.body)
      ? b.body.filter((x): x is string => typeof x === "string")
      : [];
    const kept = rawBody.filter((_, i) => bad[i] !== true);
    const isPictures = b.kind === "pictures";
    block = {
      ...b,
      body: isPictures ? await Promise.all(kept.map(readSizedRef)) : kept,
    };
  } else if (visual) {
    block = { ...b, body: visualWithoutRefsOf(visual, dropped) };
  } else if (contact) {
    block = { ...b, body: contactWithoutRefsOf(contact, dropped) };
  }
  return { block, dropped };
}

/** Only categories cross this boundary. Even a name, path or query may contain private text. */
const ACTIVITIES = new Map<string, [string, string]>([
  ["keep_file", ["Preparing", "your file"]],
  ["remove_or_restore_life_appointment", ["Updating", "your calendar"]],
  ["answer_follow_up", ["Answering", "your other question"]],
  ["deliver_part", ["Sending", "part of your answer"]],
  ["set_reply_sound", ["Choosing", "a sound"]],
  ["start_live_voice", ["Starting", "live voice"]],
  ["change_registered_agent", ["Arranging", "the work"]],
  ["change_reminder", ["Updating", "your reminders"]],
  ["change_todo_item", ["Updating", "your list"]],
  ["correct_memory", ["Updating", "your memory"]],
  ["read_assignment", ["Checking", "the latest update"]],
  ["read_current_situation", ["Checking", "your current situation"]],
  ["read_day", ["Checking", "your schedule"]],
  ["read_pending_owner_requests", ["Checking", "your pending requests"]],
  ["read_matter", ["Reading", "the matter’s history"]],
  ["read_people_and_organizations", ["Checking", "your contacts"]],
  ["submit_request_for_owner", ["Preparing", "a question for you"]],
  ["search", ["Searching", "your life"]],
  ["save_owner_words_to_memory", ["Remembering", "that"]],
  ["read_life_conversation", ["Reading", "our conversation"]],
  ["read_open_todo_items", ["Checking", "your list"]],
  ["read_life_calendar_appointment", ["Checking", "your appointment"]],
  ["read_observation", ["Checking", "the original source"]],
  ["read_payments", ["Checking", "your payments"]],
  ["read_places_visited", ["Checking", "where you’ve been"]],
  ["read_area_page_by_area_or_project", ["Reading", "your project notes"]],
  ["read_settings", ["Checking", "your settings"]],
  ["change_setting", ["Updating", "your settings"]],
  ["read_web_pages", ["Checking", "your page settings"]],
  ["create_web_page_draft", ["Drafting", "your preview"]],
  ["publish_web_page", ["Publishing", "your page"]],
  ["take_down_web_page", ["Taking down", "your page"]],
  ["update_web_page_preferences", ["Updating", "your page settings"]],
  ["read_life_status", ["Checking", "how things are running"]],
  ["read_action_log", ["Checking", "recent changes"]],
  ["search_chat_messages", ["Searching", "your messages"]],
  ["web_search", ["Searching", "the web"]],
  ["websearch", ["Searching", "the web"]],
  ["webfetch", ["Reading", "the page"]],
  ["web_fetch", ["Reading", "the page"]],
  ["read", ["Reading", "a file"]],
  ["grep", ["Searching", "files"]],
  ["find", ["Looking for", "files"]],
  ["glob", ["Looking for", "files"]],
  ["ls", ["Checking", "a folder"]],
  ["shell", ["Running", "a command"]],
  ["bash", ["Running", "a command"]],
  ["edit", ["Editing", "a file"]],
  ["filechange", ["Editing", "files"]],
  ["write", ["Writing", "a file"]],
]);

const SOURCES = new Map<string, string>([
  ["message", "the original message"],
  ["chat", "the conversation"],
  ["conversation", "the conversation"],
  ["file", "the attachment"],
  ["appointment", "your appointment"],
  ["person", "your contact"],
  ["slip", "the payment receipt"],
  ["payments", "your payments"],
  ["matter", "the latest updates"],
  ["observation", "the original source"],
  ["turn", "the recording"],
]);

const HANDOFFS = new Map<string, [string, string]>([
  ["question", ["Asking", "for an update"]],
  ["booking", ["Passing on", "your booking request"]],
  ["redraft", ["Passing on", "your edits"]],
  ["reply", ["Requesting", "a reply draft"]],
  ["research", ["Passing on", "your research request"]],
  ["lookup", ["Asking", "for details"]],
]);

const directoryActivity = (args: Record<string, unknown>): [string, string] => {
  if (args.kind !== "project") {
    return ["Updating", "your directory"];
  }
  return args.action === "add"
    ? ["Creating", "a project"]
    : ["Updating", "a project"];
};

const activityOf = (
  name: string,
  args: Record<string, unknown>
): [string, string] => {
  switch (name) {
    case "fetch": {
      if (typeof args.waitSeconds === "number") {
        return ["Waiting", "for the audio to finish transcribing"];
      }
      const ref = typeof args.id === "string" ? parseRef(args.id) : undefined;
      const source = ref && "kind" in ref ? SOURCES.get(ref.kind) : undefined;
      return ["Opening", source ?? "the original source"];
    }
    case "read_matters":
      if (args.state === "closed") {
        return ["Reviewing", "closed matters"];
      }
      return [
        "Reviewing",
        args.state === "open" ? "open matters" : "active matters",
      ];
    case "change_directory_entry":
      return directoryActivity(args);
    case "create_matter":
      return ["Creating", "a new matter"];
    case "read_chat_history":
      return [
        "Reading",
        typeof args.before === "string" ? "earlier messages" : "your messages",
      ];
    case "forward_owner_ask_to_agent":
      return (
        HANDOFFS.get(typeof args.kind === "string" ? args.kind : "") ?? [
          "Passing on",
          "your request",
        ]
      );
    default:
      return ACTIVITIES.get(name) ?? ["Working", "on your request"];
  }
};

export function stepOf(title: string, args: Record<string, unknown> = {}) {
  const name = title.startsWith("mcp__")
    ? (title.split("__").at(-1) ?? "")
    : title;
  const [verb, what] = activityOf(name.toLowerCase(), args);
  return { kind: "step" as const, verb, what };
}

const LIFE_REACTION = /^\s*(👍)\s*/u;

/**
 * How a turn's updates reach his phone: a step for each tool call, its words as they come and each block once checked
 * (`checkedBlockOf`), in order. Earlier words remain visible as updates. The settled answer is its text after
 * its last tool call. A step equal to the last one said, nothing said between, is said once. Its leading 👍 (an act
 * done) is Life's reaction to his words, never words; 👀 is code's alone (`eyesOn`, work handed on).
 */
export function recordMainTurnSpan(
  stage: "main-session.turn.claim" | "main-session.turn.settle",
  ms: number,
  entry: number,
  turn: number | undefined,
  traceId: string | undefined,
  isOk = true
): void {
  recordSpan(stage, ms, {
    counters: { entry, ...(turn === undefined ? {} : { turn }) },
    ok: isOk,
    traceId,
  });
}

const FAILED_LOAD_VERBS = ["Checking", "Reviewing", "Reading"];
const STICKY_COMPLETED_VERBS = [
  "Reading",
  "Reviewing",
  "Checking",
  "Searching",
  "Opening",
  "Looking for",
];

type WorkingUpdate = Extract<Update, { kind: "working" }>;

/**
 * Shared state machine for active tool-call progress steps (`main-session-lines.ts`, `plugin-chat-turn.ts`):
 * tracks concurrent tool calls, falls back to the newest remaining call or `"Couldn’t load"`, and clears when
 * a non-reading action finishes.
 */
export function createToolStepTracker({
  onClear,
  onNewTool,
  onStep,
  shouldIgnoreFinish,
}: {
  onClear: () => void;
  onNewTool?: () => void;
  onStep: (step: ReturnType<typeof stepOf>) => void;
  shouldIgnoreFinish?: () => boolean;
}) {
  const active = new Map<string, ReturnType<typeof stepOf>>();
  return (u: WorkingUpdate): void => {
    if (u.state === "in_progress" || u.state === "pending") {
      if (!active.has(u.id)) {
        onNewTool?.();
      }
      const stepArgs =
        typeof u.args === "object" && u.args !== null && !Array.isArray(u.args)
          ? Object.fromEntries(Object.entries(u.args))
          : {};
      const step = stepOf(u.title, stepArgs);
      active.set(u.id, step);
      onStep(step);
      return;
    }
    const finished = active.get(u.id);
    active.delete(u.id);
    // Parallel work can finish in either order. Never rewind a reply already streaming.
    if (!finished || shouldIgnoreFinish?.() === true) {
      return;
    }
    const remaining = [...active.values()].at(-1);
    if (remaining) {
      onStep(remaining);
      return;
    }
    if (u.state === "failed" && FAILED_LOAD_VERBS.includes(finished.verb)) {
      onStep({ kind: "step", verb: "Couldn’t load", what: finished.what });
      return;
    }
    // Reading includes reviewing the result. A failure or a finished action cannot be shown as ongoing.
    if (
      u.state !== "completed" ||
      !STICKY_COMPLETED_VERBS.includes(finished.verb)
    ) {
      onClear();
    }
  };
}

export function hearAnswer(
  agentService: AgentService,
  entry: number,
  catalog: number | undefined,
  sayLine: (l: MainSessionLine) => void,
  onReaction: (emoji: string) => void,
  traceOf?: () => string | undefined
) {
  const reads = readsOnce(undefined, (entryId, index) =>
    readThreadVisual(agentService.db, entryId, index)
  );
  let parts: string[] = [];
  let refs: string[] = [];
  /** What it had said before its last tool call: its answer, if his next message then takes the turn on. */
  let before: { refs: string[]; text: string } = { refs: [], text: "" };
  let reaction: string | undefined;
  let generation = 0;
  let pending = 0;
  /** The last step said, until words or a block are said after it. */
  let lastStep: string | undefined;
  let isSaid = false;
  const say = (l: MainSessionLine) => {
    if (l.kind === "step") {
      lastStep = `${l.verb} ${l.what}`;
    } else if (
      l.kind === "words" ||
      l.kind === "block" ||
      l.kind === "block_delta" ||
      l.kind === "block_loading"
    ) {
      lastStep = undefined;
    }
    sayLine(l);
  };
  const show = (step: ReturnType<typeof stepOf>): void => {
    if (`${step.verb} ${step.what}` !== lastStep) {
      say(step);
    }
  };
  /** Its words so far, kept when a tool call starts them again. */
  const keepSaid = () => {
    const text = parts.join("").trim();
    if (text) {
      before = { refs, text };
    }
  };
  let out: Promise<void> = Promise.resolve();
  /** Runs `f` now when nothing heard before it is still checked, else after it, unless a step started the words again since. */
  const inOrder = (f: (g: number) => void | Promise<void>) => {
    const g = generation;
    pending += 1;
    const done = () => {
      pending -= 1;
    };
    if (pending === 1) {
      const running = f(g);
      if (running instanceof Promise) {
        out = running.finally(done);
      } else {
        done();
      }
      return;
    }
    out = out.then(() => (g === generation ? f(g) : undefined)).finally(done);
  };
  const splitter = blockSplitter({
    block: (f, isOpen) =>
      inOrder(async (g) => {
        const list = matterListAnswer(f, isOpen);
        if (list) {
          const text = await list;
          if (g === generation) {
            parts.push(text);
            isSaid = true;
            say({ kind: "words", text });
          }
          return;
        }
        const started = performance.now();
        const c = await checkedBlockOf(
          agentService.db,
          f,
          isOpen,
          catalog,
          reads
        );
        const traceId = traceOf?.();
        recordSpan("main-session.block-check", performance.now() - started, {
          counters: { entry },
          ok: !("why" in c),
          traceId,
        });
        if (g !== generation) {
          return;
        }
        logBlockCheck(entry, f.kind, c, traceId);
        if ("why" in c) {
          const words = wordsInsteadOf(f);
          if (words) {
            parts.push(words);
            say({ kind: "words", text: words });
          } else if (f.kind === "visual") {
            say({ block: null, kind: "block", type: "visual" });
          }
          return;
        }
        const b = c.block;
        parts.push(`\`\`\`life:${b.kind}\n${JSON.stringify(b.body)}\n\`\`\`\n`);
        refs.push(...blockRefsOf(b));
        if (b.kind === "pictures" || b.kind === "files") {
          holdThreadEntryRefs(agentService.db, entry, blockRefsOf(b));
        }
        say({ block: b.body, kind: "block", type: b.kind });
      }),
    delta: (kind, html) =>
      inOrder(() => {
        if (
          kind === "visual" &&
          html &&
          (catalog === undefined || catalog >= BLOCKS.visual.since)
        ) {
          say({ html, kind: "block_delta", type: "visual" });
        }
      }),
    opening: (kind) =>
      inOrder(() => {
        if (
          kind === "visual" &&
          (catalog === undefined || catalog >= BLOCKS.visual.since)
        ) {
          say({ kind: "block_loading", type: "visual" });
        }
      }),
    words: (text) =>
      inOrder(() => {
        // A later message starts with a blank line: none over the first words of an answer.
        let t = isSaid ? text : text.trimStart();
        isSaid ||= t !== "";
        const r =
          parts.length === 0 && (reaction ?? "") === ""
            ? LIFE_REACTION.exec(t)
            : null;
        if (r !== null) {
          const [all, emoji = ""] = r;
          reaction = emoji;
          t = t.slice(all.length);
          onReaction(emoji);
        }
        if (t) {
          parts.push(t);
          say({ kind: "words", text: t });
        }
      }),
  });
  const handleWorking = createToolStepTracker({
    onClear: () => {
      lastStep = undefined;
      say({ kind: "thinking" });
    },
    onNewTool: () => {
      // A new call bounds the final answer. A completion cannot erase its first words.
      splitter.end();
      generation += 1;
      keepSaid();
      parts = [];
      refs = [];
    },
    onStep: show,
    shouldIgnoreFinish: () => lastStep === undefined,
  });
  return {
    hear(u: Update) {
      if (u.kind === "compacting") {
        say({ active: u.active, kind: "compacting" });
        return;
      }
      if (u.kind === "words") {
        splitter.push(u.text);
        return;
      }
      if (u.kind === "working") {
        handleWorking(u);
      }
    },
    get reaction() {
      return reaction;
    },
    get refs() {
      return refs;
    },
    /** What it had said when the turn went on with his next message. */
    async left() {
      splitter.end();
      await out;
      keepSaid();
      return before;
    },
    async text() {
      splitter.end();
      await out;
      return parts.join("").trim();
    },
  };
}

/**
 * Markdown `text` as his thread may show it (an agent's late reply): its words, and only its blocks that pass
 * `checkedBlockOf`, in order; with the refs it cites.
 */
export async function checkedTextOf(
  db: AgentService["db"],
  text: string,
  {
    catalog,
    isMainSession = false,
  }: { catalog?: number; isMainSession?: boolean } = {}
) {
  const reads = readsOnce(undefined, (entryId, index) =>
    readThreadVisual(db, entryId, index)
  );
  const parts: Promise<string>[] = [];
  const refs: string[] = [];
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      const list = isMainSession ? matterListAnswer(f, isOpen) : undefined;
      if (list) {
        parts.push(Promise.resolve(list));
        return;
      }
      parts.push(
        checkedBlockOf(db, f, isOpen, catalog, reads).then((c) => {
          if ("why" in c) {
            return wordsInsteadOf(f);
          }
          refs.push(...blockRefsOf(c.block));
          return `\`\`\`life:${c.block.kind}\n${JSON.stringify(c.block.body)}\n\`\`\`\n`;
        })
      );
    },
    words: (t) => {
      parts.push(Promise.resolve(t));
    },
  });
  splitter.push(text);
  splitter.end();
  const checked = (await Promise.all(parts)).join("").trim();
  return {
    refs: [...new Set([...lifeRefsOf(checked), ...refs])],
    text: checked,
  };
}
