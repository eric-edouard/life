import { isOwnLife } from "../core/platform";
import { readSettings } from "../core/settings";
import { briefText } from "../models/prompt-parts";
import type { Desk } from "./desk-store";
import { sendT3, type T3, t3Of } from "./t3-seat";

// Life work (his word of 5 Dec 2026): on the Life of the one who builds it (`desk.lifeWork`), a bug he reports or a
// feature he asks of Life in Ask Life goes, from the main session's `send_life_work`, to one of his two T3 threads
// working on Life's code: `ui` when only its look or screens change, else `core`. So does a complaint whose cause the
// caretaker finds in Life's code, instead of a mail to the developer (`caretakerBriefOf`). Life sends it and is
// done: he follows it in T3. No other agent's, never followed.
// Privacy: the brief goes to his local T3 server, and from there to the provider that thread runs on (`SECURITY.md`).

/** His Life work threads, read afresh; never a second Life's. */
export const readLifeWork = (isOwn = isOwnLife()) =>
  isOwn ? readSettings().desk?.lifeWork : undefined;

/**
 * Each ask's one send, by its desk and `key` (the main session's turn and his words it matched, or the caretaker's
 * complaint): a repeat gets it, failed or not, never a second message (T3 may have taken one whose reply was lost).
 */
// ponytail: kept until Life restarts, one entry per ask; prune by age if a session ever sends thousands.
const sent = new WeakMap<
  Desk["db"],
  Map<string, Promise<{ thread: string }>>
>();

/** `send_life_work` for the ask `key`: `brief` to his `ui` or `core` Life work thread, once per ask; refused when off. */
export function sendLifeWork(
  { db }: Desk,
  key: string,
  to: "core" | "ui",
  brief: string,
  work = readLifeWork(),
  t3: T3 = t3Of()
) {
  const sends = sent.get(db) ?? new Map<string, Promise<{ thread: string }>>();
  sent.set(db, sends);
  const once = sends.get(key) ?? send(to, brief, work, t3);
  sends.set(key, once);
  return once;
}

async function send(
  to: "core" | "ui",
  brief: string,
  work: ReturnType<typeof readLifeWork>,
  t3: T3
) {
  if (!work) {
    throw new Error("Not done: no Life work threads here.");
  }
  const thread = work[to];
  await sendT3(
    t3,
    thread,
    `${briefText("life-work-opening.v1")}\n\n${brief}`
  ).catch((error: unknown) => {
    throw new Error(
      `Not done: T3 did not confirm it took this (${(error as Error).message.slice(-200)}): tell him it may not have reached his ${to} thread.`
    );
  });
  return { thread };
}
