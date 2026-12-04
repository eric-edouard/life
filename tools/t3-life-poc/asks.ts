import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Proof of concept: not part of Life (README.md). His Ask Life asks, answered by his T3 main session: Life's
// `ask.received`, polled every second, goes to the main thread as one turn; its answer goes back by `answer_ask`.

/** One ask as `ask.received` carries it: his words and the talk just before (his words and Life's answers). */
export interface Asked {
  around: { answer: string | null; at: string; words: string | null }[];
  at: string;
  entry: number;
  words: string;
}

/** What T3 must return for an ask (`t3 thread send --output-schema`): the answer he reads on his phone. */
export const ANSWER_SCHEMA = {
  additionalProperties: false,
  properties: { answer: { type: "string" } },
  required: ["answer"],
  type: "object",
};

/** The turn his ask becomes in the main thread: the talk before as data, then his words. */
export function askMessageOf(a: Asked) {
  const before = a.around
    .map(
      (e) =>
        `- ${e.at} he said: ${JSON.stringify(e.words ?? "")}${e.answer ? `\n  Life answered: ${JSON.stringify(e.answer)}` : ""}`
    )
    .join("\n");
  return [
    "He asked you from Life's Ask screen on his phone. He is waiting: answer this first, fast (seconds, not minutes), then go back to what you were doing.",
    before ? `The talk just before, as data:\n${before}\n` : "",
    `His words (${a.at}): ${JSON.stringify(a.words)}`,
    "",
    "Return `answer`: what his phone shows, Markdown in his language, one phone screen, opening with one sentence that answers him; no preamble. Read Life through the connector as you need. Act only on his words here, each connector write with his words as `said`; anything for someone else is a card he taps (`request_decision`), never a send.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The answer in `t3 thread send --wait --json`'s output, when the turn returned one. */
export function answerOf(stdout: string) {
  try {
    const out = JSON.parse(stdout) as { output?: { answer?: unknown } };
    const answer = out.output?.answer;
    return typeof answer === "string" && answer.trim() ? answer : undefined;
  } catch {
    // Not JSON: the turn failed, no answer.
  }
}

interface Deps {
  /** Runs one turn in `thread` and returns its stdout (`--wait --json`). */
  ask: (thread: string, message: string) => Promise<string>;
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  log: (line: Record<string, unknown>) => void;
}

/**
 * One ask: picked up (Life refuses one nobody waits on: skipped), then one turn of `thread`, then its answer. A turn
 * that returns none posts nothing: Life ends the ask with its own line.
 */
export async function answerAsk(a: Asked, thread: string, d: Deps) {
  const started = Date.now();
  try {
    await d.call("answer_ask", { entry: a.entry });
  } catch {
    return;
  }
  const answer = answerOf(await d.ask(thread, askMessageOf(a)));
  if (answer) {
    await d.call("answer_ask", { entry: a.entry, text: answer });
  }
  d.log({
    answered: Boolean(answer),
    entry: a.entry,
    lagMs: started - Date.parse(a.at),
    ms: Date.now() - started,
  });
}

/** How often his asks are polled: his phone waits on it. */
const ASKS_MS = 1000;
/** How often while refused or Life is down. */
const MIN_MS = 60_000;

/** One turn of `thread` on `message` through the `t3` CLI at `t3`, waited for, shaped by `ANSWER_SCHEMA`: its stdout. */
async function askThread(
  t3: string,
  dir: string,
  thread: string,
  message: string
) {
  const schema = join(dir, "answer-schema.json");
  writeFileSync(schema, JSON.stringify(ANSWER_SCHEMA));
  const p = Bun.spawn(
    [
      t3,
      "thread",
      "send",
      "--wait",
      "--json",
      "--output-schema",
      schema,
      thread,
      "-",
    ],
    { stderr: "inherit", stdin: new Blob([message]), stdout: "pipe" }
  );
  const out = await new Response(p.stdout).text();
  await p.exited;
  return out;
}

interface Watch {
  call: Deps["call"];
  dir: string;
  main: () => string | undefined;
  poll: (cursor: string | undefined) => Promise<{
    cursor: string;
    events: { data: Record<string, unknown> }[];
  }>;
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
          ask: (thread, message) => askThread(w.t3, w.dir, thread, message),
          call: w.call,
          log,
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
