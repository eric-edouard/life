// Owner-voice recovery: pick clean, playable candidate turns from refused wakes and recent "Maybe you" voices,
// and confirm one turn through the same validation, re-embedding an expired sample on demand before writing the
// owner's per-turn answer and evidence.

import { clock, DAY, MIN } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";

import type { MacSocket } from "../mac/index";
import { oggOpusSeconds } from "../shared/index";
import type {
  IdentityModel,
  OwnerVoiceIdentityConfig,
  VoiceUpkeep,
} from "../speakers/index";
import {
  assignIn,
  centroid,
  cleanClipRange,
  isValidEmbedding,
  NO_PROFILES,
  profilesWithout,
  rankPeople,
  readIdentityModel,
  readProfiles,
  RECOGNITION,
} from "../speakers/index";
import type { AudioStore } from "../store/index";
import {
  ensureOwnerPerson,
  hasVoiceProfileEvidence,
  heldBack,
  holdingConversationForTurn,
  inTransaction,
  isBlockKey,
  loadTranscript,
  modelKey,
  openVoiceSamplesIn,
  ownerClock,
  readJobAssignments,
  readJobExcerptAudio,
  readOwnerIds,
  readTurn,
  readTurnSample,
  replaceTurnSample,
  speakerOf,
  switches,
  touchesQuiet,
  voiceId,
} from "../store/index";
import { captureMillis, embedRanges } from "../transcribe/index";
import { excerptRange } from "./excerpts";
import type { QueueCache } from "./naming-cache";

export const OWNER_VOICE_REFUSAL_REASONS = [
  "too_short",
  "overlap",
  "media",
  "someone_else",
  "quiet",
  "no_audio",
  "too_recent",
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

export interface OwnerVoiceConfirmInput extends OwnerVoiceTurnRef {
  end?: number | undefined;
  start?: number | undefined;
}

export interface OwnerVoiceWord {
  end: number;
  start: number;
  text: string;
}

export interface OwnerVoiceCandidate {
  day: string;
  end: number;
  jobId: string;
  start: number;
  turnIndex: number;
  words: OwnerVoiceWord[];
}

export type OwnerVoiceConfirmResult =
  | { reason: null; state: "added" }
  | { reason: OwnerVoiceRefusalReason; state: "refused" };

const CANDIDATE_WINDOW_DAYS = 30;
const MIN_TURN_AGE_MS = 2 * MIN;
const MAX_CANDIDATES = 8;
const MAX_PER_CONVERSATION = 2;
const RANGE_TOLERANCE_SECONDS = 0.05;
const SAMPLE_DURATION_SLOP_SECONDS = 0.5;

interface ValidatedTurn {
  clipped: [number, number];
  endAt: Date;
  hasUsableSample: boolean;
  job: {
    captureEnd: Date | null;
    map: JobMap;
    objectKey: string;
  };
  jobId: string;
  speakerLabel: string;
  startAt: Date;
  turnIndex: number;
  words: OwnerVoiceWord[];
}

type Validation =
  | { ok: true; value: ValidatedTurn }
  | { ok: false; reason: OwnerVoiceRefusalReason };

const isAnotherPerson = (
  assignment: { personId: string | null; status: string } | undefined,
  ownerIds: readonly string[]
): boolean =>
  assignment?.status === "stranger" ||
  (assignment?.status === "person" &&
    assignment.personId !== null &&
    !ownerIds.includes(assignment.personId));

function checkTurnQuality(
  db: Db,
  ref: OwnerVoiceTurnRef,
  ownerIds: readonly string[]
):
  | {
      clipped: [number, number];
      ok: true;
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
  if (assignment?.status === "media") {
    return { ok: false, reason: "media" };
  }
  if (isAnotherPerson(assignment, ownerIds)) {
    return { ok: false, reason: "someone_else" };
  }
  if (assignment?.source === "owner") {
    return { ok: false, reason: "answered" };
  }
  if (
    turn.speakerId === null ||
    turn.speakerId === "" ||
    turn.end - turn.start < RECOGNITION.minEvidenceSeconds
  ) {
    return { ok: false, reason: "too_short" };
  }
  const range = cleanClipRange(
    transcript.parsed,
    ref.turnIndex,
    RECOGNITION.minEvidenceSeconds
  );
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
    speakerLabel: turn.speakerId,
    turn,
    words,
  };
}

