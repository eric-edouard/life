import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import type {
  IndexedScreenRow,
  ScreenIndexSearchOptions,
} from "./screen-words-store";
import {
  CJK_OR_THAI,
  CJK_OR_THAI_RUNS,
  openIndex,
  rangeClauseOf,
  SCREEN_WORDS_SEARCH,
  syncIndex,
} from "./screen-words-store";

const ftsQuote = (term: string) => `"${term.replaceAll('"', '""')}"`;

interface ParsedQueryTerms {
  latinTerms: string[];
  shortGrams: string[];
  trigramTerms: string[];
}

function parseQueryTerms(trimmed: string): ParsedQueryTerms {
  const latinTerms: string[] = [];
  const shortGrams: string[] = [];
  const trigramTerms: string[] = [];
  for (const part of trimmed.split(/\s+/).filter(Boolean)) {
    if (!CJK_OR_THAI.test(part)) {
      const tokens =
        part
          .normalize("NFKD")
          .replaceAll(/\p{M}+/gu, "")
          .match(/[\p{L}\p{N}]+/gu) ?? [];
      latinTerms.push(...tokens);
      continue;
    }
    const lower = part.toLowerCase();
    // Route any >=3-char token containing CJK/Thai whole to trigram FTS5 so mixed tokens like "東京駅Beta" or "ไทย2026" match.
    if (Array.from(lower).length >= 3) {
      trigramTerms.push(lower);
      continue;
    }
    for (const run of lower.matchAll(CJK_OR_THAI_RUNS)) {
      shortGrams.push(run[0]);
    }
  }
  return {
    latinTerms: [...new Set(latinTerms)],
    shortGrams: [...new Set(shortGrams)],
    trigramTerms: [...new Set(trigramTerms)],
  };
}

function runIndexedQuery(
  db: Database,
  parsed: ParsedQueryTerms,
  ranges: readonly { from: string; to: string }[],
  limit: number
): number[] {
  const { latinTerms, shortGrams, trigramTerms } = parsed;
  if (
    shortGrams.length === 0 &&
    trigramTerms.length === 0 &&
    latinTerms.length > 0
  ) {
    const matchExpr = latinTerms.map((t) => `${ftsQuote(t)}*`).join(" ");
    const { clause, params } = rangeClauseOf("d.at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from hits f join docs d on d.id = f.rowid where hits match ? and ${clause} order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, ...params, limit)
      .map((r) => r.id);
  }

  if (
    shortGrams.length === 0 &&
    latinTerms.length === 0 &&
    trigramTerms.length > 0
  ) {
    const matchExpr = trigramTerms.map(ftsQuote).join(" ");
    const { clause, params } = rangeClauseOf("d.at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from hits_cjk f join docs d on d.id = f.rowid where hits_cjk match ? and ${clause} order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, ...params, limit)
      .map((r) => r.id);
  }

  if (
    shortGrams.length === 1 &&
    trigramTerms.length === 0 &&
    latinTerms.length === 0
  ) {
    const gram = shortGrams[0] ?? "";
    const { clause, params } = rangeClauseOf("at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select id from cjk_grams where gram = ? and ${clause} order by at desc, id desc limit ?`
      )
      .all(gram, ...params, limit)
      .map((r) => r.id);
  }

  const { clause: gramClause, params: gramParams } = rangeClauseOf(
    "g.at",
    ranges
  );
  const predicates: string[] = [];
  const params: (number | string)[] = [];

  // Drive from `cjk_grams` when any short gram is present so multi-gram queries never scan `docs_by_at`.
  let fromClause = "from docs d";
  if (shortGrams.length > 0) {
    const firstGram = shortGrams[0] ?? "";
    const { clause: g0Clause, params: g0Params } = rangeClauseOf(
      "g0.at",
      ranges
    );
    fromClause = "from cjk_grams g0 join docs d on d.id = g0.id";
    predicates.push(`g0.gram = ? and ${g0Clause}`);
    params.push(firstGram, ...g0Params);
    for (const gram of shortGrams.slice(1)) {
      predicates.push(
        `exists (select 1 from cjk_grams g where g.gram = ? and g.id = d.id and ${gramClause})`
      );
      params.push(gram, ...gramParams);
    }
  } else {
    const { clause: docsClause, params: docsParams } = rangeClauseOf(
      "d.at",
      ranges
    );
    predicates.push(docsClause);
    params.push(...docsParams);
  }
  if (trigramTerms.length > 0) {
    predicates.push(
      "d.id in (select rowid from hits_cjk where hits_cjk match ?)"
    );
    params.push(trigramTerms.map(ftsQuote).join(" "));
  }
  if (latinTerms.length > 0) {
    predicates.push("d.id in (select rowid from hits where hits match ?)");
    params.push(latinTerms.map((t) => `${ftsQuote(t)}*`).join(" "));
  }

  return db
    .query<{ id: number }, (number | string)[]>(
      `select d.id ${fromClause} where ${predicates.join(" and ")} order by d.at desc, d.id desc limit ?`
    )
    .all(...params, limit)
    .map((r) => r.id);
}

/**
 * Queries the derived FTS5 + CJK/Thai gram index for matching screen-word row IDs (newest first), syncing
 * incrementally first. Every query class (including 1–2 char CJK/Thai and mixed terms) uses an index.
 */
export function searchScreenWordsIndex(
  query: string,
  options: ScreenIndexSearchOptions
): number[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const parsed = parseQueryTerms(trimmed);
  if (
    parsed.latinTerms.length === 0 &&
    parsed.shortGrams.length === 0 &&
    parsed.trigramTerms.length === 0
  ) {
    return [];
  }

  const ranges = (
    options.ranges ?? [{ from: options.from, to: options.to }]
  ).map((r) => ({ from: r.from ?? "", to: r.to ?? "9999" }));
  if (ranges.length === 0) {
    return [];
  }

  const indexPath = options.path ?? SCREEN_WORDS_SEARCH;
  let first: IndexedScreenRow | undefined;
  options.readRows({ afterId: 0 }, (row) => {
    first = row;
    return "stop";
  });
  if (!first && !existsSync(indexPath)) {
    return [];
  }

  const db = openIndex(indexPath);
  try {
    const hasRows = syncIndex(db, options);
    if (!hasRows) {
      return [];
    }
    return runIndexedQuery(db, parsed, ranges, options.limit);
  } finally {
    db.close();
  }
}
