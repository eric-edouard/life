import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { removeAllBut } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { CallReads } from "../../models/contract/model-call";
import { isModelPaused } from "../../models/runtime-auth";
import { hasDeletedSince } from "../corrections/corrections";
import type { Step } from "../runs/run";
import { visualFileOf } from "../runs/visual-cache";

// The loop the generated texts of a page share (the person now, the person portrait, the matter briefing): what is due,
// one call each, two at a time, and what stops it, counts as a try or is never kept. Each part owns its input, its checks and its file.

const CONCURRENCY = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_TRIES = 2;
/** The second try waits this long, so a short provider problem doesn't use up both. */
const RETRY_AFTER = 5 * MIN;
/** Reading an engine starts its own program, so one reading holds this long. */
const ENGINE_READ_EVERY = 5 * MIN;

/** A person's bare id; a matter's ref is one already. */
const idOf = (ref: string) => ref.replace(/^person:/u, "");
/** The file `dir` keeps for `ref`. */
export const pageFileOf = (dir: string, ref: string) =>
  visualFileOf(dir, idOf(ref));

/** Failures by input hash, since the host started. A hash names its prompt, so no two parts share one. */
const failures = new Map<string, { at: number; count: number }>();

const isOutOfTries = (hash: string) =>
  (failures.get(hash)?.count ?? 0) >= MAX_TRIES;
const mayTry = (hash: string) => {
  const failed = failures.get(hash);
  return (
    !failed ||
    (!isOutOfTries(hash) && clock().getTime() - failed.at >= RETRY_AFTER)
  );
};

/** One part of the page, as the loop needs it. */
export interface PagePass<Input, Reply> {
  /** The run its calls are made in, begun only when someone is due. */
  begin: () => Promise<Step>;
  /** The reply as it is kept. Throws why not: a failed try. */
  check: (
    reply: unknown,
    input: Input,
    today: string
  ) => Promise<Reply> | Reply;
  dir: string;
  hashOf: (input: Input) => string;
  /** Whether what is kept stands for exactly `input`, read since `readAt`: then no call is made. */
  isCurrent: (
    ref: string,
    input: Input,
    readAt: Date
  ) => Promise<boolean> | boolean;
  /** `subjects` is everyone there is: every file that no longer stands goes at once (its words may be deleted ones). */
  isEveryone: boolean;
  /** Whether what is kept from an older input may still show while its next try waits. */
  isStillShown: (ref: string, input: Input) => Promise<boolean> | boolean;
  /** Whether the engine can be asked now (signed in, under its reserve). */
  mayAsk: () => Promise<boolean>;
  prompt: string;
  /** The input for `ref` now; undefined when it has nothing to say. Throws when it can't be read. */
  readInput: (ref: string) => Promise<Input | undefined>;
  readsOf: (ref: string, input: Input) => CallReads;
  /** What the call is shown of its input, beside `today`. */
  shownOf: (input: Input) => object;
  subjects: readonly string[];
  timeoutMs: number;
  write: (
    ref: string,
    reply: Reply,
    from: { hash: string; input: Input; readAt: Date }
  ) => Promise<void> | void;
}

/**
 * Writes the part of each of `subjects` whose input has none yet, two at a time; an unchanged one costs no call. The
 * input is read again right before the call, once the engine is known to answer, and before the write, so words deleted
 * or hidden meanwhile are neither sent nor kept. `mayAsk` is read at most every five minutes, and again after a failed
 * call: when the engine can't be asked, the pass stops and no try is counted. One whose input can't be read keeps its
 * file and is skipped.
 */
export async function writePageParts<Input, Reply>(
  step: "matter-briefing" | "person-now" | "person-portrait",
  pass: PagePass<Input, Reply>
) {
  const { dir, hashOf, isCurrent, readInput, subjects } = pass;
  let reading: { answer: Promise<boolean>; at: number } | undefined;
  const readEngine = async () => {
    const at = clock().getTime();
    // One that can't say whether it is signed in passes, as an unread quota does.
    reading = { answer: pass.mayAsk().catch(() => true), at };
    return await reading.answer;
  };
  const isAnswering = async () =>
    reading && clock().getTime() - reading.at < ENGINE_READ_EVERY
      ? await reading.answer
      : await readEngine();
  const failed = (ref: string, error: unknown) =>
    log("run.error", { ...errorOf(error), id: ref, step: `memory.${step}` });
  const keep = new Set<string>();
  const due: string[] = [];
  for (const ref of subjects) {
    const readAt = clock();
    try {
      const input = await readInput(ref);
      if (input === undefined) {
        continue;
      }
      if (await isCurrent(ref, input, readAt)) {
        keep.add(pageFileOf(dir, ref));
        continue;
      }
      const hash = hashOf(input);
      if (mayTry(hash)) {
        due.push(ref);
      }
      if (!isOutOfTries(hash) && (await pass.isStillShown(ref, input))) {
        keep.add(pageFileOf(dir, ref));
      }
    } catch (error) {
      keep.add(pageFileOf(dir, ref));
      failed(ref, error);
    }
  }
  if (pass.isEveryone) {
    await removeAllBut(dir, keep);
  }
  const counts = { failed: 0, written: 0 };
  if (due.length === 0 || !(await isAnswering())) {
    return counts;
  }

  const run = await pass.begin();
  let inARow = 0;
  let isStopped = false;
  const write = async (ref: string) => {
    let hash: string | undefined;
    try {
      // First: it can take a while, and nothing slow may stand between reading his words and sending them.
      if (!(await isAnswering())) {
        isStopped = true;
        return;
      }
      const readAt = clock();
      const input = await readInput(ref);
      if (input === undefined || (await isCurrent(ref, input, readAt))) {
        return;
      }
      hash = hashOf(input);
      const reply = await run.ask({
        dir: join(run.dir, idOf(ref)),
        // `today` is outside the key: the clock alone never writes a page again.
        input: { ...pass.shownOf(input), today: run.today },
        prompt: pass.prompt,
        reads: pass.readsOf(ref, input),
        timeoutMs: pass.timeoutMs,
      });
      const checked = await pass.check(reply, input, run.today);
      inARow = 0;
      const now = await readInput(ref);
      if (
        now === undefined ||
        hashOf(now) !== hash ||
        hasDeletedSince(readAt)
      ) {
        return;
      }
      await pass.write(ref, checked, { hash, input, readAt });
      counts.written += 1;
    } catch (error) {
      if (isModelPaused(error)) {
        isStopped = true;
        return;
      }
      failed(ref, error);
      // A sign-in or a reserve that ended since the last reading is what failed it, not the page.
      if (!(await readEngine())) {
        isStopped = true;
        return;
      }
      counts.failed += 1;
      inARow += 1;
      if (hash !== undefined) {
        failures.set(hash, {
          at: clock().getTime(),
          count: (failures.get(hash)?.count ?? 0) + 1,
        });
      }
    }
  };
  const queue = due.values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const ref of queue) {
        await write(ref);
        if (isStopped || inARow >= MAX_CONSECUTIVE_FAILURES) {
          return;
        }
      }
    })
  );
  run.end({ ...counts, total: due.length });
  return counts;
}
