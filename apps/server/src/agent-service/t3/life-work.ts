import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { isOwnLife } from "../../core/platform";
import { settings } from "../../core/settings";
import { briefText } from "../../models/prompt-parts";
import type { AgentService } from "../store/agent-service-writes";
import {
  insertLifeWorkHandoff,
  setLifeWorkHandoffError,
} from "../store/thread-writes";
import type { T3 } from "./t3-seat";
import { sendT3, t3Of } from "./t3-seat";

// Life work (his word of 5 Dec 2026): on the Life of the one who builds it (`desk.lifeWork`), a bug he reports or a
// feature he asks of Life in Ask Life goes, from the main session's `delegate_life_change_to_t3`, to one of his two T3 threads
// working on Life's code: `ui` when only its look or screens change, else `core`. So does a complaint whose cause the
// caretaker finds in Life's code, instead of a mail to the developer (`caretakerBriefOf`). Life sends it once; on his
// yes it tells him when it is live (`life-work-live.ts`). No other agent's.
// Privacy: the brief goes to his local T3 server, and from there to the provider that thread runs on (`SECURITY.md`).

/** His Life work threads, read afresh; never a second Life's. */
export const readLifeWork = (isOwn = isOwnLife()) =>
  isOwn ? settings().desk?.lifeWork : undefined;

export const lifeWorkOpeningOf = (lifeWorkId: string): string =>
  briefText("life-work-opening.v2", [], { lifeWorkId });

/** Life work's id, which its last PR names where it runs (`life-work-shipped.json`): 10 hex of its handoff's key. */
export const lifeWorkIdOf = (key: string) => `lw_${digest("sha256", key, 10)}`;

/**
 * `delegate_life_change_to_t3` for an ask (`key`: the caretaker's complaint, or the main session's ask, `hisAskRefOf`): `brief` to
 * his `ui` or `core` Life work thread, once per ask, across restarts (`life_work_handoff`): a repeat gets the first
 * outcome, failed or not, never a second message (T3 may have taken one whose reply was lost). Refused when off.
 * Its id (`lifeWorkIdOf`) is what `notify_when_life_change_is_live` takes.
 */
export async function handLifeWork(
  { db }: AgentService,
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
  insertLifeWorkHandoff(db, {
    error: unconfirmed("still under way"),
    handedAt: clock().toISOString(),
    key,
    thread,
  });
  try {
    await sendT3(
      t3,
      thread,
      `${lifeWorkOpeningOf(lifeWorkIdOf(key))}\n\n${brief}`
    );
  } catch (e) {
    const error = unconfirmed((e as Error).message.slice(-200));
    setLifeWorkHandoffError(db, key, error);
    throw new Error(error, { cause: e });
  }
  setLifeWorkHandoffError(db, key, null);
  return { id: lifeWorkIdOf(key), thread };
}
