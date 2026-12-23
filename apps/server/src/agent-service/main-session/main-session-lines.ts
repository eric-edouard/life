import { readThreadVisual } from "../../agent-service-reads/thread-reads";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { recordSpan } from "../../core/trace";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import { readPeopleAndOrganizations } from "../../host/matters/matter-rows";
import type { SharedReads } from "../../memory/lookups/find-refs";
import { readRefsProblem, readsOnce } from "../../memory/lookups/find-refs";
import { openById } from "../../memory/reads/open-by-id";
import { lifeRefsOf, parseRef } from "../../memory/refs/refs";
import type {
  AnswerBlock,
  FencedBlock,
  TimelineBody,
  VisualBody,
} from "../../wire/answer-blocks";
import {
  BLOCKS,
  blockRefsOf,
  blockSourceOf,
  blockSplitter,
  parseBlock,
  tableLastColumnSumOf,
  timelineOf,
  valueProblemOf,
  visualOf,
} from "../../wire/answer-blocks";
import type { MainSessionLine } from "../../wire/main-session-wire";
import type { Update } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";

// What a main session's turn shows his phone beside its words (`main-session.ts`): a step for each tool call, written by
// code from the tool and its arguments, and each block once it passed its checks.

/**
 * The requests an `items` block may name: those his phone draws, the open requests for the owner `readLifeConversation` holds (its items and its
 * opening's), but one his Later holds. Any other ref must be a matter (philosophy.md "Items and asks").
 */
async function readVisibleRequestsForOwner() {
  const t = await readLifeConversation();
  const held = "items" in t ? [...t.items, ...(t.opening?.asks ?? [])] : [];
  return new Set(
    held.flatMap((i) =>
      i.kind === "ask" && i.isOpen && !i.later ? [i.ref] : []
    )
  );
}

type BlockCheck =
  | { block: AnswerBlock; dropped: string[] }
  | { fallback?: string; refs?: string[]; why: string };

/** Visible fallback when a `table` or `document` block fails value grounding, so the answer never silently disappears. */
function unverifiedFallbackOf(b: AnswerBlock, from: string): string {
  if (b.kind === "document") {
    const d = b.body as { title?: string };
    return `Could not verify exact lines for "${d.title ?? "document"}" — see [the original source](life:${from}).\n`;
  }
  return `Could not verify all numbers in that table against [its source](life:${from}).\n`;
}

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
      ...(traceId ? { traceId } : {}),
      what: "block.miss",
      why: c.why,
    });
  } else if (c.dropped.length > 0) {
    log("agent-service.turn", {
      block: kind,
      dropped: c.dropped,
      entry,
      ok: true,
      ...(traceId ? { traceId } : {}),
      what: "block.trim",
    });
  }
}

/**
 * What of block `f` can be drawn: the block, or `why` it can't (a ref of the wrong kind or that opens nothing, a
 * written value not in its `from`: `valueProblemOf`, over the text `fetch` shows of it — with a visible fallback
 * linking `from` — or a check that threw: `check: <error>`, so the blocks and words after it still reach him). A list
 * block (`items`, `pictures`) keeps the refs that open and names the `dropped` ones, failing only when none is left; a
 * `timeline` keeps every row, a ref that does not open taken off its row.
 */
export const checkedBlockOf = (
  ...args: Parameters<typeof readBlockCheck>
): Promise<BlockCheck> =>
  readBlockCheck(...args).catch((e: unknown) => ({
    why: `check: ${errorOf(e).error}`,
  }));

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
const timelineWithoutRefsOf = (
  body: TimelineBody,
  dropped: string[]
): TimelineBody => {
  const gone = new Set(dropped);
  return {
    items: body.items.map((row) => {
      if (!(row.ref && gone.has(row.ref.slice("life:".length)))) {
        return row;
      }
      const { ref: _gone, ...rest } = row;
      return rest;
    }),
  };
};

