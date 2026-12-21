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
 * The fact an agent is told while he hides a source (`read_settings`, the agent packet): which, and that memory leaves
 * them out though the archive still holds them. Undefined while nothing is hidden.
 */
export const hiddenSourcesLineOf = (
  hidden: readonly string[] = hiddenSourcesNow()
) =>
  hidden.length === 0
    ? undefined
    : `Hidden from memory by the owner: ${hidden.join(", ")}. Life still reads and archives ${hidden.length === 1 ? "it" : "them"} (chat and mail reads reach the archive), but memory leaves ${hidden.length === 1 ? "it" : "them"} out; don't carry ${hidden.length === 1 ? "it" : "them"} into memory.`;
