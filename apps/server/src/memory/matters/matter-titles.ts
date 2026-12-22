import { deletionsNow } from "../corrections/corrections";
import type { People } from "../people/read-people";
import { dayNow } from "../time/zone-store";
import { visibleMatterBookOf } from "./matter-hidden-sources";
import {
  readLatestChangedMatters,
  readMattersByIds,
  readMergedInto,
} from "./matter-index-reads";
import { readMatterViews } from "./matters";

// A matter's name by its id, for the app on this computer: only through the book as he sees it now, so one he deleted
// or that rests on a hidden source has no name here. Only the asked matters are read, never the whole book.

/** The names of `ids` as shown today: a merged one under the matter it went into; one not shown has no entry. */
export async function readMatterTitles(
  ids: readonly string[],
  people: People
): Promise<Map<string, string>> {
  const deletions = deletionsNow();
  const intoOf = readMergedInto(deletions);
  const now = new Map(ids.map((id) => [id, intoOf(id)]));
  const stored = readMattersByIds([...new Set(now.values())], deletions) ?? [];
  const names = new Map(
    visibleMatterBookOf(await readMatterViews(stored, people, dayNow())).map(
      (m) => [m.id, m.name]
    )
  );
  return new Map(
    [...now].flatMap(([id, at]): [string, string][] => {
      const name = names.get(at);
      return name === undefined ? [] : [[id, name]];
    })
  );
}

/** The `limit` matters that changed last and may be named, newest first; none when the matter log can't be read or holds none. */
export async function readLatestMatterChanges(limit: number, people: People) {
  // Some of the newest may be hidden: read past them, once.
  const latest = readLatestChangedMatters(limit * 4);
  if (latest === null) {
    return undefined;
  }
  const titles = await readMatterTitles(
    latest.map((m) => m.id),
    people
  );
  return latest
    .flatMap(({ changedAt, id }) => {
      const title = titles.get(id);
      return title === undefined ? [] : [{ changedAt, id, title }];
    })
    .slice(0, limit);
}
