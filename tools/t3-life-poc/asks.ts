import { Database } from "bun:sqlite";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

// Proof of concept: not part of Life (README.md). His Ask Life asks, answered by his T3 main session: Life's
// `ask.received`, polled every second, goes to the main thread as one turn; its reply text goes back by `answer_ask` as
// T3 writes it (read from T3's store: its CLI streams nothing), then whole when the turn ends.

/** A card in his thread around his ask, as `ask.received` carries it: its title, his answer, and its drafts. */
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

/** The command any T3 thread runs to bring work started from his ask back under it (`poc.ts follow-up`). */
const FOLLOW_UP_COMMAND = `${join(import.meta.dir, "poc.ts")} follow-up`;

/** The turn his ask becomes in the main thread: the talk and cards before as data, by time, then his words. */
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
    ...(a.cards ?? []).map((c) => ({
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
      ? `The talk and cards just before, as data (his words like "also", "that" or "the same" point here first):\n${before}\n`
      : "",
    `His words (${a.at}): ${JSON.stringify(a.words)}`,
    a.screen
      ? `On his screen as he asked (refs, data): ${JSON.stringify(a.screen)}`
      : "",
    // Life's own line for words on a matter (`matterLineOf`, desk/main-session-prompt.ts), as the main session gets it.
    a.screen?.open
      ? `If the item open is a matter, or a card on one (\`fetch\` it), his words are about that matter and must change it, never only the card or an answer. Done: \`correct_memory\` kind \`outdated\` on it. Someone else handles it, or it is not his: the same with \`outcome\` \`dropped\`, off his list. He will do it himself: \`matter-holder\` \`owner\`. Not now: \`matter-later\`, with \`until\` when he named a time. Work for Life: start it like any ask. Then say in one short sentence what changed ("Off your list: Sam is on it.").`
      : "",
    // Regression (4 Dec 2026): ask 61's thread ended with a question to him in a thread he never reads.
    `Work you start from this ask that ends after this turn (a thread, a delegate): its task must say to end by bringing its result back to him under this ask, phrased for his phone (his language, one screen, any question for him included: he answers it in Ask Life), by running \`bun ${FOLLOW_UP_COMMAND} ${a.entry}\` with that Markdown on stdin (a quoted heredoc). It never ends in a thread he doesn't read.`,
    "",
    "Your reply text in this turn is what his phone shows as you write it: Markdown in his language, one phone screen, opening with one sentence that answers him. No text before or between tool calls, no 🫡, no preamble, no recap after. Read Life through the connector as you need. Act only on his words here, each connector write with his words as `said`; anything for someone else is a card he taps (`request_decision`), never a send. If Life can't be reached (it is restarting), end your turn with no text: you will be given his ask again once Life is back. Never answer that you have no access.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** `poc.ts follow-up <entry>`'s `answer_ask` arguments: his ask's entry, and the text with T3's salute taken off. */
export function followUpArgsOf(entry: string | undefined, text: string) {
  const n = Number(entry);
  const shown = answerTextOf(text);
  if (!(Number.isInteger(n) && n > 0 && shown)) {
    throw new Error(
      "follow-up <entry> < text: his ask's entry (a number) and Markdown on stdin"
    );
  }
  return { entry: n, follows: true, text: shown };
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
    const tools = db
      .query<{ name: string | null; type: string }, [string]>(
        "select type, case type when 'dynamic_tool' then json_extract(payload_json, '$.toolName') else json_extract(payload_json, '$.input') end as name from orchestration_v2_projection_turn_items where run_id = ? and type in ('dynamic_tool', 'command_execution') order by ordinal"
      )
      .all(run)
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
  read: (run: string) => Run;
  /** How often Life is tried again while it is down, and the pick-up repeated while a turn runs. */
  retryMs: number;
  /** Starts one turn in `thread` on `message`: its run id. */
  send: (thread: string, message: string) => Promise<string>;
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
  /** One turn on `message`: its last read, its tools shown as steps and its text sent as they come. */
  const turn = async (message: string) => {
    const run = await d.send(thread, message);
    const from = Date.now();
    let beat = from;
    let r = d.read(run);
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
        (await say(answerTextOf(r.text), isBeat)) === false
      ) {
        isRefused = true;
        break;
      }
      beat = isBeat ? Date.now() : beat;
      await Bun.sleep(d.everyMs);
      r = d.read(run);
    }
    return r;
  };
  let r = await turn(askMessageOf(a));
  let turns = 1;
  let answered = false;
  for (;;) {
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
    answered,
    entry: a.entry,
    firstStepMs,
    firstWordsMs,
    lagMs: started - Date.parse(a.at),
    ms: Date.now() - started,
    steps,
    turns,
  });
  return true;
}

/** How often his asks are polled: his phone waits on it. */
const ASKS_MS = 1000;
/** How often while refused (`desk.asksAnsweredBy` unset). */
const REFUSED_MS = 60_000;
/** How often while Life is down: an ask it gives again once back is picked up within its answer time. */
const DOWN_MS = 5000;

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
  poll: () => Promise<{ events: { data: Record<string, unknown> }[] }>;
  /** T3's store, read-only. */
  store: string;
  t3: string;
}

/**
 * His asks (`ask.received`, every ask still waiting, on each poll), every `ASKS_MS`: each entry answered once by this
 * process, on its own, none waiting on another. Life down: tried again every `DOWN_MS`.
 */
export async function watchAsks(w: Watch) {
  const log = (line: Record<string, unknown>) =>
    appendFileSync(
      join(w.dir, "asks.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`
    );
  /** Entries this process took: an ask Life gives again is never run twice (`answerAsk` sees an outage through). */
  const taken = new Set<number>();
  let wait = ASKS_MS;
  for (;;) {
    try {
      const main = w.main();
      // biome-ignore lint/performance/noAwaitInLoops: the asks' loop: one poll, then the next
      const polled = await w.poll();
      wait = ASKS_MS;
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
          read: (run) => readRun(w.store, run),
          retryMs: DOWN_MS,
          send: (thread, message) => sendTurn(w.t3, thread, message),
        }).then(
          (isPickedUp) => isPickedUp || taken.delete(a.entry),
          (err) =>
            console.error(
              new Date().toISOString(),
              "ask:",
              (err as Error).message
            )
        );
      }
    } catch (err) {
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
    await Bun.sleep(wait);
  }
}
