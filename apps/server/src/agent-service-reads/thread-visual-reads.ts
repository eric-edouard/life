import type { Database } from "bun:sqlite";

import { deletionsNow } from "../memory/corrections/corrections";
import type { VisualBody } from "../wire/answer-blocks";
import { blockSplitter, parseBlock, visualOf } from "../wire/answer-blocks";
import { hasTable } from "./agent-service-shape";

// Extraction and read-only lookup of closed `life:visual` blocks embedded in completed thread entry answers.

/** Extracts valid, closed `life:visual` blocks in zero-based order from a completed answer text. */
export function extractThreadVisuals(answer: string): VisualBody[] {
  const visuals: VisualBody[] = [];
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      if (isOpen || f.kind !== "visual") {
        return;
      }
      const parsed = parseBlock(f);
      if ("error" in parsed) {
        return;
      }
      const visual = visualOf(parsed);
      if (visual) {
        visuals.push(visual);
      }
    },
    words: () => undefined,
  });
  splitter.push(answer);
  splitter.end();
  return visuals;
}

/** Looks up the zero-based `index`-th closed `life:visual` block from an undeleted, completed thread entry. */
export function readThreadVisual(
  db: Database,
  entryId: number,
  index = 0,
  gone: ReadonlySet<string> = deletionsNow().refs
): VisualBody | undefined {
  if (
    !Number.isInteger(entryId) ||
    entryId < 1 ||
    !Number.isInteger(index) ||
    index < 0
  ) {
    return undefined;
  }
  if (!hasTable(db, "thread_entry")) {
    return undefined;
  }
  if (gone.has(`thread:${entryId}`)) {
    return undefined;
  }
  const row = db
    .query<{ answer: string | null; refs: string | null }, [number]>(
      "select answer, refs from thread_entry where id = ? and deleted_at is null and answered_at is not null"
    )
    .get(entryId);
  if (row === null || row.answer === null || row.answer === "") {
    return undefined;
  }
  if (row.refs !== null && row.refs !== "") {
    try {
      const cited = JSON.parse(row.refs) as unknown;
      if (
        Array.isArray(cited) &&
        cited.some((r) => typeof r === "string" && gone.has(r))
      ) {
        return undefined;
      }
    } catch {
      return undefined;
    }
  }
  return extractThreadVisuals(row.answer)[index];
}
