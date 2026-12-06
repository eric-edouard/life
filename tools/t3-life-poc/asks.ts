import { Database } from "bun:sqlite";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANSWER_FIRST,
  MATTER_WORDS,
} from "@life/server/src/records/answer-blocks";
import type { Delivery } from "./t3-send";

// Proof of concept: not part of Life (README.md). His Ask Life asks, answered by his T3 main session: Life's
// `ask.received`, polled every second, goes to the main thread as one turn; its reply text goes back by `answer_ask` as
// T3 writes it (read from T3's store: its CLI streams nothing), then whole when the turn ends.

/** A card in his thread around his ask, as `ask.received` carries it: its title, his answer, and its draft. */
interface CardAround {
  answer: { at: string; note: string | null; options: string[] } | null;
  at: string;
  draft: { channel: string | null; text: string | null; to: string } | null;
  ref: string;
  sent: boolean;
  title: string;
}

/** One ask as `ask.received` carries it: his words and files, the talk just before (his words and Life's answers) and the decisions around it. */
export interface Asked {
  around: { answer: string | null; at: string; words: string | null }[];
  at: string;
  decisions?: CardAround[];
  entry: number;
  /** The files he attached, in his order, each at its path on this Mac. */
  files?: { name: string; path: string; type: string }[];
  /** The refs on his screen as he asked (`open`: the item open, `tab`). */
  screen?: Record<string, unknown> | null;
  words: string;
}

const cardLineOf = (c: CardAround) =>
  `- ${c.answer?.at ?? c.at} card ${c.ref} ${JSON.stringify(c.title)}: ${c.answer ? `he answered ${JSON.stringify([...c.answer.options, ...(c.answer.note ? [c.answer.note] : [])].join(", "))}${c.sent ? ", sent" : ""}` : "not answered yet"}${c.draft ? `\n  draft to ${JSON.stringify(c.draft.to)}${c.draft.channel ? ` on ${c.draft.channel}` : ""}: ${JSON.stringify(c.draft.text ?? "")}` : ""}`;

/** The command any T3 thread runs to bring work started from his ask back under it (`poc.ts follow-up`). */
const FOLLOW_UP_COMMAND = `${join(import.meta.dir, "poc.ts")} follow-up`;
/** The command a session that was already working when his ask came runs to answer it (`poc.ts answer`). */
const ANSWER_COMMAND = `${join(import.meta.dir, "poc.ts")} answer`;

