import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { LIFE_STATE_DIR } from "../core/paths";
import { POLICY_LOOKBACK_DAYS } from "./attention-filter";
import { attentionRulesNow } from "./instructions";

// The seen map (`watch/attention-seen.json`): what the arrival reader screened, when and under which rules print, for
// 14 days, and each `catch` rule whose 14-day re-check is done. Its one reader and writers.

/** How long a seen ref is kept: the reach of a new `catch` rule's re-check (`POLICY_LOOKBACK_DAYS`). */
const SEEN_RETENTION_MS = POLICY_LOOKBACK_DAYS * DAY;
/** A `catch` rule whose re-check of the last 14 days is done: its key in the seen map, kept whatever the rules. */
const CATCH_DONE = "catch:";
export const SEEN_PATH = join(LIFE_STATE_DIR, "watch", "attention-seen.json");

/** Seen source refs: `<when seen> <rules print>` (an entry from before 3 Dec 2026 holds the time alone). */
export type SeenMap = Record<string, string>;

/** A print of his attention rules in force: an item seen under other rules is screened again (Nod's `screen_policy`). */
export const rulesPrintOf = (rules: ReturnType<typeof attentionRulesNow>) =>
  digest(
    "sha256",
    JSON.stringify(rules.map((r) => [r.id, r.until ?? null])),
    16
  );

/** The seen map at `path`: entries of the last 14 days seen under `print` (or before prints), and every re-check done. */
export function readSeen(path: string, now: Date, print: string): SeenMap {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return {};
    }
    const cutoff = now.getTime() - SEEN_RETENTION_MS;
    const kept: SeenMap = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== "string") {
        continue;
      }
      const [stamp = "", seenUnder] = v.split(" ");
      if (
        k.startsWith(CATCH_DONE) ||
        (Date.parse(stamp) >= cutoff &&
          (seenUnder === undefined || seenUnder === print))
      ) {
        kept[k] = v;
      }
    }
    return kept;
  } catch {
    return {};
  }
}

/** His `catch` rules in force whose 14-day re-check is not done yet (`CATCH_DONE` in the seen map at `seenPath`). */
export function catchRulesUncheckedOf(
  now = clock(),
  seenPath = SEEN_PATH
): string[] {
  const seen = readSeen(seenPath, now, "");
  return attentionRulesNow(now)
    .filter((r) => r.effect === "catch" && !(`${CATCH_DONE}${r.id}` in seen))
    .map((r) => r.id);
}

/** The seen entries marking the re-checks of `rules` done at `stamp`. */
export const checkedOf = (rules: readonly string[], stamp: string) =>
  Object.fromEntries(rules.map((id) => [`${CATCH_DONE}${id}`, stamp]));

/** Writes the seen map with the re-checks `checked` done, when any. */
export function writeSeenIfChecked(
  path: string,
  seen: SeenMap,
  checked: Record<string, string>
) {
  if (Object.keys(checked).length > 0) {
    writeWhole(path, `${JSON.stringify({ ...seen, ...checked }, null, 2)}\n`);
  }
}
