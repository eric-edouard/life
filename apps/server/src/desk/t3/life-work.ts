import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { isOwnLife } from "../../core/platform";
import { readSettings } from "../../core/settings";
import { briefText } from "../../models/prompt-parts";
import type { Desk } from "../store/desk-store";
import { sendT3, type T3, t3Of } from "./t3-seat";

// Life work (his word of 5 Dec 2026): on the Life of the one who builds it (`desk.lifeWork`), a bug he reports or a
// feature he asks of Life in Ask Life goes, from the main session's `hand_life_work`, to one of his two T3 threads
// working on Life's code: `ui` when only its look or screens change, else `core`. So does a complaint whose cause the
// caretaker finds in Life's code, instead of a mail to the developer (`caretakerBriefOf`). Life sends it once; on his
// yes it tells him when it is live (`life-work-live.ts`). No other agent's.
// Privacy: the brief goes to his local T3 server, and from there to the provider that thread runs on (`SECURITY.md`).

/** His Life work threads, read afresh; never a second Life's. */
export const readLifeWork = (isOwn = isOwnLife()) =>
  isOwn ? readSettings().desk?.lifeWork : undefined;

/** Life work's id, which its last PR names where it runs (`life-work-shipped.json`): 10 hex of its handoff's key. */
export const lifeWorkIdOf = (key: string) => `lw_${digest("sha256", key, 10)}`;

/** What the thread is told to do once the work is done, so Life knows when it is live. */
const shippedLineOf = (id: string) =>
  `When this work is done, its last PR adds "${id}" to apps/server/src/desk/t3/life-work-shipped.json, listing where it runs: "mac" (Life.app, its server, prompts), "phone" (the phone app), or both. A revert takes it out.`;

/**
 * `hand_life_work` for an ask (`key`: the caretaker's complaint, or the main session's ask, `hisAskRefOf`): `brief` to
 * his `ui` or `core` Life work thread, once per ask, across restarts (`life_work_handoff`): a repeat gets the first
 * outcome, failed or not, never a second message (T3 may have taken one whose reply was lost). Refused when off.
 * Its id (`lifeWorkIdOf`) is what `follow_life_work` takes.
 */
export async function handLifeWork(
  { db }: Desk,
  key: string,
  to: "core" | "ui",
  brief: string,
  work = readLifeWork(),
  t3: T3 = t3Of()
) {
  if (!work) {
    throw new Error("Not done: no Life work threads here.");
  }
  const first = db
    .query<{ error: string | null; thread: string }, [string]>(
      "select thread, error from life_work_handoff where key = ?"
    )
    .get(key);
  if (first) {
    if (first.error) {
      throw new Error(first.error);
    }
    return { id: lifeWorkIdOf(key), thread: first.thread };
  }
  const thread = work[to];
  // Written before the send as not confirmed, cleared once T3 confirms: one cut by a crash never reads as taken.
  const unconfirmed = (why: string) =>
    `Not done: T3 did not confirm it took this (${why}): tell him it may not have reached his ${to} thread.`;
  db.run(
    "insert into life_work_handoff (key, thread, handed_at, error) values (?, ?, ?, ?)",
    [key, thread, clock().toISOString(), unconfirmed("still under way")]
  );
  try {
    await sendT3(
      t3,
      thread,
      `${briefText("life-work-opening.v1")}\n\n${brief}\n\n${shippedLineOf(lifeWorkIdOf(key))}`
    );
  } catch (e) {
    const error = unconfirmed((e as Error).message.slice(-200));
    db.run("update life_work_handoff set error = ? where key = ?", [
      error,
      key,
    ]);
    throw new Error(error, { cause: e });
  }
  db.run("update life_work_handoff set error = null where key = ?", [key]);
  return { id: lifeWorkIdOf(key), thread };
}
