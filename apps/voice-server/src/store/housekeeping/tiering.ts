// SQL queries and atomic transactions for nightly tiered audio storage (backup/tiering.ts).

import type { Db } from "@voice/db";
import { transcriptionJobs as jobs, transcripts } from "@voice/db/schema";
import { and, asc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";

const AUDIO_TIER_ORIGINAL = 0;
const AUDIO_TIER_WARM = 1;
export const AUDIO_TIER_COLD = 2;

export interface DueAudioTierJob {
  audioSha256: string;
  audioTier: number;
  firstPage: number | null;
  id: string;
  objectKey: string;
  preparedDurationSeconds: number;
  sourceId: string | null;
  targetTier: typeof AUDIO_TIER_WARM | typeof AUDIO_TIER_COLD;
}

const jobColumns = {
  audioSha256: jobs.audioSha256,
  audioTier: jobs.audioTier,
  firstPage: jobs.firstPage,
  id: jobs.id,
  objectKey: jobs.objectKey,
  preparedDurationSeconds: jobs.preparedDurationSeconds,
  sourceId: jobs.sourceId,
};

const selectTierCandidates = (
  db: Db,
  tierCondition: ReturnType<typeof eq>,
  completedBefore: Date,
  requireExcerpts: boolean,
  limit: number
) => {
  const where = and(
    eq(jobs.state, "completed"),
    isNotNull(jobs.objectKey),
    // Audio on its way out stays where no backup reads it.
    sql`${jobs.objectKey} not like 'holding/%'`,
    lt(jobs.audioTier, AUDIO_TIER_COLD),
    tierCondition,
    lt(jobs.completedAt, completedBefore),
    requireExcerpts
      ? sql`exists (select 1 from ${transcripts} t where t.job_id = ${jobs.id} and t.excerpts_at is not null)`
      : undefined
  );
  return db
    .select(jobColumns)
    .from(jobs)
    .where(where)
    .orderBy(asc(jobs.completedAt))
    .limit(limit)
    .all()
    .filter(
      (row): row is Omit<DueAudioTierJob, "targetTier"> =>
        row.objectKey !== null
    );
};

// Finds completed jobs due for cold (tier 2) or warm (tier 1) transcoding, seeking the partial
// index `transcription_jobs_tier_due` directly. Cold jobs jump straight to tier 2 in one encode.
export function dueAudioTierJobs(
  db: Db,
  {
    coldBefore,
    limit,
    requireExcerpts,
    warmBefore,
  }: {
    coldBefore: Date;
    limit: number;
    requireExcerpts: boolean;
    warmBefore: Date;
  }
): DueAudioTierJob[] {
  if (limit <= 0) {
    return [];
  }
  const results: DueAudioTierJob[] = [];
  const seen = new Set<string>();
  const push = (
    rows: Omit<DueAudioTierJob, "targetTier">[],
    targetTier: typeof AUDIO_TIER_WARM | typeof AUDIO_TIER_COLD
  ) => {
    for (const row of rows) {
      if (results.length >= limit || seen.has(row.id)) {
        continue;
      }
      seen.add(row.id);
      results.push({ ...row, targetTier });
    }
  };

  // Tier 0 jobs already past the cold cutoff jump straight to tier 2; tier 1 jobs past the cold cutoff step to tier 2.
  push(
    selectTierCandidates(
      db,
      eq(jobs.audioTier, AUDIO_TIER_ORIGINAL),
      coldBefore,
      requireExcerpts,
      limit
    ),
    AUDIO_TIER_COLD
  );
  if (results.length < limit) {
    push(
      selectTierCandidates(
        db,
        eq(jobs.audioTier, AUDIO_TIER_WARM),
        coldBefore,
        requireExcerpts,
        limit - results.length
      ),
      AUDIO_TIER_COLD
    );
  }
  if (results.length < limit) {
    push(
      selectTierCandidates(
        db,
        eq(jobs.audioTier, AUDIO_TIER_ORIGINAL),
        warmBefore,
        requireExcerpts,
        limit - results.length
      ),
      AUDIO_TIER_WARM
    );
  }
  return results;
}

export type TierUpdateOutcome =
  | {
      applied: false;
      canDeleteNewKey: boolean;
      reason: "changed" | "duplicate";
    }
  | { applied: true; canDeleteOldKey: boolean };

const hasKeyReference = (tx: Db, key: string): boolean =>
  tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.objectKey, key)).get() !==
  undefined;

// Atomically updates a job's audio key, digest and tier after the new audio is durably stored.
export function updateJobAudioTier(
  db: Db,
  {
    expectedKey,
    expectedSha,
    expectedTier,
    jobId,
    newKey,
    newSha,
    targetTier,
  }: {
    expectedKey: string;
    expectedSha: string;
    expectedTier: number;
    jobId: string;
    newKey: string;
    newSha: string;
    targetTier: number;
  }
): TierUpdateOutcome {
  return db.transaction((tx) => {
    const current = tx
      .select({
        audioSha256: jobs.audioSha256,
        audioTier: jobs.audioTier,
        objectKey: jobs.objectKey,
        settingsHash: jobs.settingsHash,
      })
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .get();
    if (
      !current ||
      current.objectKey !== expectedKey ||
      current.audioSha256 !== expectedSha ||
      current.audioTier !== expectedTier
    ) {
      return {
        applied: false,
        canDeleteNewKey: newKey !== expectedKey && !hasKeyReference(tx, newKey),
        reason: "changed",
      } as const;
    }
    if (newSha !== expectedSha) {
      const collision = tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.audioSha256, newSha),
            eq(jobs.settingsHash, current.settingsHash),
            ne(jobs.id, jobId)
          )
        )
        .get();
      if (collision) {
        return {
          applied: false,
          canDeleteNewKey:
            newKey !== expectedKey && !hasKeyReference(tx, newKey),
          reason: "duplicate",
        } as const;
      }
    }
    tx.update(jobs)
      .set({
        audioSha256: newSha,
        audioTier: targetTier,
        objectKey: newKey,
      })
      .where(eq(jobs.id, jobId))
      .run();
    const expectedKeyStillReferenced =
      expectedKey === newKey || hasKeyReference(tx, expectedKey);
    return {
      applied: true,
      canDeleteOldKey: !expectedKeyStillReferenced,
    } as const;
  });
}

// Marks a job at `targetTier` without replacing its audio when transcoding did not reduce size.
export function markJobAudioTierOnly(
  db: Db,
  {
    expectedKey,
    expectedSha,
    expectedTier,
    jobId,
    targetTier,
  }: {
    expectedKey: string;
    expectedSha: string;
    expectedTier: number;
    jobId: string;
    targetTier: number;
  }
): boolean {
  const updated = db
    .update(jobs)
    .set({ audioTier: targetTier })
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.objectKey, expectedKey),
        eq(jobs.audioSha256, expectedSha),
        eq(jobs.audioTier, expectedTier)
      )
    )
    .returning({ id: jobs.id })
    .all();
  return updated.length > 0;
}
