import { z } from "zod";

import { Correction } from "../../records/correction";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { INFERRED_USE_AT, InferredPerson } from "../../records/inferred-person";
import {
  isBookkeeping,
  isComplaint,
  isTaskLine,
  LedgerEntry,
  withoutHandedContext,
} from "../../records/ledger-entry";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { whyNow } from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import {
  hides,
  isCitedOnlyByFrozen,
  observationStatusOf,
} from "../corrections/status-folds";
import type { Key } from "../pages/page-format";
import type { readReaderStatusInputs } from "../pages/status-inputs";
import { runAt } from "../runs/run-ids";
import { withoutLinesCiting } from "../search/index-rows";
import { quoteKeyOf } from "../units/unit-lines";

// Change-feed item decoding, filter matching, correction-reflection checks, and deletion redaction for `changes.ts`.

const PEOPLE_PATH = /^memory\/pages\/people\//;
const AREAS_PATH = /^memory\/pages\/areas\//;
const MD = /\.md$/;

/** memory/pages/people/x.md -> person:x, memory/pages/areas/y.md -> area:y. */
export const pageRef = (path: string) =>
  path
    .replace(PEOPLE_PATH, "person:")
    .replace(AREAS_PATH, "area:")
    .replace(MD, "");

export type ChangeContext = Awaited<
  ReturnType<typeof readReaderStatusInputs>
> & {
  index: Map<string, string | null> | null;
  inferredLatest: Map<string, number>;
  pages: {
    cites: Map<string, { line: string; page: string }[]>;
    pages: Map<string, Record<Key, string[]>>;
  };
};

export interface ChangeItem {
  /** Refs the item is about: person:, area:, project:, task: (what `about` filters on). */
  about: string[];
  /** When it happened in his life (a line said, a request made); null when it is Life's own act. */
  happenedAt: string | null;
  /** Stable: the ledger and line (`corrections#24`), or the commit and file for a page. */
  id: string;
  /** The ledger record as written (a page change: its commit and path). */
  record: object;
  /** When Life recorded it; for an observation, the start of the run that wrote it. */
  recordedAt: string;
  run: string | null;
  type: string;
  [extra: string]: unknown;
}

export interface ChangeFilter {
  /** A ref the change is about: person:<id>, area:<id>, project:<id>, task:<id> (an ask and its lines). */
  about?: string;
  cursor?: string;
  limit?: number;
  /** A run id (`madeBy.run`). */
  run?: string;
  /** Recorded at or after this ISO instant. */
  since?: string;
  /** Types or type prefixes: observation, observation.superseded, correction, inferred_person, ledger, ledger.ask, ledger.update, ledger.nudge, ledger.steer, ledger.failed, fact_check_answer, page. */
  types?: string[];
}

export const PageCommitLine = z.object({
  at: z.string(),
  path: z.string(),
  sha: z.string(),
  subject: z.string().optional(),
});

export const PageCommitRef = z.object({
  path: z.string(),
  sha: z.string(),
});

const WhyRef = z.object({
  by: z.string().optional(),
  observation: z.string().optional(),
});

/**
 * Has a correction reached the index and the pages yet? Exact for hidden observations (still in the index, still cited
 * on a page) and for a kept line (on its page). null: does not apply, no index, or an identity correction (not tracked).
 */
function reflected(c: Correction, ctx: ChangeContext) {
  const h = hides(c);
  if (h) {
    const cited = (id: string) =>
      (ctx.pages.cites.get(id) ?? []).some(
        (p) => typeof h.page !== "string" || h.page === "" || p.page === h.page
      );
    return {
      index:
        (typeof h.page === "string" && h.page !== "") || !ctx.index
          ? null
          : !h.observations.some((id) => ctx.index?.has(id) === true),
      pages: !h.observations.some(cited),
    };
  }
  if (c.kind === "keep-mine") {
    // Any section: a line under one its page lacks shows in Now.
    const lines = Object.values(ctx.pages.pages.get(c.page) ?? {}).flat();
    return { index: null, pages: lines.some((l) => l.includes(c.text)) };
  }
  return { index: null, pages: null };
}

