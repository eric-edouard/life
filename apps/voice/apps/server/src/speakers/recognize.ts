// Recognition: re-matches a transcript's speakers the owner hasn't answered, from the samples stored,
// naming from nearby voices of the same conversation when the profiles miss.
import { randomUUID } from "node:crypto";
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  conversationJobs,
  voiceSamples,
} from "@voice/db/schema";
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import { logChange } from "../change-log";
import {
  keepOwnerWhole,
  lastKnown,
  type Recognition,
  recognizedRows,
  unchanged,
} from "../naming/recognized-rows";
import type { Vector } from "../naming/voice-vectors";
import { type Assignment, coveredByRow, speakerSample } from "./assignments";
import { movedVoice, NO_PROFILES, nearbyMatch, nearbyPerson } from "./decide";
import {
  match,
  type ProfilesByModel,
  readProfiles,
  speakerVoice,
} from "./profiles";
import { RECOGNITION } from "./recognition";
import { holdingConversations, loadTranscript } from "./samples";

// The voices of the speaker rows `where` picks, one per row with enough clean speech.
function voicesWhere(db: Db, where: SQL | undefined) {
  const rows = db
    .select({ assignment: assignments, sample: voiceSamples })
    .from(assignments)
    .innerJoin(voiceSamples, coveredByRow)
    .where(where)
    .all();
  return [
    ...Map.groupBy(rows, (r) =>
      r.assignment.turnIndex === null
        ? r.assignment.id
        : `${r.assignment.jobId}/${r.assignment.speakerLabel}/${r.assignment.candidateId ?? r.assignment.personId ?? r.assignment.id}`
    ).values(),
  ].flatMap((group) => {
    const { model, vector } = speakerVoice(group.map((g) => g.sample));
    const assignment = group[0]?.assignment;
    return vector && assignment
      ? [
          {
            assignment,
            model,
            rows: [
              ...new Map(
                group.map((g) => [g.assignment.id, g.assignment])
              ).values(),
            ],
            vector,
          },
        ]
      : [];
  });
}

// Every unnamed recognized speaker (unknown or in a group) with enough clean speech.
export const unnamedVoices = (db: Db) =>
  voicesWhere(
    db,
    and(
      eq(assignments.source, "recognized"),
      inArray(assignments.status, ["unknown", "candidate"])
    )
  );
export type UnnamedVoice = ReturnType<typeof unnamedVoices>[number];

interface NearbyVoice {
  model: string;
  personId: string;
  source: Assignment["source"];
  vector: Vector;
}

// Voices named in the same conversation, from owner answers and direct profile matches only.
// Cached per job for one pass; a nearby-derived name never becomes a reference.
export function nearbyVoices() {
  const kept = new Map<string, NearbyVoice[]>();
  return {
    forget: (jobId: string) => kept.delete(jobId),
    read(db: Db, jobId: string) {
      const holders = holdingConversations(db, jobId);
      const ids =
        holders.length > 0
          ? db
              .selectDistinct({ id: conversationJobs.jobId })
              .from(conversationJobs)
              .where(inArray(conversationJobs.conversationId, holders))
              .all()
              .map((r) => r.id)
          : [];
      const unread = ids.filter((id) => !kept.has(id));
      for (const id of unread) {
        kept.set(id, []);
      }
      const read =
        unread.length > 0
          ? voicesWhere(
              db,
              and(
                inArray(assignments.jobId, unread),
                isNotNull(assignments.personId),
                isNull(assignments.candidates),
                eq(assignments.mixed, false),
                or(
                  eq(assignments.source, "owner"),
                  and(
                    gte(assignments.score, RECOGNITION.nearbyReference),
                    gte(assignments.margin, RECOGNITION.margin)
                  )
                )
              )
            )
          : [];
      for (const { assignment, model, vector } of read) {
        kept.get(assignment.jobId)?.push({
          model,
          personId: assignment.personId as string,
          source: assignment.source,
          vector,
        });
      }
      return ids.flatMap((id) =>
        (kept.get(id) ?? []).filter((v) => id !== jobId || v.source === "owner")
      );
    },
  };
}
type Nearby = ReturnType<typeof nearbyVoices>;

// Nearby matches keep profile scores/margins, so they never become references (docs/processing.md).
function nameFromNearby(
  db: Db,
  jobId: string,
  results: Recognition[],
  profiles: ProfilesByModel,
  nearby: Nearby
) {
  const missed = results.filter(
    (r): r is Recognition & { vector: Vector } =>
      !(r.personId || r.isStranger) && r.vector !== null
  );
  if (missed.length === 0) {
    return;
  }
  // Freeze direct matches before assigning any nearby names: no chaining within the job.
  const voices = [
    ...nearby.read(db, jobId),
    ...results.flatMap((r) =>
      r.personId &&
      r.vector &&
      r.model &&
      !r.isStranger &&
      (r.score ?? 0) >= RECOGNITION.nearbyReference &&
      (r.margin ?? 0) >= RECOGNITION.margin
        ? [
            {
              model: r.model,
              personId: r.personId,
              source: "recognized" as const,
              vector: r.vector,
            },
          ]
        : []
    ),
  ];
  for (const r of missed) {
    const nearbyPeople = new Set(
      voices.filter((n) => n.model === r.model).map((n) => n.personId)
    );
    r.personId =
      nearbyMatch(
        r.vector,
        (profiles.get(r.model ?? "") ?? NO_PROFILES).people,
        nearbyPeople
      ) ?? nearbyPerson(r, voices);
  }
}

