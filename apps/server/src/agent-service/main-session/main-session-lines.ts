import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readPeopleAndOrganizations } from "../../host/matters/matter-rows";
import { readThread } from "../../host/owner-requests/life-thread";
import type { SharedReads } from "../../memory/reads/find-refs";
import { readRefsProblem, readsOnce } from "../../memory/reads/find-refs";
import { openById } from "../../memory/reads/open-by-id";
import { lifeRefsOf, parseRef } from "../../memory/refs/refs";
import type { AnswerBlock, FencedBlock } from "../../wire/answer-blocks";
import {
  blockRefsOf,
  blockSourceOf,
  blockSplitter,
  parseBlock,
  valueProblemOf,
} from "../../wire/answer-blocks";
import type { MainSessionLine } from "../../wire/main-session-wire";
import type { Update } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";

// What a main session's turn shows his phone beside its words (`main-session.ts`): a step for each tool call, written by
// code from the tool and its arguments, and each block once it passed its checks.

/**
 * The requests an `items` block may name: those his phone draws, the open requests for the owner `readThread` holds (its items and its
 * opening's), but one his Later holds. Any other ref must be a matter (philosophy.md "Items and asks").
 */
async function readVisibleRequestsForOwner() {
  const t = await readThread();
  const held = "items" in t ? [...t.items, ...(t.opening?.asks ?? [])] : [];
  return new Set(
    held.flatMap((i) =>
      i.kind === "ask" && i.isOpen && !i.later ? [i.ref] : []
    )
  );
}

const SETTINGS_FENCE = /```life:settings\n(.*?)\n```/gs;
/** The settings offered in the answers so far, per store: read once from them, then kept as each offer is drawn. */
const offered = new WeakMap<AgentService["db"], Set<string>>();
function offeredOf(db: AgentService["db"]) {
  let keys = offered.get(db);
  if (!keys) {
    keys = new Set();
    const answers = db
      .query<{ answer: string }, []>(
        "select answer from thread_entry where instr(answer, '```life:settings') > 0"
      )
      .all();
    for (const { answer } of answers) {
      for (const [, json = ""] of answer.matchAll(SETTINGS_FENCE)) {
        try {
          const key = (JSON.parse(json) as { offer?: { key?: unknown } }).offer
            ?.key;
          if (typeof key === "string") {
            keys.add(key);
          }
        } catch {
          // not a block Life drew
        }
      }
    }
    offered.set(db, keys);
  }
  return keys;
}

type BlockCheck = { block: AnswerBlock; dropped: string[] } | { why: string };

/** A turn's log line for a block that failed (`block.miss`) or lost refs (`block.trim`, the `dropped` ones); none when drawn whole. */
export function logBlockCheck(entry: number, kind: string, c: BlockCheck) {
  if ("why" in c) {
    log("desk.turn", {
      block: kind,
      entry,
      ok: false,
      what: "block.miss",
      why: c.why,
    });
  } else if (c.dropped.length > 0) {
    log("desk.turn", {
      block: kind,
      dropped: c.dropped,
      entry,
      ok: true,
      what: "block.trim",
    });
  }
}

/**
 * What of block `f` can be drawn: the block, or `why` it can't (a setting offered before, a ref of the wrong kind or that
 * opens nothing, a written value not in its `from`: `valueProblemOf`, over the text `fetch` shows of it, or a check
 * that threw: `check: <error>`, so the blocks and words after it still reach him). A list block (`items`, `pictures`)
 * keeps the refs that open and names the `dropped` ones, failing only when none is left.
 */
export const checkedBlockOf = (
  ...args: Parameters<typeof readBlockCheck>
): Promise<BlockCheck> =>
  readBlockCheck(...args).catch((e: unknown) => ({
    why: `check: ${errorOf(e).error}`,
  }));

