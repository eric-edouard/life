// Owner-voice recovery: pick clean, playable candidate turns from refused wakes and recent "Maybe you" voices,
// and confirm one turn through the same validation, re-embedding an expired sample on demand before writing the
// owner's per-turn answer and evidence.

import { clock, DAY, MIN } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";

import type { MacSocket } from "../mac/index";
import type {
  IdentityModel,
  OwnerVoiceIdentityConfig,
  VoiceUpkeep,
} from "../speakers/index";
import {
  assignIn,
  centroid,
  isValidEmbedding,
  NO_PROFILES,
  profilesWithout,
  rankPeople,
  readIdentityModel,
  readProfiles,
  RECOGNITION,
  sampleRange,
} from "../speakers/index";
import type { AudioStore } from "../store/index";
import {
  ensureOwnerPerson,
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

export interface OwnerVoiceCandidate {
  day: string;
  end: number;
  jobId: string;
  start: number;
  turnIndex: number;
}

export type OwnerVoiceConfirmResult =
  | { reason: null; state: "added" }
  | { reason: OwnerVoiceRefusalReason; state: "refused" };

const CANDIDATE_WINDOW_DAYS = 30;
const MIN_TURN_AGE_MS = 2 * MIN;
const MAX_CANDIDATES = 8;
const MAX_PER_CONVERSATION = 2;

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
}

type Validation =
  | { ok: true; value: ValidatedTurn }
  | { ok: false; reason: OwnerVoiceRefusalReason };

function checkTurnQuality(
  db: Db,
  ref: OwnerVoiceTurnRef
):
  | {
      clipped: [number, number];
      ok: true;
      speakerLabel: string;
      turn: { end: number; start: number };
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
  if (assignment?.source === "owner") {
    return { ok: false, reason: "answered" };
  }
  if (turn.speakerId === null || turn.speakerId === "") {
    return { ok: false, reason: "too_short" };
  }
  const hasOverlap = transcript.parsed.turns.some(
    (other) =>
      other.speakerId !== turn.speakerId &&
      other.start < turn.end &&
      turn.start < other.end
  );
  if (hasOverlap) {
    return { ok: false, reason: "overlap" };
  }
  const range = sampleRange(transcript.parsed, ref.turnIndex);
  if (!range || range[1] - range[0] < RECOGNITION.minEvidenceSeconds) {
    return { ok: false, reason: "too_short" };
  }
  return {
    clipped: excerptRange(range),
    ok: true,
    speakerLabel: turn.speakerId,
    turn,
  };
}

function hasUsableSampleFor(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  speakerLabel: string
): boolean {
  const existing = readTurnSample(db, ref.jobId, ref.turnIndex);
  return (
    existing !== undefined &&
    existing.modelId === model.modelId &&
    existing.modelRevision === model.modelRevision &&
    existing.speakerLabel === speakerLabel &&
    existing.durationSeconds >= RECOGNITION.minEvidenceSeconds &&
    isValidEmbedding(existing.embedding)
  );
}

function validateTurnDb(
  db: Db,
  vouched: () => Date,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef
): Validation {
  if (readOwnerIds(db).length > 1) {
    return { ok: false, reason: "model_unavailable" };
  }
  const quality = checkTurnQuality(db, ref);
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
  const hasUsableSample = hasUsableSampleFor(
    db,
    model,
    ref,
    quality.speakerLabel
  );
  if (!hasUsableSample && !isBlockKey(job.objectKey)) {
    return { ok: false, reason: "quiet" };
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

  const playableCache = new Map<string, boolean>();
  const isPlayable = async (objectKey: string) => {
    const cached = playableCache.get(objectKey);
    if (cached !== undefined) {
      return cached;
    }
    const bytes = await audio.get(objectKey).catch(() => null);
    const ok = bytes !== null && bytes.length > 0;
    playableCache.set(objectKey, ok);
    return ok;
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
    if (!(await isPlayable(item.job.objectKey))) {
      continue;
    }
    perConversation.set(item.conversationGroup, used + 1);
    picked.push({
      day: ownerClock(item.startAt).date,
      end: item.clipped[1],
      jobId: item.jobId,
      start: item.clipped[0],
      turnIndex: item.turnIndex,
    });
  }
  return picked;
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
  ref: OwnerVoiceTurnRef,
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
  const ogg = await audio.get(validated.job.objectKey).catch(() => null);
  if (!ogg || ogg.length === 0) {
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
      [validated.clipped],
      () => heldBack(db, validated.job, vouched) !== null,
      "interactive"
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
      validated.clipped[1] - validated.clipped[0]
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

  const outcome = inTransaction(db, (tx): OwnerVoiceConfirmResult => {
    const owners = readOwnerIds(tx);
    if (owners.length > 1) {
      return { reason: "model_unavailable", state: "refused" };
    }
    const assignment = speakerOf(
      readJobAssignments(tx, [ref.jobId]),
      validated.speakerLabel,
      ref.turnIndex
    );
    if (assignment?.status === "media") {
      return { reason: "media", state: "refused" };
    }
    if (assignment?.source === "owner") {
      return { reason: "answered", state: "refused" };
    }
    if (
      touchesQuiet(tx, validated.job.map) ||
      heldBack(tx, validated.job, vouched) !== null
    ) {
      return { reason: "quiet", state: "refused" };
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
    const ownerId = ensureOwnerPerson(tx, owners[0]);
    const assigned = assignIn(tx, {
      jobId: ref.jobId,
      speakerLabel: validated.speakerLabel,
      target: { kind: "person", personId: ownerId },
      turnIndex: ref.turnIndex,
    });
    if (!Array.isArray(assigned)) {
      return { reason: "no_audio", state: "refused" };
    }
    return { reason: null, state: "added" };
  });

  if (outcome.state === "added") {
    queue.invalidateStale?.();
    speakerUpkeep.soon();
  }
  return outcome;
}