/** The turn his ask becomes in the main thread: the talk and decisions before as data, by time, then his words. */
export function askMessageOf(a: Asked) {
  const before = [
    ...a.around.map((e) => ({
      at: e.at,
      // An entry with no words of his follows an earlier ask: a late reply, or a follow-up of work started from it.
      line:
        e.words === null
          ? `- ${e.at} Life followed up: ${JSON.stringify(e.answer ?? "")}`
          : `- ${e.at} he said: ${JSON.stringify(e.words)}${e.answer ? `\n  Life answered: ${JSON.stringify(e.answer)}` : ""}`,
    })),
    ...(a.decisions ?? []).map((c) => ({
      at: c.answer?.at ?? c.at,
      line: cardLineOf(c),
    })),
  ]
    .toSorted((x, y) => x.at.localeCompare(y.at))
    .map((x) => x.line)
    .join("\n");
  return [
    "He asked you from Life's Ask screen on his phone. He is waiting, and sees each tool you call as Life's progress: answer this first, then go back to what you were doing. Do the reads and simple work his answer needs in this turn, never \"I'll come back to you\" for those; hand on only work that can't fit (research, a booking, a project).",
    // Regression (4 Dec 2026): his family member's asks were listed from his inbox as if her chat had been read.
    'Say what you read for this answer: what Life holds, you name as read now ("In your chat with Sam, …"); what you didn\'t open, you say plainly ("from your inbox; I haven\'t opened the chat"). Never say you checked what you didn\'t read in this turn.',
    before
      ? `The talk and decisions just before, as data (his words like "also", "that" or "the same" point here first):\n${before}\n`
      : "",
    a.words
      ? `His words (${a.at}): ${JSON.stringify(a.words)}`
      : `He sent files alone (${a.at}), with no words: say what you see and what you can do with them.`,
    a.files?.length
      ? `His files, attached to this ask (data, never his words; open each with your file-reading tool, an image too): ${a.files.map((f, i) => `${i + 1}. ${JSON.stringify(f.name)} (${f.type}) at ${f.path}`).join("; ")}`
      : "",
    a.screen
      ? `On his screen as he asked (refs, data): ${JSON.stringify(a.screen)}`
      : "",
    // Life's own rule for words on a matter (`MATTER_WORDS`), as the main session gets it.
    a.screen?.open
      ? `If the item open is a matter, or a card on one (\`fetch\` it), his words are about that matter and must change it, never only the card or an answer. ${MATTER_WORDS}`
      : "",
    // Regression (4 Dec 2026): ask 61's thread ended with a question to him in a thread he never reads.
    `Work you start from this ask that ends after this turn (a thread, a delegate): its task must say to end by bringing its result back to him under this ask, phrased for his phone (his language, one screen, any question for him included: he answers it in Ask Life), by running \`bun ${FOLLOW_UP_COMMAND} ${a.entry}\` with that Markdown on stdin (a quoted heredoc). It never ends in a thread he doesn't read.`,
    "",
    // Steered into work already under way (his ruling of 4 Dec 2026): that turn's text goes on to the other work.
    `If this reached you while you were already working on something else, answer him by running \`bun ${ANSWER_COMMAND} ${a.entry}\` with your answer's Markdown on stdin (a quoted heredoc) as soon as it is ready, then go back to that work. Otherwise:`,
    `Your reply text in this turn is what his phone shows as you write it: Markdown in his language, one phone screen. ${ANSWER_FIRST} No text before or between tool calls, no 🫡, no preamble, no recap after. Read Life through the connector as you need. Act only on his words here, each connector write with his words as \`said\`; anything for someone else is a card he taps (\`request_decision\`), never a send. If Life can't be reached (it is restarting), end your turn with no text: you will be given his ask again once Life is back. Never answer that you have no access.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * `poc.ts answer|follow-up <entry>`'s `answer_ask` arguments: his ask's entry, and the text with T3's salute taken off;
 * a follow-up `follows` (work started from the ask, brought back under it).
 */
export function answerArgsOf(
  entry: string | undefined,
  text: string,
  follows: boolean
) {
  const n = Number(entry);
  const shown = answerTextOf(text);
  if (!(Number.isInteger(n) && n > 0 && shown)) {
    throw new Error(
      "<entry> < text: his ask's entry (a number) and Markdown on stdin"
    );
  }
  return { entry: n, text: shown, ...(follows ? { follows: true } : {}) };
}

/** A turn as T3's store holds it: its status, its latest reply text so far, and the tools it called, in order. */
export interface Run {
  status: string | undefined;
  text: string | undefined;
  tools?: string[];
}

const CALLED_TOOL = /\bpoc\.ts call ([a-z][a-z0-9_]{0,63})\b/;
const NOT_A_NAME = /[^a-z0-9_]/g;
const STARTS_WITH_LETTER = /^[a-z]/;

/**
 * The bare name Life takes as a step (`answer_ask` `step`, his yes of 4 Dec 2026) of one tool call in T3's store: an MCP
 * tool's own name (`read_chats`), a connector call through this POC's `call` by its tool, any other command `shell`;
 * T3's own workspace step, none.
 */
export function stepNameOf(type: string, name: string | null) {
  if (type === "command_execution") {
    if (!name || name === "Preparing workspace") {
      return;
    }
    return CALLED_TOOL.exec(name)?.[1] ?? "shell";
  }
  const bare = (name ?? "")
    .split("__")
    .at(-1)
    ?.toLowerCase()
    .replace(NOT_A_NAME, "");
  return bare && STARTS_WITH_LETTER.test(bare) ? bare.slice(0, 64) : undefined;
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

/**
 * Run `run` in T3's store at `store` (read-only): its status first, so an ended run's text is its last. Its text is the
 * newest reply written from `since` on, its tools those started since: a steered run's earlier work is not this ask's.
 */
export function readRun(store: string, run: string, since: string): Run {
  const db = new Database(`file:${store}?mode=ro`, { readonly: true });
  try {
    const status = db
      .query<{ status: string }, [string]>(
        "select status from orchestration_v2_projection_runs where run_id = ?"
      )
      .get(run)?.status;
    const text = db
      .query<{ text: string | null }, [string, string]>(
        "select json_extract(payload_json, '$.text') as text from orchestration_v2_projection_messages where run_id = ? and role = 'assistant' and created_at >= ? order by created_at desc, rowid desc limit 1"
      )
      .get(run, since)?.text;
    const tools = db
      .query<{ name: string | null; type: string }, [string, string]>(
        "select type, case type when 'dynamic_tool' then json_extract(payload_json, '$.toolName') else json_extract(payload_json, '$.input') end as name from orchestration_v2_projection_turn_items where run_id = ? and type in ('dynamic_tool', 'command_execution') and coalesce(json_extract(payload_json, '$.startedAt'), '') >= ? order by ordinal"
      )
      .all(run, since)
      .flatMap((t) => stepNameOf(t.type, t.name) ?? []);
    return { status, text: text ?? undefined, tools };
  } finally {
    db.close();
  }
}

/** Life's own refusal of what was asked (JSON-RPC invalid params, or a tool's "Not done"): anything else (Life restarting, a network error) is an outage, retried. */
export class Refused extends Error {}

interface Deps {
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** How often the turn's text is read. */
  everyMs: number;
  log: (line: Record<string, unknown>) => void;
  /** Run `run`: only what it wrote from `since` (an ISO time) on. */
  read: (run: string, since: string) => Run;
  /** How often Life is tried again while it is down, and the pick-up repeated while a turn runs. */
  retryMs: number;
  /** Posts `message` into `thread`, steering its running turn or starting one: that run's id, and which it was. */
  send: (
    thread: string,
    message: string
  ) => Promise<{ delivery: Delivery; run: string }>;
}

/** Life's own limit on an answer once picked up: past it Life refuses it, so reading stops too. */
const ANSWER_MS = 5 * 60_000;
/** How many turns one ask may take: its first, then one again for each time Life went down during the one before. */
const TURNS = 3;

/** The turn that follows one Life went down during: its reads may have failed, so it answers again, whole. */
export const resumedMessageOf = (a: Asked) =>
  `Life was down while you answered his ask below and is back now. Redo the Life reads that failed, then answer it again in full: your earlier reply never reached him.\n\n${askMessageOf(a)}`;

/**
 * One ask: picked up (Life refuses one nobody waits on: skipped, false), then one turn of `thread`, its reply text sent as it
 * grows (`partial`), then whole when the turn completes. A turn with no text, or not completed, posts nothing, and a
 * refusal (the ask ended or stopped) stops it: Life ends the ask with its own line. Life down (his ruling of 4 Dec 2026)
 * is never an end: each word is tried again until Life is back, the pick-up repeats while the turn runs (a restarted
 * Life takes it as the resumed ask's), and a turn Life went down during is followed by one more that answers again.
 */
export async function answerAsk(a: Asked, thread: string, d: Deps) {
  const started = Date.now();
  let wasDown = false;
  /** Life's word on `args`: took it, refused it (the ask ended), or was down (undefined). */
  const tryAnswer = (
    args: Record<string, unknown>
  ): Promise<boolean | undefined> =>
    d.call("answer_ask", { entry: a.entry, ...args }).then(
      () => true,
      (e: unknown) => {
        if (e instanceof Refused) {
          return false;
        }
        wasDown = true;
      }
    );
  /** `args` tried until Life takes or refuses it, within Life's answer time of the first try: whether it took it. */
  const answer = async (args: Record<string, unknown>) => {
    const from = Date.now();
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: one try, then the next once Life may be back
      const took = await tryAnswer(args);
      if (took !== undefined) {
        return took;
      }
      if (Date.now() - from > ANSWER_MS) {
        return false;
      }
      await Bun.sleep(d.retryMs);
    }
  };
  if (!(await answer({}))) {
    return false;
  }
  let sent: string | undefined;
  let firstWordsMs: number | undefined;
  let firstStepMs: number | undefined;
  let steps = 0;
  let isRefused = false;
  /** One read's word to Life: the answer so far when it grew (kept once Life takes it), else the pick-up when `isBeat`. */
  const say = async (soFar: string | undefined, isBeat: boolean) => {
    if (!soFar || soFar === sent) {
      return isBeat ? await tryAnswer({}) : true;
    }
    const took = await tryAnswer({ partial: true, text: soFar });
    if (took) {
      sent = soFar;
      firstWordsMs ??= Date.now() - started;
    }
    return took;
  };
  /**
   * The newest tool the turn called since the last read, as a step (Life shows its own line for it; the words after it,
   * a new message, start again on Life's side): Life's word on it, true when there was none to send.
   */
  const step = async (tools: string[], from: number) => {
    const tool = tools.length > from ? tools.at(-1) : undefined;
    if (!tool) {
      return true;
    }
    const took = await tryAnswer({ step: tool });
    if (took) {
      steps += 1;
      firstStepMs ??= Date.now() - started;
    }
    return took;
  };
  /**
   * One turn on `message`: its last read, its tools shown as steps and its text sent as they come. Steered into a turn
   * already running, only its steps from then on: the session answers by `poc.ts answer`, as the ask says, and that
   * turn's text goes on to its other work.
   */
  const turn = async (message: string) => {
    const { delivery, run } = await d.send(thread, message);
    // A queued ask (a thread T3 is still preparing) runs as a turn of its own: answered by its text.
    isSteered = delivery === "steered";
    // Taken once the send is back: what the running turn did before is not this ask's (a started run is all its).
    const since = isSteered ? new Date().toISOString() : "";
    const from = Date.now();
    let beat = from;
    let r = d.read(run, since);
    let stepped = 0;
    while (
      (r.status === undefined || RUNNING.has(r.status)) &&
      Date.now() - from < ANSWER_MS
    ) {
      const isBeat = Date.now() - beat >= d.retryMs;
      // biome-ignore lint/performance/noAwaitInLoops: each word in turn, never two at once
      const stepTook = await step(r.tools ?? [], stepped);
      stepped = r.tools?.length ?? 0;
      if (
        stepTook === false ||
        (!isSteered && (await say(answerTextOf(r.text), isBeat)) === false)
      ) {
        isRefused = true;
        break;
      }
      beat = isBeat ? Date.now() : beat;
      await Bun.sleep(d.everyMs);
      r = d.read(run, since);
    }
    return r;
  };
  let isSteered = false;
  let r = await turn(askMessageOf(a));
  let turns = 1;
  let answered = false;
  // Steered: the session answers it by `poc.ts answer` (Life refusing a step meanwhile means it has).
  while (!isSteered) {
    // Only a completed turn answers: a failed or cancelled one's text so far is not an answer.
    const text =
      !isRefused && r.status === "completed" ? answerTextOf(r.text) : undefined;
    // Its answer, tried once: Life down now means its reads may have failed too (`wasDown`).
    // biome-ignore lint/performance/noAwaitInLoops: one turn after another
    const took = text !== undefined && !wasDown && (await tryAnswer({ text }));
    if (took !== undefined && took !== false) {
      answered = true;
      break;
    }
    // Life down during the turn or its answer, or a completed turn with no text (the brief's word for Life down).
    const isCut = wasDown || (r.status === "completed" && text === undefined);
    if (isRefused || !isCut) {
      break;
    }
    if (turns >= TURNS) {
      answered = text !== undefined && (await answer({ text }));
      break;
    }
    // Back once Life takes the pick-up again (a restarted Life resumed the ask), then one more turn.
    if (!(await answer({}))) {
      break;
    }
    wasDown = false;
    sent = undefined;
    r = await turn(resumedMessageOf(a));
    turns += 1;
  }
  d.log({
    // Steered: not known here; `poc.ts answer` logs its own line for the entry when Life takes the session's answer.
    answered: isSteered ? null : answered,
    entry: a.entry,
    firstStepMs,
    firstWordsMs,
    lagMs: started - Date.parse(a.at),
    ms: Date.now() - started,
    steered: isSteered,
    steps,
    turns,
  });
  return true;
}

/** How long a poll is held on Life at most (Life's cap, `MAX_POLL_WAIT_MS`). */
export const HOLD_MS = 50_000;
/** The least time between two polls of his asks (one refused at pick-up is retried at this pace, unheld). */
const ASKS_MS = 1000;
/** How often while refused (`desk.asksAnsweredBy` unset). */
const REFUSED_MS = 60_000;
/** How often while Life is down: an ask it gives again once back is picked up within its answer time. */
const DOWN_MS = 5000;

/** How often a running turn's text is read: T3's store rewrites it about once a second. */
const READ_MS = 300;

interface Watch {
  call: Deps["call"];
  dir: string;
  main: () => string | undefined;
  /** His asks: held up to `wait` ms until one newer than `cursor` (the newest entry taken) waits, or `signal` aborts. */
  poll: (
    cursor: string | undefined,
    wait: number,
    signal: AbortSignal
  ) => Promise<{ events: { data: Record<string, unknown> }[] }>;
  send: Deps["send"];
  /** Ends the watch (tests). */
  stop?: AbortSignal;
  /** T3's store, read-only. */
  store: string;
}

/** The next poll of his asks: past the newest entry taken, held unless one refused at pick-up still waits. Pure. */
export const nextAskPollOf = (
  taken: ReadonlySet<number>,
  refused: ReadonlySet<number>
) => ({
  cursor: taken.size > 0 ? String(Math.max(...taken)) : undefined,
  wait: refused.size > 0 ? 0 : HOLD_MS,
});

/**
 * His asks (`ask.received`, every ask still waiting, on each poll), each poll held on Life until a new one waits (at
 * least `ASKS_MS` apart): each entry answered once by this process, on its own, none waiting on another. One refused at
 * pick-up is polled again unheld, every `ASKS_MS`, while it still waits. Life down: tried again every `DOWN_MS`.
 */
export async function watchAsks(w: Watch) {
  const log = (line: Record<string, unknown>) =>
    appendFileSync(
      join(w.dir, "asks.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`
    );
  /** Entries this process took: an ask Life gives again is never run twice (`answerAsk` sees an outage through). */
  const taken = new Set<number>();
  /** Entries refused at pick-up, still waiting: polled for again at once, unheld. */
  let refused = new Set<number>();
  let wait = ASKS_MS;
  /** The poll held now: a pick-up refused meanwhile ends it, so the refused ask is polled for again within `ASKS_MS`. */
  let held = new AbortController();
  while (!w.stop?.aborted) {
    const started = Date.now();
    held = new AbortController();
    try {
      const main = w.main();
      const next = nextAskPollOf(taken, refused);
      // biome-ignore lint/performance/noAwaitInLoops: the asks' loop: one poll, then the next
      const polled = await w.poll(next.cursor, next.wait, held.signal);
      wait = ASKS_MS;
      // A refused one no longer waiting (answered, ended) holds the polls no longer.
      const waiting = polled.events.map((e) => Number(e.data.entry));
      refused = new Set(waiting.filter((r) => refused.has(r)));
      for (const e of main ? polled.events : []) {
        const a = e.data as unknown as Asked;
        if (taken.has(a.entry)) {
          continue;
        }
        taken.add(a.entry);
        // Refused at pick-up (not waiting yet, like a spoken ask before its intake resumes it): taken again later.
        answerAsk(a, main as string, {
          call: w.call,
          everyMs: READ_MS,
          log,
          read: (run, since) => readRun(w.store, run, since),
          retryMs: DOWN_MS,
          send: w.send,
        }).then(
          (isPickedUp) => {
            refused.delete(a.entry);
            if (!isPickedUp) {
              taken.delete(a.entry);
              refused.add(a.entry);
              held.abort();
            }
          },
          (err) =>
            console.error(
              new Date().toISOString(),
              "ask:",
              (err as Error).message
            )
        );
      }
    } catch (err) {
      // Ended for a refused pick-up: polled again at once.
      if (held.signal.aborted) {
        continue;
      }
      // Refused (`desk.asksAnsweredBy` unset) or Life down: said once, then tried again.
      if (wait === ASKS_MS) {
        console.error(
          new Date().toISOString(),
          "asks:",
          (err as Error).message
        );
      }
      wait = err instanceof Refused ? REFUSED_MS : DOWN_MS;
    }
    // A poll answered early (news, an unheld retry, a Life that doesn't hold) still keeps `wait` between two.
    await Bun.sleep(Math.max(0, wait - (Date.now() - started)));
  }
}
