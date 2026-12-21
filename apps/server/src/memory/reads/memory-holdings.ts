import type { Holding } from "../../sources/shared/contract";
import { readIndex } from "../store/read-index";

/**
 * What memory holds from each source: its units' items (messages, turns, notes, commits) and its first day, from one
 * grouped read of the index. Raw on purpose: Your data lists a hidden source with what it holds, so Show stays one tap.
 */
export const readMemoryHoldings = (): Map<string, Holding> =>
  new Map(
    (
      readIndex((db) =>
        db
          .query<
            { count: number; earliest: string | null; source: string },
            []
          >(
            "select source, coalesce(sum(items), 0) as count, min(date) as earliest from units group by source"
          )
          .all()
      ) ?? []
    ).map((r) => [
      r.source,
      { count: r.count, earliest: r.earliest, noun: "items" },
    ])
  );
