// Shared clip validation, exact-bounds sample matching, and local re-embedding for owner-voice recovery.

import type { Db } from "@voice/db";
import type { JobMap, ParsedTranscript } from "@voice/db/schema";

import { captureMillis } from "../shared/index";
import type {
  IdentityModel,
  OwnerVoiceIdentityConfig,
} from "../speakers/index";
import {
  cleanClipRange,
  IDENTITY_SAMPLE_RATE,
  identityClipSeconds,
  identitySampleCount,
  isValidEmbedding,
  MIN_EVIDENCE_SAMPLES,
  RECOGNITION,
  sampleRange,
} from "../speakers/index";
import type { Sample } from "../store/index";
import {
  heldBack,
  isBlockKey,
  loadTranscript,
  readJobAssignments,
  readJobExcerptAudio,
  readOwnerIds,
  readTurn,
  readTurnSample,
  speakerOf,
  switches,
  touchesQuiet,
} from "../store/index";
import { embedRanges } from "../transcribe/index";
import { excerptRange } from "./excerpts";

export const OWNER_VOICE_REFUSAL_REASONS = [
  "too_short",
  "overlap",
  "media",
  "someone_else",
  "quiet",
  "no_audio",
  "answered",
  "model_unavailable",
  "identity_unavailable",
] as const;
export type OwnerVoiceRefusalReason =
  (typeof OWNER_VOICE_REFUSAL_REASONS)[number];

export interface OwnerVoiceTurnRef {
  jobId: string;
  turnIndex: number;
}

export interface OwnerVoiceWord {
  end: number;
  start: number;
  text: string;
}

export interface FreshSample {
  durationSeconds: number;
  embedding: number[];
  modelId: string;
  modelRevision: string;
}

export interface ValidatedTurn {
  clipped: [number, number];
  endAt: Date;
  hasUsableSample: boolean;
  job: {
    captureEnd: Date | null;
    map: JobMap;
    objectKey: string;
    sourceId: string | null;
  };
  jobId: string;
  parsed: ParsedTranscript;
  speakerLabel: string;
  startAt: Date;
  turnIndex: number;
  words: OwnerVoiceWord[];
}

export type Validation =
  | { ok: true; value: ValidatedTurn }
  | { ok: false; reason: OwnerVoiceRefusalReason; transient?: boolean };

export type EmbedOutcome =
  | { fresh: FreshSample; ok: true }
  | {
      ok: false;
      reason: OwnerVoiceRefusalReason;
      serviceDown: boolean;
      transient: boolean;
    };

const RANGE_TOLERANCE_SECONDS = 0.05;
const MAX_PREPARED_SAMPLES = 256;

// Preparatory embeddings from `POST /owner-voice/candidates`, kept strictly in memory so merely opening the
// teaching sheet writes nothing to SQLite (`voice_samples` is only persisted on explicit owner confirm).
const preparedSamples = new Map<string, FreshSample>();

function preparedKey(
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  range: [number, number]
): string {
  const startSample = Math.floor(range[0] * IDENTITY_SAMPLE_RATE);
  const endSample = Math.floor(
    Math.min(range[1], range[0] + 30) * IDENTITY_SAMPLE_RATE
  );
  return `${model.modelId}@${model.modelRevision}:${ref.jobId}:${ref.turnIndex}:${speakerLabel}:${startSample}:${endSample}`;
}

export function rememberPreparedSample(
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  range: [number, number],
  fresh: FreshSample
) {
  const key = preparedKey(model, ref, speakerLabel, range);
  preparedSamples.delete(key);
  preparedSamples.set(key, fresh);
  if (preparedSamples.size > MAX_PREPARED_SAMPLES) {
    const oldest = preparedSamples.keys().next().value;
    if (oldest !== undefined) {
      preparedSamples.delete(oldest);
    }
  }
}

export function readPreparedSample(
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  range: [number, number]
): FreshSample | null {
  return (
    preparedSamples.get(preparedKey(model, ref, speakerLabel, range)) ?? null
  );
}

export function dropPreparedSample(
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  range: [number, number]
) {
  preparedSamples.delete(preparedKey(model, ref, speakerLabel, range));
}

const sameSampleBounds = (a: [number, number], b: [number, number]): boolean =>
  Math.floor(a[0] * IDENTITY_SAMPLE_RATE) ===
    Math.floor(b[0] * IDENTITY_SAMPLE_RATE) &&
  Math.floor(Math.min(a[1], a[0] + 30) * IDENTITY_SAMPLE_RATE) ===
    Math.floor(Math.min(b[1], b[0] + 30) * IDENTITY_SAMPLE_RATE);

const isAnotherPerson = (
  assignment: { personId: string | null; status: string } | undefined,
  ownerIds: readonly string[]
): boolean =>
  assignment?.status === "stranger" ||
  (assignment?.status === "person" &&
    assignment.personId !== null &&
    !ownerIds.includes(assignment.personId));