async function readBlockCheck(
  db: AgentService["db"],
  f: FencedBlock,
  isOpen: boolean | undefined,
  catalog: number | undefined,
  reads: SharedReads
): Promise<BlockCheck> {
  const b = isOpen ? { error: "open" } : parseBlock(f, catalog);
  if ("error" in b) {
    return { why: b.error };
  }
  const offer =
    b.kind === "settings" && (b.body as { offer?: { key: string } }).offer;
  // Each setting is offered once, whatever he did with it: a settings block has nothing else to check, so it is drawn.
  if (offer) {
    const keys = offeredOf(db);
    if (keys.has(offer.key)) {
      return { why: "offered" };
    }
    keys.add(offer.key);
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
  if (isList ? bad.every(Boolean) && all.length > 0 : bad.some(Boolean)) {
    return { why: "refs" };
  }
  const dropped = all.filter((_, i) => bad[i]);
  const block = isList
    ? { ...b, body: (b.body as string[]).filter((_, i) => !bad[i]) }
    : b;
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
  return valueProblemOf(
    b,
    typeof shown === "string" ? shown : JSON.stringify(shown)
  )
    ? { why: "values" }
    : { block, dropped };
}

/** The verb and object of a step, by the tool and what it is given (never a tool's name, an agent's or a ref). */
const STEPS = new Map<
  string,
  (args: Record<string, unknown>) => [string, string]
>([
  [
    "remove_or_restore_life_appointment",
    (): [string, string] => ["Updating", "your calendar"],
  ],
  [
    "change_directory_entry",
    (): [string, string] => ["Updating", "your people and projects"],
  ],
  [
    "change_registered_agent",
    (): [string, string] => ["Arranging", "the work"],
  ],
  ["change_todo_item", (): [string, string] => ["Updating", "your list"]],
  [
    "report_life_problem",
    (): [string, string] => ["Passing on", "what went wrong"],
  ],
  ["correct_memory", (): [string, string] => ["Updating", "what Life knows"]],
  ["fetch", (): [string, string] => ["Opening", "what Life holds"]],
  ["read_assignment", (): [string, string] => ["Checking on", "the work"]],
  ["read_chat_history", (): [string, string] => ["Reading", "your chats"]],
  ["read_day", (): [string, string] => ["Reading", "your day"]],
  [
    "read_pending_owner_requests",
    (): [string, string] => ["Reading", "what waits on you"],
  ],
  ["read_matter", (): [string, string] => ["Opening", "the matter"]],
  ["read_matters", (): [string, string] => ["Reading", "your matters"]],
  [
    "read_people_and_organizations",
    (a): [string, string] => [
      "Looking up",
      typeof a.name === "string" ? a.name : "your people",
    ],
  ],
  [
    "submit_request_for_owner",
    (): [string, string] => ["Preparing", "a request for you"],
  ],
  // Never its query: it may hold an address or a number.
  ["search", (): [string, string] => ["Searching", "your life"]],
  [
    "forward_owner_ask_to_agent",
    (a): [string, string] =>
      a.kind === "question"
        ? ["Checking on", "the work"]
        : ["Handing on", "the work"],
  ],
  [
    "save_owner_words_to_memory",
    (): [string, string] => ["Remembering", "that"],
  ],
  ["web_search", (): [string, string] => ["Searching", "the web"]],
]);

/** A tool call as a step on his screen, by its tool's name (a runtime's prefix dropped) and its arguments when given. */
export function stepOf(title: string, args: Record<string, unknown> = {}) {
  const name = title.split("__").at(-1) ?? title;
  const [verb, what] = STEPS.get(name)?.(args) ?? ["Looking", "into it"];
  return { kind: "step" as const, verb, what };
}

const LIFE_REACTION = /^\s*(👍)\s*/u;

/**
 * How a turn's updates reach his phone: a step for each tool call, its words as they come and each block once checked
 * (`checkedBlockOf`), in order. A step after words starts them, and the blocks, again: the answer is its text after
 * its last tool call. A step equal to the last one said, nothing said between, is said once. Its leading 👍 (an act
 * done) is Life's reaction to his words, never words; 👀 is code's alone (`eyesOn`, work handed on).
 */
export function hearAnswer(
  agentService: AgentService,
  entry: number,
  catalog: number | undefined,
  sayLine: (l: MainSessionLine) => void,
  onReaction: (emoji: string) => void
) {
  const reads = readsOnce();
  let parts: string[] = [];
  let refs: string[] = [];
  let reaction: string | undefined;
  let generation = 0;
  let pending = 0;
  /** The last step said, until words or a block are said after it. */
  let lastStep: string | undefined;
  const say = (l: MainSessionLine) => {
    if (l.kind === "step") {
      lastStep = `${l.verb} ${l.what}`;
    } else if (l.kind === "words" || l.kind === "block") {
      lastStep = undefined;
    }
    sayLine(l);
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
      if (running) {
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
        const c = await checkedBlockOf(
          agentService.db,
          f,
          isOpen,
          catalog,
          reads
        );
        if (g !== generation) {
          return;
        }
        logBlockCheck(entry, f.kind, c);
        if ("why" in c) {
          return;
        }
        const b = c.block;
        parts.push(`\`\`\`life:${b.kind}\n${JSON.stringify(b.body)}\n\`\`\`\n`);
        refs.push(...blockRefsOf(b));
        say({ block: b.body, kind: "block", type: b.kind });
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
        // A tool call: the words so far were not the answer.
        splitter.end();
        generation += 1;
        parts = [];
        refs = [];
        const step = stepOf(u.title, (u.args ?? {}) as Record<string, unknown>);
        // Nod's `task-ack.ts`: a step he already sees, with nothing said since, is not said again.
        if (
          (u.state === "in_progress" || u.state === "pending") &&
          `${step.verb} ${step.what}` !== lastStep
        ) {
          say(step);
        }
        return;
      }
      say(u);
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
  const reads = readsOnce();
  const parts: (string | Promise<string>)[] = [];
  const refs: string[] = [];
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      parts.push(
        checkedBlockOf(db, f, isOpen, undefined, reads).then((c) => {
          if ("why" in c) {
            return "";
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