// The owner's id, from his profile.
const ownerIn = (profiles: ProfilesByModel) =>
  [...profiles.values()].flatMap((v) => v.people).find((p) => p.isOwner)
    ?.personId;

// Re-matches every speaker of a transcript that the owner hasn't assigned, from the
// samples already stored. Safe to run any number of times; never transcribes. Whether anything
// changed; null without a transcript. `nearby` is the pass's, when it is one of many.
export function recognize(db: Db, jobId: string, nearby = nearbyVoices()) {
  return db.transaction((tx) =>
    recognizeJob(tx, jobId, readProfiles(tx), nearby)
  );
}

// Writes one transcript's recognized rows, and only when they change (the phone reads every
// row of a changed job). A speaker whose voice data expired keeps what it was last recognized
// as; every speaker keeps its unnamed group (`regroup` redoes them each night). Whether anything
// changed; null without a transcript.
export function recognizeJob(
  tx: Db,
  jobId: string,
  profiles: ProfilesByModel,
  nearby = nearbyVoices()
) {
  const transcript = loadTranscript(tx, jobId);
  if (!transcript) {
    return null;
  }
  const rows = tx
    .select()
    .from(assignments)
    .where(eq(assignments.jobId, jobId))
    .all();
  // The owner's answers, and the voices he called several people before the multi-select
  // (`mixed`), which wait for him as they are.
  const held = (r: Assignment) => r.source === "owner" || r.mixed;
  const answered = rows.filter((r) => held(r) && r.turnIndex === null);
  const before = new Map(
    rows
      .filter((r) => !held(r) && r.turnIndex === null)
      .map((r) => [r.speakerLabel, r])
  );
  // The turns recognition found before: they stay as they were.
  const kept = rows.filter(
    (r) => r.source === "recognized" && r.turnIndex !== null
  );
  const labels = new Set(
    transcript.parsed.turns.flatMap((t) => t.speakerId ?? [])
  );
  const jobSamples = tx
    .select({ clean: speakerSample, sample: voiceSamples })
    .from(voiceSamples)
    .where(eq(voiceSamples.jobId, jobId))
    .all();
  const clean = (label: string) =>
    jobSamples.flatMap((s) =>
      s.clean && s.sample.speakerLabel === label ? [s.sample] : []
    );
  // No clean sample left (each went to a turn row): judged on the moved turns' samples.
  const judged = (label: string) => {
    const own = clean(label);
    const { model, samples } = speakerVoice(
      jobSamples.flatMap((s) =>
        kept.some(
          (r) => r.speakerLabel === label && r.turnIndex === s.sample.turnIndex
        ) && s.sample.speakerLabel === label
          ? [s.sample]
          : []
      )
    );
    return own.length > 0
      ? match(own, profiles)
      : movedVoice(samples, profiles.get(model) ?? NO_PROFILES);
  };
  const results = [...labels]
    .filter((label) => !answered.some((r) => r.speakerLabel === label))
    .flatMap((label): Recognition[] => {
      const old = before.get(label);
      if (old && !jobSamples.some((s) => s.sample.speakerLabel === label)) {
        return [lastKnown(old)];
      }
      const matched = judged(label);
      const splits = [
        ...Map.groupBy(
          matched.turns.filter((t) => t.voice),
          (t) => t.voice
        ).entries(),
      ];
      return [
        {
          ...matched,
          candidateId: old?.candidateId ?? null,
          label,
          turns: matched.turns.filter((t) => !t.voice),
        },
        ...splits.flatMap(([voice, turns]) =>
          voice
            ? [
                {
                  ...voice,
                  candidateId: randomUUID(),
                  label,
                  model: matched.model,
                  turnIndices: turns.map((t) => t.turnIndex),
                },
              ]
            : []
        ),
      ];
    });
  const several = answered.flatMap((r) =>
    r.candidates
      ? [
          {
            label: r.speakerLabel,
            turns: match(clean(r.speakerLabel), profiles, r.candidates).turns,
          },
        ]
      : []
  );
  nameFromNearby(tx, jobId, results, profiles, nearby);
  const ownerId = ownerIn(profiles);
  keepOwnerWhole(results, ownerId);
  if (
    unchanged(results, before) &&
    several.every((v) => v.turns.length === 0)
  ) {
    return false;
  }
  tx.delete(assignments)
    .where(
      and(
        eq(assignments.jobId, jobId),
        eq(assignments.source, "recognized"),
        eq(assignments.mixed, false)
      )
    )
    .run();
  const values = recognizedRows(jobId, results, kept, several);
  if (values.length > 0) {
    tx.insert(assignments).values(values).run();
  }
  nearby.forget(jobId);
  logChange(tx, "assignment", jobId);
  return true;
}