function usableSampleFor(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string,
  clipped: [number, number]
) {
  const existing = readTurnSample(db, ref.jobId, ref.turnIndex);
  const targetSeconds = clipped[1] - clipped[0];
  return existing !== undefined &&
    existing.modelId === model.modelId &&
    existing.modelRevision === model.modelRevision &&
    existing.speakerLabel === speakerLabel &&
    existing.durationSeconds >= RECOGNITION.minEvidenceSeconds &&
    Math.abs(existing.durationSeconds - targetSeconds) <=
      SAMPLE_DURATION_SLOP_SECONDS &&
    isValidEmbedding(existing.embedding)
    ? existing
    : null;
}

function resolvedEmbedRange(
  derived: [number, number],
  requested: { end?: number | undefined; start?: number | undefined }
): [number, number] {
  if (
    requested.start !== undefined &&
    requested.end !== undefined &&
    Math.abs(requested.start - derived[0]) <= RANGE_TOLERANCE_SECONDS &&
    Math.abs(requested.end - derived[1]) <= RANGE_TOLERANCE_SECONDS
  ) {
    const start = Math.max(derived[0], requested.start);
    const end = Math.min(derived[1], requested.end);
    if (end - start >= RECOGNITION.minEvidenceSeconds) {
      return [start, end];
    }
  }
  return derived;
}

const coversRange = (
  durationSeconds: number | null,
  [start, end]: [number, number]
) =>
  durationSeconds !== null &&
  start >= 0 &&
  end > start &&
  durationSeconds >= end;

class RefusedTx extends Error {
  readonly reason: OwnerVoiceRefusalReason;
  constructor(reason: OwnerVoiceRefusalReason) {
    super(reason);
    this.reason = reason;
  }
}

function validateTurnDb(
  db: Db,
  vouched: () => Date,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef
): Validation {
  const owners = readOwnerIds(db);
  if (owners.length > 1) {
    return { ok: false, reason: "model_unavailable" };
  }
  const quality = checkTurnQuality(db, ref, owners);
  if (!quality.ok) {
    return quality;
  }
  const job = readJobExcerptAudio(db, ref.jobId);
  if (!job?.map) {
    return { ok: false, reason: "no_audio" };
  }
  if (touchesQuiet(db, job.map) || heldBack(db, job, vouched) !== null) {
    return { ok: false, reason: "quiet" };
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
  if (clock().getTime() - endMs < MIN_TURN_AGE_MS) {
    return { ok: false, reason: "too_recent" };
  }
  if (job.objectKey === null || job.objectKey === "") {
    return { ok: false, reason: "no_audio" };
  }
  const hasUsableSample =
    usableSampleFor(db, model, ref, quality.speakerLabel, quality.clipped) !==
    null;
  if (!hasUsableSample && !isBlockKey(job.objectKey)) {
    return { ok: false, reason: "quiet" };
  }
  if (!hasUsableSample && !switches().transcription) {
    return { ok: false, reason: "identity_unavailable" };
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
      },
      jobId: ref.jobId,
      speakerLabel: quality.speakerLabel,
      startAt: new Date(startMs),
      turnIndex: ref.turnIndex,
      words: quality.words,
    },
  };
}

function maybeYouTurns(
  db: Db,
  model: IdentityModel,
  now: Date
): OwnerVoiceTurnRef[] {
  const owners = readOwnerIds(db);
  if (owners.length !== 1) {
    return [];
  }
  const ownerId = owners[0];
  if (ownerId === undefined || ownerId === "") {
    return [];
  }
  const modelProfiles = readProfiles(db).get(modelKey(model)) ?? NO_PROFILES;
  if (!modelProfiles.people.some((p) => p.personId === ownerId)) {
    return [];
  }
  const since = new Date(now.getTime() - CANDIDATE_WINDOW_DAYS * DAY);
  const openSamples = openVoiceSamplesIn(db, [since, now], model);
  if (openSamples.length === 0) {
    return [];
  }
  const byVoice = Map.groupBy(openSamples, (s) =>
    voiceId(s.jobId, s.speakerLabel)
  );
  const refs: OwnerVoiceTurnRef[] = [];
  for (const samples of byVoice.values()) {
    const ownConversations = new Set(samples.map((s) => s.conversationId));
    const vector = centroid(samples.map((s) => s.embedding));
    const [nearest] = rankPeople(
      vector,
      profilesWithout(modelProfiles, ownConversations).people
    );
    if (
      nearest?.personId === ownerId &&
      nearest.score >= RECOGNITION.likenessThreshold
    ) {
      for (const sample of samples) {
        refs.push({ jobId: sample.jobId, turnIndex: sample.turnIndex });
      }
    }
  }
  return refs;
}

