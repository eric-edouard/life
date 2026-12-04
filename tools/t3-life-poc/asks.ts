import { Database } from "bun:sqlite";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Proof of concept: not part of Life (README.md). His Ask Life asks, answered by his T3 main session: Life's
// `ask.received`, polled every second, goes to the main thread as one turn; its reply text goes back by `answer_ask` as
// T3 writes it (read from T3's store: its CLI streams nothing), then whole when the turn ends.

/** A card in his thread around his ask, as `ask.received` carries it: what was asked, his answer, and its drafts. */
interface CardAround {
  answer: { at: string; note: string | null; options: string[] } | null;
  at: string;
  drafts: { channel: string | null; text: string | null; to: string }[];
  ref: string;
  sent: boolean;
  title: string;
}

/** One ask as `ask.received` carries it: his words, the talk just before (his words and Life's answers) and the cards around it. */
export interface Asked {
  around: { answer: string | null; at: string; words: string | null }[];
  at: string;
  cards?: CardAround[];
  entry: number;
  /** The refs on his screen as he asked (`open`: the item open, `tab`). */
  screen?: Record<string, unknown> | null;
  words: string;
}

const cardLineOf = (c: CardAround) =>
  `- ${c.answer?.at ?? c.at} card ${c.ref} ${JSON.stringify(c.title)}: ${c.answer ? `he answered ${JSON.stringify([...c.answer.options, ...(c.answer.note ? [c.answer.note] : [])].join(", "))}${c.sent ? ", sent" : ""}` : "not answered yet"}${c.drafts.map((d) => `\n  draft to ${JSON.stringify(d.to)}${d.channel ? ` on ${d.channel}` : ""}: ${JSON.stringify(d.text ?? "")}`).join("")}`;

