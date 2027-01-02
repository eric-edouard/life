import type { z } from "zod";

// A paged read's cursor: an opaque base64url of its position, and the page sizes. The change feed, the runs' log, the
// chat feeds and the channel events all page through it.

export const PAGE = 50;
export const MAX_PAGE = 500;

export const encode = (c: unknown) =>
  Buffer.from(JSON.stringify(c)).toString("base64url");
/** An `encode`d cursor read back through `shape`; none is `empty` (refused when no `empty` is given). */
export function decode<T>(
  s: string | undefined,
  shape: z.ZodType<T>,
  empty?: T
): T {
  if ((typeof s !== "string" || s === "") && empty !== undefined) {
    return empty;
  }
  try {
    return shape.parse(
      JSON.parse(Buffer.from(s ?? "", "base64url").toString())
    );
  } catch (e) {
    throw new Error("bad cursor: start again without one", { cause: e });
  }
}