export interface OwnerVoiceRecoveryDeps {
  audio: AudioStore;
  config: OwnerVoiceIdentityConfig;
  db: Db;
  mac: Pick<MacSocket, "vouchedThrough">;
}

export async function ownerVoiceCandidates(
  { audio, config, db, mac }: OwnerVoiceRecoveryDeps,
  inputTurns: OwnerVoiceTurnRef[],
  signal: AbortSignal
): Promise<OwnerVoiceCandidate[]> {
  const model = await readIdentityModel(config, signal);
  if (!model) {
    return [];
  }
  const vouched = () => mac.vouchedThrough();
  const seen = new Set<string>();
  const union: OwnerVoiceTurnRef[] = [];
  for (const ref of [...inputTurns, ...maybeYouTurns(db, model, clock())]) {
    const key = `${ref.jobId}:${ref.turnIndex}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    union.push(ref);
  }
  const eligible = union
    .flatMap((ref) => {
      const check = validateTurnDb(db, vouched, model, ref);
      return check.ok ? [check.value] : [];
    })
    .map((item) => ({
      ...item,
      conversationGroup:
        holdingConversationForTurn(db, item.jobId, item.startAt) ?? item.jobId,
      length: item.clipped[1] - item.clipped[0],
    }))
    .sort(
      (a, b) =>
        b.startAt.getTime() - a.startAt.getTime() ||
        b.length - a.length ||
        a.jobId.localeCompare(b.jobId) ||
        a.turnIndex - b.turnIndex
    );

  const durationCache = new Map<string, number | null>();
  const durationOf = async (objectKey: string) => {
    const cached = durationCache.get(objectKey);
    if (cached !== undefined) {
      return cached;
    }
    const bytes = await audio.get(objectKey).catch(() => null);
    const seconds = bytes ? oggOpusSeconds(bytes) : null;
    durationCache.set(objectKey, seconds);
    return seconds;
  };

  const perConversation = new Map<string, number>();
  const picked: OwnerVoiceCandidate[] = [];
  for (const item of eligible) {
    if (picked.length >= MAX_CANDIDATES) {
      break;
    }
    const used = perConversation.get(item.conversationGroup) ?? 0;
    if (used >= MAX_PER_CONVERSATION) {
      continue;
    }
    if (!coversRange(await durationOf(item.job.objectKey), item.clipped)) {
      continue;
    }
    perConversation.set(item.conversationGroup, used + 1);
    picked.push({
      day: ownerClock(item.startAt).date,
      end: item.clipped[1],
      jobId: item.jobId,
      start: item.clipped[0],
      turnIndex: item.turnIndex,
      words: item.words,
    });
  }
  return picked;
}

function commitConfirmedTurn(
  db: Db,
  vouched: () => Date,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  validated: ValidatedTurn,
  embedRange: [number, number],
  fresh?: {
    durationSeconds: number;
    embedding: number[];
    modelId: string;
    modelRevision: string;
  }
): OwnerVoiceConfirmResult {
  try {
    return inTransaction(db, (tx): OwnerVoiceConfirmResult => {
      const owners = readOwnerIds(tx);
      if (owners.length > 1) {
        throw new RefusedTx("model_unavailable");
      }
      const assignment = speakerOf(
        readJobAssignments(tx, [ref.jobId]),
        validated.speakerLabel,
        ref.turnIndex
      );
      if (assignment?.status === "media") {
        throw new RefusedTx("media");
      }
      if (isAnotherPerson(assignment, owners)) {
        throw new RefusedTx("someone_else");
      }
      if (assignment?.source === "owner") {
        throw new RefusedTx("answered");
      }
      if (
        touchesQuiet(tx, validated.job.map) ||
        heldBack(tx, validated.job, vouched) !== null
      ) {
        throw new RefusedTx("quiet");
      }
      if (fresh) {
        const conversationId =
          holdingConversationForTurn(tx, ref.jobId, validated.startAt) ??
          ref.jobId;
        replaceTurnSample(tx, {
          ...fresh,
          conversationId,
          jobId: ref.jobId,
          speakerLabel: validated.speakerLabel,
          turnIndex: ref.turnIndex,
        });
      }
      const sample = usableSampleFor(
        tx,
        model,
        ref,
        validated.speakerLabel,
        embedRange
      );
      if (!sample) {
        throw new RefusedTx("identity_unavailable");
      }
      const ownerId = ensureOwnerPerson(tx, owners[0]);
      const assigned = assignIn(tx, {
        jobId: ref.jobId,
        speakerLabel: validated.speakerLabel,
        target: { kind: "person", personId: ownerId },
        turnIndex: ref.turnIndex,
      });
      if (!Array.isArray(assigned)) {
        throw new RefusedTx("no_audio");
      }
      if (!hasVoiceProfileEvidence(tx, ownerId, sample.id)) {
        throw new RefusedTx("identity_unavailable");
      }
      return { reason: null, state: "added" };
    });
  } catch (error) {
    if (error instanceof RefusedTx) {
      return { reason: error.reason, state: "refused" };
    }
    throw error;
  }
}

export async function confirmOwnerVoiceTurn(
  {
    audio,
    config,
    db,
    mac,
    queue,
    speakerUpkeep,
  }: OwnerVoiceRecoveryDeps & {
    queue: Pick<QueueCache, "invalidateStale">;
    speakerUpkeep: Pick<VoiceUpkeep, "soon">;
  },
  ref: OwnerVoiceConfirmInput,
  signal: AbortSignal
): Promise<OwnerVoiceConfirmResult> {
  const model = await readIdentityModel(config, signal);
  if (!model) {
    return { reason: "model_unavailable", state: "refused" };
  }
  const vouched = () => mac.vouchedThrough();
  const check = validateTurnDb(db, vouched, model, ref);
  if (!check.ok) {
    return { reason: check.reason, state: "refused" };
  }
  const validated = check.value;
  const embedRange = resolvedEmbedRange(validated.clipped, ref);
  const ogg = await audio.get(validated.job.objectKey).catch(() => null);
  if (!ogg || !coversRange(oggOpusSeconds(ogg), embedRange)) {
    return { reason: "no_audio", state: "refused" };
  }

  let fresh:
    | {
        durationSeconds: number;
        embedding: number[];
        modelId: string;
        modelRevision: string;
      }
    | undefined;
  if (!validated.hasUsableSample) {
    const result = await embedRanges(
      config,
      ogg,
      [embedRange],
      () => heldBack(db, validated.job, vouched) !== null,
      "interactive",
      { localOnly: true, signal }
    );
    if (result === null) {
      return { reason: "quiet", state: "refused" };
    }
    if (!("embeddings" in result)) {
      return { reason: "identity_unavailable", state: "refused" };
    }
    const embedded = result.embeddings[0];
    if (
      !embedded ||
      embedded.modelId !== model.modelId ||
      embedded.modelRevision !== model.modelRevision ||
      !isValidEmbedding(embedded.embedding)
    ) {
      return { reason: "identity_unavailable", state: "refused" };
    }
    const durationSeconds = Math.min(
      embedded.durationSeconds,
      embedRange[1] - embedRange[0]
    );
    if (durationSeconds < RECOGNITION.minEvidenceSeconds) {
      return { reason: "too_short", state: "refused" };
    }
    fresh = {
      durationSeconds,
      embedding: embedded.embedding,
      modelId: embedded.modelId,
      modelRevision: embedded.modelRevision,
    };
  }

  const outcome = commitConfirmedTurn(
    db,
    vouched,
    model,
    ref,
    validated,
    embedRange,
    fresh
  );
  if (outcome.state === "added") {
    queue.invalidateStale?.();
    speakerUpkeep.soon();
  }
  return outcome;
}