/** The task an action line is part of, as a ref: an ask's own id, a task line's target (a reply on no task has none). */
const taskRef = (a: LedgerEntry) => {
  if (a.kind === "ask") {
    return `task:${a.id}`;
  }
  return isTaskLine(a) && a.target !== "chat" ? `task:${a.target}` : null;
};

const refs = (list: unknown[]) =>
  list.filter((x): x is string => typeof x === "string" && x !== "");

function pageChangeItemOf(raw: unknown): ChangeItem {
  const { at, ...record } = PageCommitLine.parse(raw);
  return {
    about: [pageRef(record.path)],
    happenedAt: null,
    id: `page:${record.sha}:${record.path}`,
    record,
    recordedAt: new Date(at).toISOString(),
    run: null,
    type: "page.changed",
  };
}

function correctionItemOf(
  id: string,
  raw: unknown,
  ctx: ChangeContext
): ChangeItem {
  const c = Correction.parse(raw);
  const r = c as Record<string, unknown>;
  return {
    about: refs([r.page, r.person, r.from, r.to]),
    happenedAt: null,
    id,
    record: c,
    recordedAt: c.at,
    reflected: reflected(c, ctx),
    run: null,
    type: `correction.${c.kind}`,
  };
}

function inferredItemOf(
  id: string,
  raw: unknown,
  n: number,
  ctx: ChangeContext
): ChangeItem {
  const p = InferredPerson.parse(raw);
  return {
    about: refs([
      `person:${p.id}`,
      typeof p.area === "string" && p.area !== ""
        ? `area:${p.area}`
        : undefined,
    ]),
    // The latest record for a name as written wins: an older one no longer decides any name.
    current: p.namesAndHandles.some((s) => ctx.inferredLatest.get(s) === n),
    happenedAt: null,
    id,
    record: p,
    recordedAt: p.at,
    run: p.madeBy.run,
    type: "inferred_person",
    used: p.confidence >= INFERRED_USE_AT,
  };
}

function ledgerItemOf(id: string, raw: unknown): ChangeItem | null {
  const a = LedgerEntry.parse(raw);
  if (isBookkeeping(a) || isComplaint(a)) {
    return null;
  }
  return {
    about: refs([taskRef(a)]),
    happenedAt: a.instruction?.at ?? a.at,
    id,
    record: withoutHandedContext(a),
    recordedAt: a.at,
    run: typeof a.via === "string" ? null : a.via.run,
    // An ask is handed to the agent, not done by Life, and its task's lines are the agent's or Life's chasing: no outcome of their own.
    type:
      isTaskLine(a) || a.kind === "ask"
        ? `ledger.${a.kind}`
        : `ledger.${a.result}`,
  };
}

function observationItemOf(
  id: string,
  raw: unknown,
  ctx: ChangeContext
): ChangeItem | null {
  const o = Observation.parse(raw);
  if (isCitedOnlyByFrozen(o, ctx) || isSourceHidden(o.source.channel)) {
    return null;
  }
  const status = observationStatusOf(o, ctx);
  return {
    about: refs([
      ...o.subjects,
      o.speaker,
      typeof o.area === "string" && o.area !== ""
        ? `area:${o.area}`
        : undefined,
    ]),
    happenedAt: o.at,
    id,
    // He deleted its words: the item says so by its ids alone, never his words.
    record:
      status.state === "deleted"
        ? { id: o.id, madeBy: o.madeBy, unit: o.unit }
        : o,
    recordedAt: runAt(o.madeBy.run),
    run: o.madeBy.run,
    status,
    type: "observation.extracted",
  };
}

