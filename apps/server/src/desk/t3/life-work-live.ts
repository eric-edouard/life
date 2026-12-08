import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { APP_MACHINE_DIR } from "../../core/platform";
import { pushIdOf } from "../../core/push-id";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
import { readVoiceServerStatus } from "../../sources/voice-server/voice-server-status";
import { checkedTextOf } from "../main-session/main-session-lines";
import { followEntry } from "../main-session/thread-entries";
import type { Desk } from "../store/desk-writes";
import { lifeWorkIdOf, readLifeWork } from "./life-work";
import SHIPPED from "./life-work-shipped.json";

// Told when live (his word of 8 Dec 2026, "Make it work", "and a push notification too"): his yes to "tell me when
// it's live" on Life work he handed on (`follow_life_work`) is one `life_work_follow` row; once that work runs where it
// changed, Life writes one entry under his yes and pushes it, once. Where it runs is what the code carries: the work's
// last PR names its id in `life-work-shipped.json` (`mac`, `phone` or both). The Mac's is this running process's copy;
// the phone's is the build its heartbeat names (`executableUUID`), as its kept dSYMs' `build.json` lists it
// (`apps/voice/scripts/dsyms.ts`). A phone build Life can't name (none kept) leaves it waiting, never told early.

type Where = "mac" | "phone";

/** A Life work id as `lifeWorkIdOf` makes it. */
export const LIFE_WORK_ID = /^lw_[0-9a-f]{10}$/;

/** Where each finished piece of Life work runs, as this running code carries it. */
const SHIPPED_HERE = SHIPPED as Record<string, Where[]>;

/** The dSYM store the phone builds keep (`apps/voice/scripts/dsyms.ts`). */
const DSYMS = join(APP_MACHINE_DIR, "voice", "dsyms");

/** The Life work the phone build `uuid` carries, as its build left it; none when Life can't name that build. */
export function phoneLifeWorkOf(uuid: string | null | undefined, dir = DSYMS) {
  const file = uuid && join(dir, uuid.toUpperCase(), "build.json");
  if (!(file && existsSync(file))) {
    return [];
  }
  const build = JSON.parse(readFileSync(file, "utf8")) as {
    lifeWork?: string[];
  };
  return build.lifeWork ?? [];
}

/** Whether work `id` runs everywhere it changed: in this code (`shipped`), and on the phone (`phone`) when it changed there. */
export const isLifeWorkLiveOf = (
  id: string,
  phone: readonly string[],
  shipped: Record<string, Where[]> = SHIPPED_HERE
) => {
  const where = shipped[id];
  return (
    where !== undefined &&
    where.length > 0 &&
    (!where.includes("phone") || phone.includes(id))
  );
};

/**
 * `follow_life_work`: his yes to be told when Life work `id` (as `hand_life_work` returned it) is live, kept under his
 * ask's entry `entry` with `what` (Life's one line naming the work). Refused for work never handed on or not confirmed;
 * a repeat is the first.
 */
export function followLifeWork(
  { db }: Desk,
  id: string,
  what: string,
  entry: number
) {
  const handed = db
    .query<{ error: string | null; key: string }, []>(
      "select key, error from life_work_handoff"
    )
    .all()
    .find((h) => lifeWorkIdOf(h.key) === id);
  if (!handed || handed.error) {
    throw new Error(
      `Not done: ${id} is no Life work handed on: use the id hand_life_work returned.`
    );
  }
  db.run(
    "insert into life_work_follow (id, what, entry, asked_at) values (?, ?, ?, ?) on conflict (id) do nothing",
    [id, what, entry, clock().toISOString()]
  );
  return { following: id };
}

/**
 * From the tick: each followed piece of Life work now live is told once, an entry under his yes and its push (the
 * entry and its `told_at` in one write; the push after, never retried: the entry stays). Only while Life work is on.
 */
export async function tellLiveLifeWork(
  desk: Desk,
  readPhone = readPhoneLifeWork,
  shipped = SHIPPED_HERE,
  work = readLifeWork()
) {
  const { db } = desk;
  if (!work) {
    return;
  }
  const waiting = db
    .query<{ entry: number; id: string; what: string }, []>(
      "select id, what, entry from life_work_follow where told_at is null"
    )
    .all()
    .filter((f) => shipped[f.id]);
  if (waiting.length === 0) {
    return;
  }
  const phone = waiting.some((f) => shipped[f.id]?.includes("phone"))
    ? await readPhone()
    : [];
  for (const f of waiting.filter((w) =>
    isLifeWorkLiveOf(w.id, phone, shipped)
  )) {
    // biome-ignore lint/performance/noAwaitInLoops: one at a time, each its own write
    const checked = await checkedTextOf(db, `Live now: ${f.what}`);
    const told = db.transaction(() => {
      const written = followEntry(db, f.entry, checked);
      db.run("update life_work_follow set told_at = ? where id = ?", [
        clock().toISOString(),
        f.id,
      ]);
      return written;
    })();
    log("desk.life_work", { id: f.id, what: told ? "told" : "entry_gone" });
    if (told) {
      await notifyPhone({
        kind: "thread.answered",
        pushId: pushIdOf(`thread:${told}`),
      });
    }
  }
}

/** The Life work the phone runs now; none when the voice server can't say which build. */
async function readPhoneLifeWork() {
  try {
    const beat = (await readVoiceServerStatus()).phoneHeartbeat;
    return phoneLifeWorkOf(beat?.build?.executableUUID);
  } catch (e) {
    log("desk.life_work", { ...errorOf(e), ok: false });
    return [];
  }
}
