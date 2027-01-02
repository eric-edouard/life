import { join } from "node:path";

import type { z } from "zod";

import { filesIn } from "../../core/files";
import { readAppended, rowsOf } from "../../core/jsonl";

/** Each key's last item in `list`: how every ledger's "latest line wins" is read. */
export const latestBy = <T>(list: T[], key: (x: T) => string) =>
  new Map(list.map((x) => [key(x), x]));

/** Every `.jsonl` file of a folder, by name, from the one named `from` on. */
export const readFolder = async <T>(
  dir: string,
  schema: z.ZodType<T>,
  from = ""
) =>
  (await filesIn(dir))
    .filter((n) => n >= from)
    .flatMap((n) => rowsOf(join(dir, n), schema));

/** An append-only file read incrementally as a list (`readAppended`): callers never mutate the rows. */
export const readAppendedList = <T>(path: string, schema: z.ZodType<T>) =>
  readAppended<T, T[]>(
    path,
    schema,
    () => [],
    (all, row) => {
      all.push(row);
    }
  );

/** An append-only file read incrementally as latest-line-wins by `keyOf`: callers never mutate the map. */
export const readAppendedLatest = <T>(
  path: string,
  schema: z.ZodType<T>,
  keyOf: (row: T) => string
) =>
  readAppended<T, Map<string, T>>(
    path,
    schema,
    () => new Map(),
    (all, row) => {
      all.set(keyOf(row), row);
    }
  );