function assignmentRefusal(
  assignment:
    | { personId: string | null; source: string; status: string }
    | undefined,
  ownerIds: readonly string[]
): OwnerVoiceRefusalReason | null {
  if (assignment?.status === "media") {
    return "media";
  }
  if (isAnotherPerson(assignment, ownerIds)) {
    return "someone_else";
  }
  if (assignment?.source === "owner") {
    return "answered";
  }
  return null;
}

export function checkTxEligibility(
  tx: Db,
  jobId: string,
  turnIndex: number,
  speakerLabel: string,
  job: ValidatedTurn["job"]
):
  | { ok: true; ownerId: string | undefined }
  | { ok: false; reason: OwnerVoiceRefusalReason } {
  const owners = readOwnerIds(tx);
  if (owners.length > 1) {
    return { ok: false, reason: "model_unavailable" };
  }
  const assignment = speakerOf(
    readJobAssignments(tx, [jobId]),
    speakerLabel,
    turnIndex
  );
  const denied = assignmentRefusal(assignment, owners);
  if (denied) {
    return { ok: false, reason: denied };
  }
  if (touchesQuiet(tx, job.map, job.sourceId)) {
    return { ok: false, reason: "quiet" };
  }
  return { ok: true, ownerId: owners[0] };
}

function checkTurnQuality(
  db: Db,
  ref: OwnerVoiceTurnRef,
  ownerIds: readonly string[],
  minSamples: number
):
  | {
      clipped: [number, number];
      ok: true;
      parsed: ParsedTranscript;
      speakerLabel: string;
      turn: { end: number; start: number };
      words: OwnerVoiceWord[];
    }
  | { ok: false; reason: OwnerVoiceRefusalReason } {
  const transcript = loadTranscript(db, ref.jobId);
  const turn = transcript?.parsed.turns[ref.turnIndex];
  if (!(transcript && turn)) {
    return { ok: false, reason: "no_audio" };
  }
  const assignment = speakerOf(
    readJobAssignments(db, [ref.jobId]),
    turn.speakerId,
    ref.turnIndex
  );
  const denied = assignmentRefusal(assignment, ownerIds);
  if (denied) {
    return { ok: false, reason: denied };
  }
  if (
    turn.speakerId === null ||
    turn.speakerId === "" ||
    identitySampleCount(turn.start, turn.end) < minSamples
  ) {
    return { ok: false, reason: "too_short" };
  }
  const range = cleanClipRange(transcript.parsed, ref.turnIndex, minSamples);
  if (!range) {
    const hasOverlap = transcript.parsed.turns.some(
      (other) =>
        other.speakerId !== turn.speakerId &&
        other.start < turn.end &&
        turn.start < other.end
    );
    return { ok: false, reason: hasOverlap ? "overlap" : "too_short" };
  }
  const clipped = excerptRange(range);
  const words: OwnerVoiceWord[] = transcript.parsed.words
    .filter(
      (w) =>
        (w.speakerId === null || w.speakerId === turn.speakerId) &&
        w.start >= clipped[0] &&
        w.end <= clipped[1] &&
        w.text.trim().length > 0
    )
    .map((w) => ({ end: w.end, start: w.start, text: w.text }));
  return {
    clipped,
    ok: true,
    parsed: transcript.parsed,
    speakerLabel: turn.speakerId,
    turn,
    words,
  };
}

export function usableSampleFor(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  parsed: ParsedTranscript,
  clipped: [number, number],
  minSeconds: number = RECOGNITION.minEvidenceSeconds
): Sample | null {
  const existing = readTurnSample(db, ref.jobId, ref.turnIndex);
  if (
    existing === undefined ||
    existing.modelId !== model.modelId ||
    existing.modelRevision !== model.modelRevision ||
    existing.speakerLabel !== speakerLabel ||
    existing.durationSeconds < minSeconds ||
    !isValidEmbedding(existing.embedding)
  ) {
    return null;
  }
  // Only reuse a DB sample from `excerpts.ts` when the turn has no overlap (`sampleRange` is non-null) and exact bounds.
  const serverRange = sampleRange(parsed, ref.turnIndex);
  if (!serverRange) {
    return null;
  }
  const expectedRange = excerptRange(serverRange);
  const expectedSeconds = identityClipSeconds(
    expectedRange[0],
    expectedRange[1]
  );
  return sameSampleBounds(expectedRange, clipped) &&
    Math.abs(existing.durationSeconds - expectedSeconds) <=
      1 / IDENTITY_SAMPLE_RATE + 1e-6
    ? existing
    : null;
}

export function resolvedEmbedRange(
  derived: [number, number],
  requested: { end: number; start: number },
  minSamples: number = MIN_EVIDENCE_SAMPLES
): [number, number] {
  if (
    Math.abs(requested.start - derived[0]) <= RANGE_TOLERANCE_SECONDS &&
    Math.abs(requested.end - derived[1]) <= RANGE_TOLERANCE_SECONDS
  ) {
    const start = Math.max(derived[0], requested.start);
    const end = Math.min(derived[1], requested.end);
    if (identitySampleCount(start, end) >= minSamples) {
      return [start, end];
    }
  }
  return derived;
}