/** The item one source line is: its record, typed by its source, with when and what it is about. */
export function itemOf(
  source: string,
  line: string,
  n: number,
  ctx: ChangeContext
): ChangeItem | null {
  if (!line) {
    return null;
  }
  const id = `${source}#${n}`;
  const raw: unknown = JSON.parse(line);
  switch (source) {
    case "pages":
      return pageChangeItemOf(raw);
    case "corrections":
      return correctionItemOf(id, raw, ctx);
    case "supersessions": {
      const s = Supersession.parse(raw);
      return {
        about: refs([s.page]),
        happenedAt: null,
        id,
        record: s,
        recordedAt: s.at,
        run: s.madeBy.run,
        type: "observation.superseded",
      };
    }
    case "inferred":
      return inferredItemOf(id, raw, n, ctx);
    case "ledger":
      return ledgerItemOf(id, raw);
    case "fact-check-answers": {
      const r = FactCheckAnswer.parse(raw);
      return {
        about: [],
        happenedAt: null,
        id,
        record: r,
        recordedAt: r.at,
        run: null,
        type: `fact_check_answer.${r.answer ?? "undone"}`,
      };
    }
    default:
      return observationItemOf(id, raw, ctx);
  }
}

/** The observation ids an item's why rests on. */
export const whyIdsOf = (it: ChangeItem) => {
  const parsed = WhyRef.safeParse(
    it.type === "observation.superseded" ? it.record : it.status
  );
  if (!parsed.success) {
    return [];
  }
  return [parsed.data.by, parsed.data.observation].filter((x): x is string =>
    Boolean(x)
  );
};

export const matchesFilter = (
  it: Pick<ChangeItem, "about" | "recordedAt" | "run" | "type">,
  f: ChangeFilter
) =>
  ((f.types?.length ?? 0) === 0 ||
    f.types?.some((t) => it.type === t || it.type.startsWith(`${t}.`)) ===
      true) &&
  // A run id as `read_processing_runs` gives it (`memory.extract/<run>`) or bare.
  (typeof f.run !== "string" ||
    f.run === "" ||
    it.run === f.run.slice(f.run.lastIndexOf("/") + 1)) &&
  (typeof f.since !== "string" ||
    f.since === "" ||
    it.recordedAt >= new Date(f.since).toISOString()) &&
  (typeof f.about !== "string" || f.about === "" || it.about.includes(f.about));

const redactedRecordOf = (
  it: ChangeItem,
  gone: ReadonlySet<string>,
  deletedEvidence: ReadonlySet<string>
) => {
  if (it.type === "observation.superseded") {
    const parsed = Supersession.safeParse(it.record);
    return parsed.success ? whyNow(parsed.data, gone) : it.record;
  }
  if (it.type === "inferred_person") {
    const parsed = InferredPerson.safeParse(it.record);
    if (!parsed.success) {
      return it.record;
    }
    const p = parsed.data;
    const evidence = p.evidence.map((e) =>
      deletedEvidence.has(quoteKeyOf(e.unit, e.quote))
        ? { deleted: true as const, unit: e.unit }
        : e
    );
    const allGone =
      evidence.length > 0 && evidence.every((e) => "deleted" in e);
    return allGone
      ? { ...p, evidence, name: null, relation: null }
      : { ...p, evidence };
  }
  return it.record;
};

/** Applies deletion redaction and page diffs to a page of feed items. */
export function redactFeedItems(
  items: readonly ChangeItem[],
  diffs: ReadonlyMap<string, { added: string[]; removed: string[] }>,
  gone: ReadonlySet<string>,
  deletedEvidence: ReadonlySet<string>
): ChangeItem[] {
  return items.map((it): ChangeItem => {
    if (it.type === "page.changed") {
      const parsed = PageCommitRef.safeParse(it.record);
      const diff = parsed.success
        ? diffs.get(`${parsed.data.sha}:${parsed.data.path}`)
        : undefined;
      return {
        ...it,
        ...(diff && {
          added: withoutLinesCiting(diff.added, gone),
          removed: withoutLinesCiting(diff.removed, gone),
        }),
      };
    }
    return {
      ...it,
      record: redactedRecordOf(it, gone, deletedEvidence),
      ...(it.status !== undefined && it.status !== null
        ? { status: whyNow(it.status, gone) }
        : {}),
    };
  });
}
