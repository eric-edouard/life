import type { MatterNow, RawRef } from "../../records/matter-event";
import { mailIdOfMessage } from "../../sources/mail-lookup";
import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { isDerivedRefOf, parseRef } from "../refs";
import {
  appendMatterEvent,
  isClosingMatter,
  isOpenMatter,
} from "./matter-events";
import { MATTER_INDEX, readOpenMattersIndexed } from "./matter-index";
import { isActionable, type MatterStepNow } from "./matter-steps";
import type { MatterView } from "./matters";

// The book closes a matter once its every step ended (`matterPhaseOf`: a ticked to-do item, a retired observation, a
// `step_ended`). Their writers end the log's steps the same minute (`endStepsOnRecords`), but the log's close is decided
// here alone, from the book (case matter-log-closes-when-steps-retire): the book holds the waits the log's carried steps
// lack (`matterNowOfLegacy`), and the endings no writer reports (a fact read again away, an agent's report, a link).

/** The raw record proving step `s`'s ending: its to-do item, the line its replacing fact was read from, its own line. */
function proofRefOf(
  s: MatterStepNow,
  unitOf: (observation: string) => string | undefined
) {
  const e = s.ending;
  if (!e || e.by === "todo_item") {
    return s.ref;
  }
  const replacedBy = e.by === "record" ? e.replacedBy : undefined;
  return (replacedBy && unitOf(replacedBy)) ?? unitOf(s.ref) ?? s.ref;
}

const indexFor = (file: string, indexFile?: string) =>
  indexFile ?? (file === MATTER_LOG ? MATTER_INDEX : `${file}.sqlite`);

/**
 * Appends to the matter log (`file`) the end of each open matter whose every to-do, promise, wait and to-do item has
 * ended in `book`: `closed` by code (`dropped` when every ending was a Drop) when each ended on a record, else
 * `closing` (a link alone is no proof: his word closes it). Each cites the raw records its endings rest on, so the
 * log's own fold (the raising line, his reopen) decides; one it refuses stays open. Idempotent: a closing or closed
 * matter is left alone. The ids written.
 */
export function closeRetiredMatters(
  book: readonly MatterView[],
  records: { observations: readonly { id: string; unit?: string }[] },
  opts: { at: string; d?: Deletions; file?: string; indexFile?: string }
) {
  const { file = MATTER_LOG } = opts;
  const d = opts.d ?? deletionsNow();
  const isOpenInLog = new Set(
    readOpenMattersIndexed(d, file, indexFor(file, opts.indexFile))
      .filter(isOpenMatter)
      .map((m) => m.id)
  );
  const units = new Map(records.observations.map((o) => [o.id, o.unit]));
  const unitOf = (id: string) => units.get(id);
  const written: string[] = [];
  for (const v of book) {
    const ended = v.steps.filter((s) => isActionable(s.kind) && s.ending);
    if (v.open || ended.length === 0 || !isOpenInLog.has(v.id)) {
      continue;
    }
    const byRef = new Map<string, RawRef>();
    for (const s of ended.toSorted(
      (a, b) =>
        Date.parse(a.ending?.at ?? a.at) - Date.parse(b.ending?.at ?? b.at)
    )) {
      const ref = proofRefOf(s, unitOf);
      if (!isDerivedRefOf(ref)) {
        byRef.delete(ref);
        byRef.set(ref, { at: s.ending?.at ?? s.at, ref });
      }
    }
    // The newest six: a close after his reopen needs a record newer than it, by the record's own instant.
    const refs = [...byRef.values()].slice(-6);
    if (refs.length === 0) {
      continue;
    }
    const isLinkOnly = ended.some((s) => s.ending?.by === "link");
    const isDropped = ended.every(
      (s) => s.ending && "dropped" in s.ending && s.ending.dropped
    );
    const r = appendMatterEvent(
      isLinkOnly
        ? { at: opts.at, by: "code", kind: "closing", matterId: v.id, refs }
        : {
            at: opts.at,
            by: "code",
            ending: isDropped ? "dropped" : "done",
            kind: "closed",
            matterId: v.id,
            refs,
          },
      { d, file }
    );
    if ("isWritten" in r) {
      written.push(v.id);
    }
  }
  return written;
}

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
    ? mailIdOfMessage(r.source, r.message)
    : undefined;
}

/**
 * Appends to the matter log the close of each open matter (`matters`, the index's) whose every raw record is a mail
 * Mail now keeps in junk or trash (`readSkipped`, case junked-mail-closes-matter): Mail's move is the reader's verdict
 * that it was spam, so code drops it, `why` junked. The log's fold decides after his reopen, as for every writer.
 * The ids written.
 */
export function closeJunkedMatters(
  matters: readonly MatterNow[],
  readSkipped: (mailIds: string[]) => ReadonlySet<string>,
  opts: { at: string; d?: Deletions; file?: string }
) {
  const resting = matters
    .filter((m) => isOpenMatter(m) || isClosingMatter(m))
    .map((m) => ({ m, refs: rawRefsOf(m) }))
    .filter(
      ({ refs }) => refs.length > 0 && refs.every((r) => mailIdOfRef(r.ref))
    );
  const ids = resting.flatMap(({ refs }) =>
    refs.map((r) => mailIdOfRef(r.ref) ?? "")
  );
  if (ids.length === 0) {
    return [];
  }
  const skipped = readSkipped([...new Set(ids)]);
  const written: string[] = [];
  for (const { m, refs } of resting) {
    if (!refs.every((r) => skipped.has(mailIdOfRef(r.ref) ?? ""))) {
      continue;
    }
    const result = appendMatterEvent(
      {
        at: opts.at,
        by: "code",
        ending: "dropped",
        kind: "closed",
        matterId: m.id,
        refs: refs.slice(-6),
        why: "junked",
      },
      { d: opts.d, file: opts.file }
    );
    if ("isWritten" in result) {
      written.push(m.id);
    }
  }
  return written;
}
