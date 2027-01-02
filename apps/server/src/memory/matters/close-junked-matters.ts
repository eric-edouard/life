import type { MatterNow, RawRef } from "../../records/matter-event";
import type { Deletions } from "../corrections/deletions";
import { isDerivedRefOf, parseRef } from "../refs/refs";
import { sourceOf } from "../units/sources";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import { appendMatterEvents } from "./matter-writer";

// Closes open/closing matters whose every raw record is a mail since moved to junk or trash.

/** The raw records `m` rests on: its primary, its sources and its steps' refs, newest last, one per ref. */
function rawRefsOf(m: MatterNow) {
  const byRef = new Map<string, RawRef>();
  for (const r of [
    m.primary,
    ...(m.sources ?? []),
    ...m.steps.flatMap((s) => s.refs),
  ]) {
    if (!isDerivedRefOf(r.ref)) {
      byRef.set(r.ref, r);
    }
  }
  return [...byRef.values()].toSorted(
    (a, b) => Date.parse(a.at) - Date.parse(b.at)
  );
}

/** Mail's own id of a raw ref when it is a mail Mail.app read (`msg:mail|mail:<Message-ID>`), else none. */
function mailIdOfRef(ref: string) {
  const r = parseRef(ref);
  return "kind" in r && r.kind === "message"
    ? sourceOf(r.source).junkMail?.idOfMessage(r.message)
    : undefined;
}

/**
 * Appends to the matter log the close of each open matter (`matters`, the index's) whose every raw record is a mail
 * Mail now keeps in junk or trash (`readSkipped`, case junked-mail-closes-matter): Mail's move is the reader's verdict
 * that it was spam, so code drops it, `why` junked. The log's fold decides after his reopen, as for every writer.
 * The ids written.
 */
export async function closeJunkedMatters(
  matters: readonly MatterNow[],
  readSkipped: (
    mailIds: string[]
  ) => ReadonlySet<string> | Promise<ReadonlySet<string>>,
  opts: { at: string; d?: Deletions; file?: string }
) {
  const resting = matters
    .filter((m) => isOpenMatter(m) || isClosingMatter(m))
    .map((m) => ({ m, refs: rawRefsOf(m) }))
    .filter(
      ({ refs }) =>
        refs.length > 0 && refs.every((r) => (mailIdOfRef(r.ref) ?? "") !== "")
    );
  const ids = resting.flatMap(({ refs }) =>
    refs.map((r) => mailIdOfRef(r.ref) ?? "")
  );
  if (ids.length === 0) {
    return [];
  }
  const skipped = await readSkipped([...new Set(ids)]);
  const closing = resting.filter(({ refs }) =>
    refs.every((r) => skipped.has(mailIdOfRef(r.ref) ?? ""))
  );
  const { events } = appendMatterEvents(
    closing.map(({ m, refs }) => ({
      at: opts.at,
      by: "code" as const,
      ending: "dropped" as const,
      kind: "closed" as const,
      matterId: m.id,
      refs: refs.slice(-6),
      why: "junked",
    })),
    {
      d: opts.d,
      expectedRevisions: new Map(closing.map(({ m }) => [m.id, m.revision])),
      file: opts.file,
    }
  );
  return events.map((e) => e.matterId);
}
