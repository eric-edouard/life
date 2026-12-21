import { settings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";

// The sources he hid from memory (`memory.hiddenSources`, his "hide it from memory everywhere, keep the raw archive,
// reversible", 21 Dec 2026): memory's read doors leave them out, nothing else does. Never part of `Deletions`: capture,
// the archive, writers and builders' own reads stay raw, so showing a source again is instant and exact. Its doors are
// listed in `scripts/gates/hidden-sources.test.ts`.

/** The sources hidden from memory now, as stored (cached per process, read again when settings.json changes). */
export const hiddenSourcesNow = (): readonly SourceName[] =>
  settings().memory?.hiddenSources ?? [];

/** Whether `source` is hidden from memory now; a missing source never is. */
export const isSourceHidden = (
  source: string | undefined,
  hidden: readonly string[] = hiddenSourcesNow()
): boolean => source !== undefined && hidden.includes(source);

/**
 * The SQL term leaving hidden sources out, on `column` (a `units`, `unit_lines` or `passages` source): with its one
 * parameter, the hidden list as JSON. Always the same shape, so a prepared statement holds either way.
 */
export const visibleSourceSqlOf = (column: string) => ({
  args: [JSON.stringify(hiddenSourcesNow())] as const,
  sql: `${column} not in (select value from json_each(?))`,
});

/** `items` without those read from a hidden source, `sourceOf` naming each one's (a unit's `source`, an observation's `source.channel`). */
export const withoutHiddenSources = <T>(
  items: readonly T[],
  sourceOf: (item: T) => string | undefined,
  hidden: readonly string[] = hiddenSourcesNow()
): T[] =>
  hidden.length === 0
    ? [...items]
    : items.filter((item) => !isSourceHidden(sourceOf(item), hidden));

/** An observation's source, for `withoutHiddenSources`. */
export const observationSourceOf = (o: { source: { channel: string } }) =>
  o.source.channel;

/**
 * The fact an agent is told while he hides a source (`read_settings`, the agent packet): his intent, which sources, and
 * where they still are. Undefined while nothing is hidden.
 */
export const hiddenSourcesLineOf = (
  hidden: readonly string[] = hiddenSourcesNow()
) =>
  hidden.length === 0
    ? undefined
    : `The owner asked that these sources stay out of memory: ${hidden.join(", ")}. Memory's reads leave them out; Life still reads and archives them, and chat and mail reads still reach the archive.`;

/** What a memory read answers for a record of a hidden source, the same for every kind (`fetch`, `read_observation`). */
export const hiddenRecordWordsOf = (id: string) =>
  `${id} is hidden: the owner hid its source from memory`;
