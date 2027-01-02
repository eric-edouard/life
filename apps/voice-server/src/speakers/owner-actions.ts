// The owner's answers: naming, assigning or correcting a speaker or a turn, and merging people.

import type { Db } from "@voice/db";
import type { Candidates } from "@voice/db/schema";

import {
  createNamedPerson,
  deleteMergedPerson,
  existingPerson,
  inTransaction,
  jobAssignmentRows,
  loadTranscript,
  logChange,
  dropMisnamedClips,
  mergePersonNames,
  mergeSpeakerAssignments,
  mergeVoiceClips,
  mergingPeople,
  moveVoiceProfiles,
  readPeople,
  setEvidence,
  writeOwnerAssignment,
} from "../store/index";
import { aliasesOf, findExistingPersonByName, personRow } from "./named-people";
import { readProfiles } from "./profiles";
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
export function assignIn(
  tx: Db,
  input: {
    jobId: string;
    speakerLabel: string;
    target: Target;
    turnIndex: number | null;
  }
) {
  const { jobId, speakerLabel, target, turnIndex } = input;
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

  const candidates = target.kind === "several" ? target.candidates : null;
  const samples = writeOwnerAssignment(tx, {
    ...input,
    candidates,
    personId,
    status: statusOf(target, personId),
  });
  const sampleIds = samples.map((sample) => sample.id);
  setEvidence(tx, sampleIds, candidates ? null : personId);
  dropMisnamedClips(tx, sampleIds, candidates ? null : personId);
  if (candidates) {
    // Its turns decide among them before the summaries the phone asks for.
    recognizeJob(tx, jobId, readProfiles(tx));
  }
  logChange(tx, "assignment", jobId);
  if (
    personId !== null &&
    personId !== "" &&
    target.kind === "new" &&
    personId === target.id
  ) {
    logChange(tx, "person", personId);
  }
  return jobAssignmentRows(tx, jobId);
}

export function assign(
  db: Db,
  input: {
    jobId: string;
    speakerLabel: string;
    target: Target;
    turnIndex: number | null;
  }
) {
  return inTransaction(db, (tx) => assignIn(tx, input));
}

// His answer's status: a person's, else which kind of nobody.
const statusOf = ({ kind }: Target, personId: string | null) => {
  const nobody = kind === "media" || kind === "not_relevant" ? kind : "unknown";
  return personId !== null && personId !== "" ? ("person" as const) : nobody;
};

// The person a target names (created for kind "new"), null for nobody,
// undefined if the person doesn't exist.
function resolveTarget(db: Db, target: Target) {
  if (target.kind === "several") {
    return target.personId;
  }
  if (target.kind === "person") {
    return existingPerson(db, target.personId)?.id;
  }
  if (target.kind !== "new") {
    return null;
  }
  // The phone chose the id: a replay finds the person made the first time.
  if (existingPerson(db, target.id)) {
    return target.id;
  }
  // Never create a duplicate when the typed name matches the owner or an existing person (#266).
  const matched = findExistingPersonByName(readPeople(db), target.name);
  if (matched) {
    return matched.id;
  }
  createNamedPerson(db, { id: target.id, name: target.name });
  return target.id;
}

// Moves every piece of evidence and every assignment of `fromId` to `intoId`, then
// deletes `fromId`. A replay, `fromId` gone and `intoId` there, answers `intoId` as it is.
export function merge(db: Db, intoId: string, fromId: string) {
  return inTransaction(db, (tx) => {
    const found = mergingPeople(tx, intoId, fromId);
    const into = found.find((p) => p.id === intoId);
    const from = found.find((p) => p.id === fromId);
    if (into && !from) {
      return personRow(into);
    }
    if (!(into && from) || from.isOwner || intoId === fromId) {
      return null;
    }
    // The merged person's names stay findable: "Mari" merged into Marie-Jo is one of hers.
    const merged = mergePersonNames(tx, intoId, {
      aliases: aliasesOf(into.name, [
        ...into.aliases,
        from.name,
        ...from.aliases,
      ]),
    });
    moveVoiceProfiles(tx, fromId, { personId: intoId });
    const moved = mergeSpeakerAssignments(tx, intoId, fromId);
    mergeVoiceClips(tx, intoId, fromId);
    deleteMergedPerson(tx, fromId);
    logChange(tx, "person", [intoId, fromId]);
    logChange(
      tx,
      "assignment",
      moved.map((m) => m.jobId)
    );
    return hasRow(merged) ? personRow(merged) : null;
  });
}

const hasRow = (row: unknown): boolean => row !== undefined && row !== null;
