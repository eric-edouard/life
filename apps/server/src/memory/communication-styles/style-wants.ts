import { join } from "node:path";
import { z } from "zod";
import { DAY } from "../../core/clock";
import { linesOf, writeWhole } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isoDateTime } from "../../records/fields";

/** The style wants: one line per read that found writing and no style, drained by `host/watcher/style-refresh.ts`. State, not memory. */
export const STYLE_WANTS = join(LIFE_STATE_DIR, "style-wants.jsonl");

/** One want: the style's ref, when, and the chat or address whose writing gates it (a person's: the chat that wanted it). */
export const StyleWant = z
  .object({
    at: isoDateTime,
    ref: z.string().min(1),
    sample: z.string().min(1),
  })
  .strict();

export type StyleWant = z.infer<typeof StyleWant>;

/** The wants file's one turn, across processes: every append and the maker's rewrite take it, so no append is lost. */
export const inWantsTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "style-wants.lock")
);

/** The wants as written, a torn line skipped. */
export const readStyleWants = (path = STYLE_WANTS) =>
  linesOf(path).flatMap((l) => {
    try {
      const w = StyleWant.safeParse(JSON.parse(l));
      return w.success ? [w.data] : [];
    } catch {
      return [];
    }
  });

/** The wants file without `made` (refs the maker settled), under the appenders' turn. */
export const dropStyleWants = (made: ReadonlySet<string>, path = STYLE_WANTS) =>
  inWantsTurn(() => {
    const kept = readStyleWants(path).filter((w) => !made.has(w.ref));
    writeWhole(path, kept.map((w) => `${JSON.stringify(w)}\n`).join(""));
    return Promise.resolve();
  });

/** How long a want stays in the wants file at most, made or not. */
export const WANT_KEPT = DAY;