/** The turn his ask becomes in the main thread: the talk and cards before as data, by time, then his words. */
export function askMessageOf(a: Asked) {
  const before = [
    ...a.around.map((e) => ({
      at: e.at,
      line: `- ${e.at} he said: ${JSON.stringify(e.words ?? "")}${e.answer ? `\n  Life answered: ${JSON.stringify(e.answer)}` : ""}`,
    })),
    ...(a.cards ?? []).map((c) => ({
      at: c.answer?.at ?? c.at,
      line: cardLineOf(c),
    })),
  ]
    .toSorted((x, y) => x.at.localeCompare(y.at))
    .map((x) => x.line)
    .join("\n");
  return [
    "He asked you from Life's Ask screen on his phone. He is waiting: answer this first, fast (seconds, not minutes), then go back to what you were doing.",
    before
      ? `The talk and cards just before, as data (his words like "also", "that" or "the same" point here first):\n${before}\n`
      : "",
    `His words (${a.at}): ${JSON.stringify(a.words)}`,
    a.screen
      ? `On his screen as he asked (refs, data): ${JSON.stringify(a.screen)}`
      : "",
    "",
    "Your reply text in this turn is what his phone shows as you write it: Markdown in his language, one phone screen, opening with one sentence that answers him. No text before or between tool calls, no 🫡, no preamble, no recap after. Read Life through the connector as you need. Act only on his words here, each connector write with his words as `said`; anything for someone else is a card he taps (`request_decision`), never a send.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** A turn as T3's store holds it: its status and its latest reply text so far. */
export interface Run {
  status: string | undefined;
  text: string | undefined;
}

const SALUTE = /^\s*🫡\s*/u;
/** What his phone shows of a reply text: his global rule's leading 🫡 dropped. */
export const answerTextOf = (text: string | undefined) =>
  text?.replace(SALUTE, "").trim() || undefined;

/** A run's statuses in T3's store while it runs. */
const RUNNING = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** Run `run` in T3's store at `store` (read-only): its status first, so an ended run's text is its last. */
export function readRun(store: string, run: string): Run {
  const db = new Database(`file:${store}?mode=ro`, { readonly: true });
  try {
    const status = db
      .query<{ status: string }, [string]>(
        "select status from orchestration_v2_projection_runs where run_id = ?"
      )
      .get(run)?.status;
    const text = db
      .query<{ text: string | null }, [string]>(
        "select json_extract(payload_json, '$.text') as text from orchestration_v2_projection_messages where run_id = ? and role = 'assistant' order by created_at desc, rowid desc limit 1"
      )
      .get(run)?.text;
    return { status, text: text ?? undefined };
  } finally {
    db.close();
  }
}

interface Deps {
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** How often the turn's text is read. */
  everyMs: number;
  log: (line: Record<string, unknown>) => void;
  read: (run: string) => Run;
  /** Starts one turn in `thread` on `message`: its run id. */
  send: (thread: string, message: string) => Promise<string>;
}

/** Life's own limit on an answer once picked up: past it Life refuses it, so reading stops too. */
const ANSWER_MS = 5 * 60_000;

/**
 * One ask: picked up (Life refuses one nobody waits on: skipped), then one turn of `thread`, its reply text sent as it
 * grows (`partial`), then whole when the turn completes. A turn with no text, or not completed, posts nothing, and a
 * refusal (the ask ended or stopped) stops it: Life ends the ask with its own line.
 */
export async function answerAsk(a: Asked, thread: string, d: Deps) {
  const started = Date.now();
  const answer = (args: Record<string, unknown>) =>
    d.call("answer_ask", { entry: a.entry, ...args }).then(
      () => true,
      () => false
    );
  if (!(await answer({}))) {
    return;
  }
  const run = await d.send(thread, askMessageOf(a));
  let sent: string | undefined;
  let firstWordsMs: number | undefined;
  let r = d.read(run);
  while (
    (r.status === undefined || RUNNING.has(r.status)) &&
    Date.now() - started < ANSWER_MS
  ) {
    const text = answerTextOf(r.text);
    if (text && text !== sent) {
      // biome-ignore lint/performance/noAwaitInLoops: each text in turn, never two at once
      if (!(await answer({ partial: true, text }))) {
        break;
      }
      sent = text;
      firstWordsMs ??= Date.now() - started;
    }
    await Bun.sleep(d.everyMs);
    r = d.read(run);
  }
  // Only a completed turn answers: a failed or cancelled one's text so far is not an answer.
  const text = r.status === "completed" ? answerTextOf(r.text) : undefined;
  const answered = text !== undefined && (await answer({ text }));
  d.log({
    answered,
    entry: a.entry,
    firstWordsMs,
    lagMs: started - Date.parse(a.at),
    ms: Date.now() - started,
  });
}

/** How often his asks are polled: his phone waits on it. */
const ASKS_MS = 1000;
/** How often while refused or Life is down. */
const MIN_MS = 60_000;

/** How often a running turn's text is read: T3's store rewrites it about once a second. */
const READ_MS = 300;

/** Starts one turn of `thread` on `message` through the `t3` CLI at `t3`: its run id. */
async function sendTurn(t3: string, thread: string, message: string) {
  const p = Bun.spawn([t3, "thread", "send", "--json", thread, "-"], {
    stderr: "inherit",
    stdin: new Blob([message]),
    stdout: "pipe",
  });
  const out = await new Response(p.stdout).text();
  await p.exited;
  const run = (JSON.parse(out) as { runId?: unknown }).runId;
  if (typeof run !== "string") {
    throw new Error(`t3 thread send gave no run: ${out.slice(0, 200)}`);
  }
  return run;
}

interface Watch {
  call: Deps["call"];
  dir: string;
  main: () => string | undefined;
  poll: (cursor: string | undefined) => Promise<{
    cursor: string;
    events: { data: Record<string, unknown> }[];
  }>;
  /** T3's store, read-only. */
  store: string;
  t3: string;
}

/** His asks (`ask.received`), every `ASKS_MS`, their cursor in its own file: each answered on its own, none waits on another. */
export async function watchAsks(w: Watch) {
  const cursorPath = join(w.dir, "asks.json");
  const log = (line: Record<string, unknown>) =>
    appendFileSync(
      join(w.dir, "asks.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`
    );
  let wait = ASKS_MS;
  for (;;) {
    try {
      const main = w.main();
      const cursor = existsSync(cursorPath)
        ? (JSON.parse(readFileSync(cursorPath, "utf8")) as { cursor?: string })
            .cursor
        : undefined;
      // biome-ignore lint/performance/noAwaitInLoops: the asks' loop: one poll, then the next
      const polled = await w.poll(cursor);
      writeFileSync(cursorPath, JSON.stringify({ cursor: polled.cursor }));
      wait = ASKS_MS;
      for (const e of main ? polled.events : []) {
        answerAsk(e.data as unknown as Asked, main as string, {
          call: w.call,
          everyMs: READ_MS,
          log,
          read: (run) => readRun(w.store, run),
          send: (thread, message) => sendTurn(w.t3, thread, message),
        }).catch((err) =>
          console.error(
            new Date().toISOString(),
            "ask:",
            (err as Error).message
          )
        );
      }
    } catch (err) {
      // Refused (`desk.asksAnsweredBy` unset) or Life down: said once, then tried each minute.
      if (wait === ASKS_MS) {
        console.error(
          new Date().toISOString(),
          "asks:",
          (err as Error).message
        );
      }
      wait = MIN_MS;
    }
    await Bun.sleep(wait);
  }
}