export const coversRange = (
  durationSeconds: number | null,
  [start, end]: [number, number]
) =>
  durationSeconds !== null &&
  start >= 0 &&
  end > start &&
  durationSeconds >= end;

function hasSampleReady(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  parsed: ParsedTranscript,
  clipped: [number, number],
  minSeconds: number
): boolean {
  return (
    usableSampleFor(
      db,
      model,
      ref,
      speakerLabel,
      parsed,
      clipped,
      minSeconds
    ) !== null || readPreparedSample(model, ref, speakerLabel, clipped) !== null
  );
}

function quietBlockRefusal(
  db: Db,
  job: { captureEnd: Date | null; map: JobMap; sourceId: string | null }
): { ok: false; reason: "quiet"; transient: boolean } | null {
  return touchesQuiet(db, job.map, job.sourceId)
    ? { ok: false, reason: "quiet", transient: false }
    : null;
}

export function validateTurnDb(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  minSamples: number,
  minSeconds: number = RECOGNITION.minEvidenceSeconds
): Validation {
  const owners = readOwnerIds(db);
  if (owners.length > 1) {
    return { ok: false, reason: "model_unavailable", transient: true };
  }
  const quality = checkTurnQuality(db, ref, owners, minSamples);
  if (!quality.ok) {
    return quality;
  }
  const job = readJobExcerptAudio(db, ref.jobId);
  if (!job?.map) {
    return { ok: false, reason: "no_audio" };
  }
  const quiet = quietBlockRefusal(db, { ...job, map: job.map });
  if (quiet) {
    return quiet;
  }
  const turnRow = readTurn(db, ref.jobId, ref.turnIndex);
  const startMs =
    turnRow?.startAt.getTime() ?? captureMillis(job.map, quality.turn.start);
  const endMs =
    turnRow?.endAt.getTime() ??
    captureMillis(job.map, quality.turn.end) ??
    job.captureEnd?.getTime() ??
    null;
  if (startMs === null || endMs === null) {
    return { ok: false, reason: "no_audio" };
  }
  if (job.objectKey === null || job.objectKey === "") {
    return { ok: false, reason: "no_audio" };
  }
  const hasUsableSample = hasSampleReady(
    db,
    model,
    ref,
    quality.speakerLabel,
    quality.parsed,
    quality.clipped,
    minSeconds
  );
  if (!hasUsableSample && !isBlockKey(job.objectKey)) {
    return { ok: false, reason: "quiet" };
  }
  if (!hasUsableSample && !switches().transcription) {
    return { ok: false, reason: "identity_unavailable", transient: true };
  }
  return {
    ok: true,
    value: {
      clipped: quality.clipped,
      endAt: new Date(endMs),
      hasUsableSample,
      job: {
        captureEnd: job.captureEnd,
        map: job.map,
        objectKey: job.objectKey,
        sourceId: job.sourceId,
      },
      jobId: ref.jobId,
      parsed: quality.parsed,
      speakerLabel: quality.speakerLabel,
      startAt: new Date(startMs),
      turnIndex: ref.turnIndex,
      words: quality.words,
    },
  };
}

export async function embedCleanRange(
  config: OwnerVoiceIdentityConfig,
  db: Db,
  model: IdentityModel,
  job: ValidatedTurn["job"],
  ogg: Uint8Array,
  range: [number, number],
  signal: AbortSignal,
  minSeconds: number = RECOGNITION.minEvidenceSeconds
): Promise<EmbedOutcome> {
  const result = await embedRanges(
    config,
    ogg,
    [range],
    () => heldBack(db, job) !== null,
    "interactive",
    { localOnly: true, signal }
  );
  if (result === null) {
    return {
      ok: false,
      reason: "quiet",
      serviceDown: false,
      transient: false,
    };
  }
  if (!("embeddings" in result)) {
    const serviceDown = result.error !== "invalid_audio";
    return {
      ok: false,
      reason: "identity_unavailable",
      serviceDown,
      transient: serviceDown,
    };
  }
  const embedded = result.embeddings[0];
  if (!embedded || !isValidEmbedding(embedded.embedding)) {
    return {
      ok: false,
      reason: "identity_unavailable",
      serviceDown: false,
      transient: false,
    };
  }
  if (
    embedded.modelId !== model.modelId ||
    embedded.modelRevision !== model.modelRevision
  ) {
    return {
      ok: false,
      reason: "identity_unavailable",
      serviceDown: false,
      transient: true,
    };
  }
  const durationSeconds = Math.min(
    embedded.durationSeconds,
    identityClipSeconds(range[0], range[1])
  );
  if (durationSeconds < minSeconds) {
    return {
      ok: false,
      reason: "too_short",
      serviceDown: false,
      transient: false,
    };
  }
  return {
    fresh: {
      durationSeconds,
      embedding: embedded.embedding,
      modelId: embedded.modelId,
      modelRevision: embedded.modelRevision,
    },
    ok: true,
  };
}
