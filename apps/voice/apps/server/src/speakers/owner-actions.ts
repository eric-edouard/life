// The owner's answers: naming, assigning or correcting a speaker or a turn, and merging people.
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  type Candidates,
  people,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { assignmentRows, coveredByRow } from "../store/assignments";
import { logChange } from "../store/change-log";
import { readProfiles } from "../store/profiles";
import { loadTranscript, setEvidence } from "../store/samples";
import { aliasesOf, personRow } from "./named-people";
import { recognizeJob } from "./recognize";

export type Target =
  | { kind: "person"; personId: string }
  | { id: string; kind: "new"; name: string }
  | { kind: "unknown" }
  | { kind: "media" }
  | { kind: "not_relevant" }
  // Several people (who exist), and the one to fall back on.
  | { candidates: Candidates; kind: "several"; personId: string | null };

// Names, assigns or corrects a speaker (turnIndex null) or a single turn. The evidence
// that came from that scope in this transcript moves to the new person, or is removed
// when the target is unknown. Turns the owner corrected individually keep their own. Every
// caller then calls `speakerUpkeep.soon()`: the sweep re-matches the rest, this transcript included.
export function assign(
  db: Db,
  input: {
    jobId: string;
    speakerLabel: string;
    target: Target;
    turnIndex: number | null;
  }
) {
  const { jobId, speakerLabel, target, turnIndex } = input;
  return db.transaction((tx) => {
    const turns = loadTranscript(tx, jobId)?.parsed.turns ?? [];
    const exists =
      turnIndex === null
        ? turns.some((t) => t.speakerId === speakerLabel)
        : turns[turnIndex]?.speakerId === speakerLabel;
    if (!exists) {
      return {
        error: "not_found" as const,
        message: "no such speaker or turn",
      };
    }
    const personId = resolveTarget(tx, target);
    if (personId === undefined) {
      return { error: "not_found" as const, message: "no such person" };
    }

    writeOwnerRow(tx, {
      ...input,
      candidates: target.kind === "several" ? target.candidates : null,
      personId,
      status: statusOf(target, personId),
    });
    logChange(tx, "assignment", jobId);
    if (personId && target.kind === "new") {
      logChange(tx, "person", personId);
    }
    return assignmentRows(tx, eq(assignments.jobId, jobId));
  });
}

// Replaces the owner row for a speaker or turn and moves
// that scope's evidence in this transcript to the person (or drops it: several are nobody's).
function writeOwnerRow(
  tx: Db,
  scope: {
    candidates: Candidates | null;
    jobId: string;
    personId: string | null;
    speakerLabel: string;
    status: ReturnType<typeof statusOf>;
    turnIndex: number | null;
  }
) {
  const { jobId, personId, speakerLabel, status, turnIndex } = scope;
  const scoped = and(
    eq(assignments.jobId, jobId),
    eq(assignments.speakerLabel, speakerLabel),
    turnIndex === null
      ? isNull(assignments.turnIndex)
      : eq(assignments.turnIndex, turnIndex)
  );
  tx.delete(assignments).where(scoped).run();
  const [row] = tx
    .insert(assignments)
    .values({
      candidates: scope.candidates,
      jobId,
      personId,
      source: "owner",
      speakerLabel,
      status,
      turnIndex,
    })
    .returning({ id: assignments.id })
    .all();
  const samples = tx
    .select({ id: voiceSamples.id })
    .from(voiceSamples)
    .innerJoin(assignments, coveredByRow)
    .where(eq(assignments.id, row?.id ?? ""))
    .all();
  setEvidence(
    tx,
    samples.map((s) => s.id),
    scope.candidates ? null : personId
  );
  if (scope.candidates) {
    // Its turns decided among them now, before the summaries the phone asks for.
    recognizeJob(tx, jobId, readProfiles(tx));
  }
}

// His answer's status: a person's, else which kind of nobody.
const statusOf = ({ kind }: Target, personId: string | null) => {
  const nobody = kind === "media" || kind === "not_relevant" ? kind : "unknown";
  return personId ? ("person" as const) : nobody;
};

// The person a target names (created for kind "new"), null for nobody,
// undefined if the person doesn't exist.
function resolveTarget(db: Db, target: Target) {
  if (target.kind === "several") {
    return target.personId;
  }
  if (target.kind === "person") {
    return db
      .select({ id: people.id })
      .from(people)
      .where(eq(people.id, target.personId))
      .get()?.id;
  }
  if (target.kind !== "new") {
    return null;
  }
  // The phone chose the id: a replay finds the person made the first time.
  db.insert(people)
    .values({ id: target.id, name: target.name })
    .onConflictDoNothing()
    .run();
  return target.id;
}

// Moves every piece of evidence and every assignment of `fromId` to `intoId`, then
// deletes `fromId`. A replay, `fromId` gone and `intoId` there, answers `intoId` as it is.
export function merge(db: Db, intoId: string, fromId: string) {
  return db.transaction((tx) => {
    const found = tx
      .select()
      .from(people)
      .where(inArray(people.id, [intoId, fromId]))
      .all();
    const into = found.find((p) => p.id === intoId);
    const from = found.find((p) => p.id === fromId);
    if (into && !from) {
      return personRow(into);
    }
    if (!(into && from) || intoId === fromId) {
      return null;
    }
    // The merged person's names stay findable: "Mari" merged into Marie-Jo is one of hers.
    const merged = tx
      .update(people)
      .set({
        aliases: aliasesOf(into.name, [
          ...into.aliases,
          from.name,
          ...from.aliases,
        ]),
      })
      .where(eq(people.id, intoId))
      .returning()
      .get();
    tx.update(voiceProfiles)
      .set({ personId: intoId })
      .where(eq(voiceProfiles.personId, fromId))
      .run();
    const moved = tx
      .update(assignments)
      .set({ personId: intoId })
      .where(eq(assignments.personId, fromId))
      .returning({ jobId: assignments.jobId })
      .all();
    // A voice of several people holds them under the id they merged into, once.
    const several = tx
      .select({ candidates: assignments.candidates, id: assignments.id })
      .from(assignments)
      .where(
        sql`exists (select 1 from json_each(${assignments.candidates}, '$.people') where value = ${fromId})`
      )
      .all();
    for (const { candidates, id } of several) {
      if (!candidates) {
        continue;
      }
      const ids = candidates.people.map((p) => (p === fromId ? intoId : p));
      tx.update(assignments)
        .set({
          candidates: { ...candidates, people: [...new Set(ids)].sort() },
        })
        .where(eq(assignments.id, id))
        .run();
    }
    tx.delete(people).where(eq(people.id, fromId)).run();
    logChange(tx, "person", [intoId, fromId]);
    logChange(
      tx,
      "assignment",
      moved.map((m) => m.jobId)
    );
    return merged ? personRow(merged) : null;
  });
}
