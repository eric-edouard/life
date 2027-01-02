import type { Db } from "@voice/db";
import { conversations, diagnostics, intelligenceRuns } from "@voice/db/schema";
import { and, eq, gte, sql } from "drizzle-orm";

import { LATEST_VALID_SUMMARY_SQL } from "./runs";

export function diagnosticsSince(db: Db, day: Date) {
  return db
    .select({
      kind: diagnostics.kind,
      // An app error stands for its repeats within the hour.
      n: sql<number>`sum(coalesce(${diagnostics.body} ->> '$.error.count', 1))`,
    })
    .from(diagnostics)
    .where(
      and(
        gte(diagnostics.receivedAt, day),
        sql`${diagnostics.kind} <> 'metrics'`
      )
    )
    .groupBy(diagnostics.kind)
    .all();
}

export function runningSummaries(db: Db) {
  return db
    .select({
      conversationId: intelligenceRuns.conversationId,
      ownerTitle: conversations.ownerTitle,
      startedAt: intelligenceRuns.createdAt,
    })
    .from(intelligenceRuns)
    .innerJoin(
      conversations,
      eq(conversations.id, intelligenceRuns.conversationId)
    )
    .where(eq(intelligenceRuns.state, "running"))
    .all();
}

export function latestValidSummary(db: Db) {
  return db.all<{ at: number | null }>(LATEST_VALID_SUMMARY_SQL);
}