async function readBlockCheck(
  _db: AgentService["db"],
  f: FencedBlock,
  isOpen: boolean | undefined,
  catalog: number | undefined,
  reads: SharedReads
): Promise<BlockCheck> {
  const b = isOpen ? { error: "open" } : parseBlock(f, catalog);
  if ("error" in b) {
    return { why: b.error };
  }
  if (b.kind === "visual" && !visualOf(b)) {
    return { why: "shape" };
  }
  const all = blockRefsOf(b);
  // An `items` ref is a request his phone draws (`readVisibleRequestsForOwner`), by the ref `read_pending_owner_requests` gives it, or a matter (never
  // its thread: his phone draws no row for one). The thread is read only when a ref is no matter.
  const isOther = (r: string) => {
    const ref = parseRef(r);
    return "error" in ref || ref.kind !== "matter" || Boolean(ref.thread);
  };
  const requests =
    b.kind === "items" && all.some(isOther)
      ? await readVisibleRequestsForOwner()
      : new Set<string>();
  const isBad = async (r: string) => {
    if (requests.has(r)) {
      return false;
    }
    const ref = parseRef(r);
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
  // A list fails only when none of its refs opens; a timeline or visual never fails on refs (unverified refs are dropped).
  const isRefusedOnRefs = isList
    ? bad.every(Boolean) && all.length > 0
    : b.kind !== "timeline" && b.kind !== "visual" && bad.some(Boolean);
  if (isRefusedOnRefs) {
    return { why: "refs" };
  }
  const dropped = all.filter((_, i) => bad[i]);
  const timeline = timelineOf(b);
  const visual = visualOf(b);
  let block: AnswerBlock = b;
  if (isList) {
    block = { ...b, body: (b.body as string[]).filter((_, i) => !bad[i]) };
  } else if (timeline) {
    block = { ...b, body: timelineWithoutRefsOf(timeline, dropped) };
  } else if (visual) {
    block = { ...b, body: visualWithoutRefsOf(visual, dropped) };
  }
  const from = blockSourceOf(b);
  if (!from) {
    return { block, dropped };
  }
  const shown = await openById(
    from,
    undefined,
    undefined,
    readPeopleAndOrganizations,
    reads
  );
  const source = typeof shown === "string" ? shown : JSON.stringify(shown);
  const problem = valueProblemOf(b, source);
  if (!problem) {
    return { block, dropped };
  }
  // If only a table's `total` arithmetic was off, recompute it deterministically (or omit it) instead of dropping the table.
  if (b.kind === "table" && problem.startsWith("its total ")) {
    const body = b.body as {
      columns: string[];
      from: string;
      rows: (string | number)[][];
      total?: number;
    };
    const sum = tableLastColumnSumOf(body);
    const { total: _badTotal, ...rest } = body;
    const fixedBody = sum === undefined ? rest : { ...rest, total: sum };
    return { block: { ...b, body: fixedBody }, dropped };
  }
  return {
    fallback: unverifiedFallbackOf(b, from),
    refs: [from],
    why: "values",
  };
}

/** Only categories cross this boundary. Even a name, path or query may contain private text. */
const ACTIVITIES = new Map<string, [string, string]>([
  ["remove_or_restore_life_appointment", ["Updating", "your calendar"]],
  ["answer_follow_up", ["Answering", "your other question"]],
  ["change_registered_agent", ["Arranging", "the work"]],
  ["change_reminder", ["Updating", "your reminders"]],
  ["change_todo_item", ["Updating", "your list"]],
  ["correct_memory", ["Updating", "your memory"]],
  ["read_assignment", ["Checking", "the latest update"]],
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
  let reaction: string | undefined;
  let generation = 0;
  let pending = 0;
  /** The last step said, until words or a block are said after it. */
  let lastStep: string | undefined;
  const active = new Map<string, ReturnType<typeof stepOf>>();
  const say = (l: MainSessionLine) => {
    if (l.kind === "step") {
      lastStep = `${l.verb} ${l.what}`;
    } else if (
      l.kind === "words" ||
      l.kind === "block" ||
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
  const finish = (id: string, state: string): void => {
    const finished = active.get(id);
    active.delete(id);
    // Parallel work can finish in either order. Never rewind a reply already streaming.
    if (!finished || lastStep === undefined) {
      return;
    }
    const remaining = [...active.values()].at(-1);
    if (remaining) {
      show(remaining);
      return;
    }
    if (
      state === "failed" &&
      ["Checking", "Reviewing", "Reading"].includes(finished.verb)
    ) {
      show({ kind: "step", verb: "Couldn’t load", what: finished.what });
      return;
    }
    // Reading includes reviewing the result. A failure or a finished action cannot be shown as ongoing.
    if (
      state !== "completed" ||
      ![
        "Reading",
        "Reviewing",
        "Checking",
        "Searching",
        "Opening",
        "Looking for",
      ].includes(finished.verb)
    ) {
      lastStep = undefined;
      say({ kind: "thinking" });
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
          if (c.fallback !== undefined && c.fallback.length > 0) {
            parts.push(c.fallback);
            if (c.refs !== undefined) {
              refs.push(...c.refs);
            }
            say({ kind: "words", text: c.fallback });
          }
          return;
        }
        const b = c.block;
        parts.push(`\`\`\`life:${b.kind}\n${JSON.stringify(b.body)}\n\`\`\`\n`);
        refs.push(...blockRefsOf(b));
        say({ block: b.body, kind: "block", type: b.kind });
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
        let t = text;
        const r = parts.length === 0 && !reaction && LIFE_REACTION.exec(t);
        if (r) {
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
  return {
    hear(u: Update) {
      if (u.kind === "words") {
        splitter.push(u.text);
        return;
      }
      if (u.kind === "working") {
        if (u.state !== "in_progress" && u.state !== "pending") {
          finish(u.id, u.state);
          return;
        }
        if (!active.has(u.id)) {
          // A new call bounds the final answer. A completion cannot erase its first words.
          splitter.end();
          generation += 1;
          parts = [];
          refs = [];
        }
        const step = stepOf(u.title, (u.args ?? {}) as Record<string, unknown>);
        active.set(u.id, step);
        show(step);
      }
    },
    get reaction() {
      return reaction;
    },
    get refs() {
      return refs;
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
export async function checkedTextOf(db: AgentService["db"], text: string) {
  const reads = readsOnce(undefined, (entryId, index) =>
    readThreadVisual(db, entryId, index)
  );
  const parts: (string | Promise<string>)[] = [];
  const refs: string[] = [];
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      parts.push(
        checkedBlockOf(db, f, isOpen, undefined, reads).then((c) => {
          if ("why" in c) {
            if (c.refs !== undefined) {
              refs.push(...c.refs);
            }
            return c.fallback ?? "";
          }
          refs.push(...blockRefsOf(c.block));
          return `\`\`\`life:${c.block.kind}\n${JSON.stringify(c.block.body)}\n\`\`\`\n`;
        })
      );
    },
    words: (t) => parts.push(t),
  });
  splitter.push(text);
  splitter.end();
  const checked = (await Promise.all(parts)).join("").trim();
  return {
    refs: [...new Set([...lifeRefsOf(checked), ...refs])],
    text: checked,
  };
}
