// Owner-voice recovery: pick clean, playable candidate turns from refused wakes and recent "Maybe you" voices,
// prepare missing embeddings in memory under a shared deadline without touching SQLite, and confirm one turn
// through the same validation before writing the owner's per-turn answer and evidence.

import { clock, DAY, MIN } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import { oggOpusSeconds } from "../shared/index";
import type {
  IdentityModel,
  OwnerVoiceIdentityConfig,
  VoiceUpkeep,
} from "../speakers/index";
import {
  assignIn,
  centroid,
  IDENTITY_SAMPLE_RATE,
  identitySampleCount,
  isValidEmbedding,
  MIN_EVIDENCE_SAMPLES,
  MIN_OFFERED_CLIP_SAMPLES,
  MIN_OWNER_CONFIRMED_OFFERED_SAMPLES,
  MIN_OWNER_CONFIRMED_SAMPLES,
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
  holdingConversationForTurn,
  inTransaction,
  isBlockKey,
  modelKey,
  openVoiceSamplesIn,
  ownerClock,
  readOwnerEvidence,
  readOwnerIds,
  replaceTurnSample,
  switches,
  voiceId,
} from "../store/index";
import type { QueueCache } from "./naming-cache";
import {
  checkTxEligibility,
  coversRange,
  dropPreparedSample,
  embedCleanRange,
  readPreparedSample,
  rememberPreparedSample,
  resolvedEmbedRange,
  usableSampleFor,
  validateTurnDb,
} from "./owner-voice-clip";
import type {
  FreshSample,
  OwnerVoiceRefusalReason,
  OwnerVoiceTurnRef,
  OwnerVoiceWord,
  ValidatedTurn,
} from "./owner-voice-clip";

export { OWNER_VOICE_REFUSAL_REASONS } from "./owner-voice-clip";

export interface OwnerVoiceConfirmInput extends OwnerVoiceTurnRef {
  end: number;
  start: number;
}

export interface OwnerVoiceCandidate {
  day: string;
  end: number;
  jobId: string;
  start: number;
  turnIndex: number;
  words: OwnerVoiceWord[];
}

interface UnavailableTurn extends OwnerVoiceTurnRef {
  reason: OwnerVoiceRefusalReason;
}

export interface ExactOwnerVoiceCandidates {
  candidates: OwnerVoiceCandidate[];
  unavailable: UnavailableTurn[];
}

export type OwnerVoiceConfirmResult =
  | { reason: null; state: "added" }
  | { reason: OwnerVoiceRefusalReason; state: "refused" };

const CANDIDATE_WINDOW_DAYS = 30;
const CANDIDATES_EMBED_BUDGET_MS = 20_000;
const MAX_CANDIDATES = 8;
const MAX_EXACT_TURNS = 50;
const MAX_INPUT_TURNS = 500;
const MAX_MAYBE_YOU_SAMPLES = 200;
const MAX_PER_CONVERSATION = 2;
// Only the search Life ranks itself leaves out what was just said; a turn asked for by name has no such wait.
const MIN_SEARCHED_TURN_AGE_MS = 2 * MIN;

class RefusedTx extends Error {
  readonly reason: OwnerVoiceRefusalReason;
  constructor(reason: OwnerVoiceRefusalReason) {
    super(reason);
    this.reason = reason;
  }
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
  const openSamples = openVoiceSamplesIn(
    db,
    [since, now],
    model,
    MAX_MAYBE_YOU_SAMPLES
  );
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

function deduplicateTurns(
  inputTurns: OwnerVoiceTurnRef[],
  extraTurns: OwnerVoiceTurnRef[],
  inputCap: number
): OwnerVoiceTurnRef[] {
  const seen = new Set<string>();
  const union: OwnerVoiceTurnRef[] = [];
  for (const ref of [...inputTurns.slice(0, inputCap), ...extraTurns]) {
    const key = `${ref.jobId}:${ref.turnIndex}`;
    if (!seen.has(key)) {
      seen.add(key);
      union.push(ref);
    }
  }
  return union;
}

type AudioDurationOutcome =
  | { ok: true; seconds: number }
  | { ok: false; transient: boolean };

type AudioLoadOutcome =
  | { bytes: Uint8Array; ok: true; seconds: number }
  | { ok: false; transient: boolean };

interface CandidateAudioCache {
  durationOf: (objectKey: string) => Promise<AudioDurationOutcome>;
  load: (objectKey: string) => Promise<AudioLoadOutcome>;
}

function createAudioCache(audio: AudioStore): CandidateAudioCache {
  const durationCache = new Map<string, AudioDurationOutcome>();
  const load = async (objectKey: string): Promise<AudioLoadOutcome> => {
    const cached = durationCache.get(objectKey);
    if (cached && !cached.ok) {
      return cached;
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await audio.get(objectKey);
    } catch {
      const outcome: AudioDurationOutcome = { ok: false, transient: true };
      durationCache.set(objectKey, outcome);
      return outcome;
    }
    const seconds = bytes ? oggOpusSeconds(bytes) : null;
    if (!(bytes && seconds !== null)) {
      const outcome: AudioDurationOutcome = { ok: false, transient: false };
      durationCache.set(objectKey, outcome);
      return outcome;
    }
    durationCache.set(objectKey, { ok: true, seconds });
    return { bytes, ok: true, seconds };
  };
  return {
    durationOf: async (objectKey: string) => {
      const cached = durationCache.get(objectKey);
      if (cached) {
        return cached;
      }
      const loaded = await load(objectKey);
      return loaded.ok ? { ok: true, seconds: loaded.seconds } : loaded;
    },
    load,
  };
}

type PrepareVerdict = OwnerVoiceRefusalReason | "ready" | "transient";

/** Once the owner already has a usable >=3 s sample for `model`, owner-confirmed clips count from 1.5 s (offered from 1.55 s). */
function ownerClipFloor(
  db: Db,
  model: IdentityModel
): {
  confirmSamples: number;
  confirmSeconds: number;
  offeredSamples: number;
} {
  const owner = readOwnerEvidence(db, model, RECOGNITION.minEvidenceSeconds);
  const hasLong =
    owner?.reference !== undefined &&
    owner.reference.durationSeconds >= RECOGNITION.minEvidenceSeconds &&
    isValidEmbedding(owner.reference.embedding);
  return hasLong
    ? {
        confirmSamples: MIN_OWNER_CONFIRMED_SAMPLES,
        confirmSeconds: RECOGNITION.minTurnSeconds,
        offeredSamples: MIN_OWNER_CONFIRMED_OFFERED_SAMPLES,
      }
    : {
        confirmSamples: MIN_EVIDENCE_SAMPLES,
        confirmSeconds: RECOGNITION.minEvidenceSeconds,
        offeredSamples: MIN_OFFERED_CLIP_SAMPLES,
      };
}

async function prepareCandidate(
  deps: Pick<OwnerVoiceRecoveryDeps, "config" | "db">,
  model: IdentityModel,
  audioCache: CandidateAudioCache,
  item: ValidatedTurn,
  budget: { attempts: number; identityDown: boolean; maxAttempts: number },
  embedSignal: AbortSignal,
  minSeconds: number
): Promise<PrepareVerdict> {
  if (item.hasUsableSample) {
    const duration = await audioCache.durationOf(item.job.objectKey);
    if (!duration.ok) {
      return duration.transient ? "transient" : "no_audio";
    }
    return coversRange(duration.seconds, item.clipped) ? "ready" : "no_audio";
  }
  if (
    embedSignal.aborted ||
    budget.identityDown ||
    budget.attempts >= budget.maxAttempts
  ) {
    return "transient";
  }
  const loaded = await audioCache.load(item.job.objectKey);
  if (!loaded.ok) {
    return loaded.transient ? "transient" : "no_audio";
  }
  if (!coversRange(loaded.seconds, item.clipped)) {
    return "no_audio";
  }
  budget.attempts += 1;
  const embedded = await embedCleanRange(
    deps.config,
    deps.db,
    model,
    item.job,
    loaded.bytes,
    item.clipped,
    embedSignal,
    minSeconds
  );
  if (!embedded.ok) {
    if (embedded.serviceDown) {
      budget.identityDown = true;
    }
    return embedded.transient ? "transient" : embedded.reason;
  }
  rememberPreparedSample(
    model,
    item,
    item.speakerLabel,
    item.clipped,
    embedded.fresh
  );
  return "ready";
}

function toCandidate(item: ValidatedTurn): OwnerVoiceCandidate {
  return {
    day: ownerClock(item.startAt).date,
    end: item.clipped[1],
    jobId: item.jobId,
    start: item.clipped[0],
    turnIndex: item.turnIndex,
    words: item.words,
  };
}

export interface OwnerVoiceRecoveryDeps {
  audio: AudioStore;
  config: OwnerVoiceIdentityConfig;
  db: Db;
  embedBudgetMs?: number;
}

async function resolveCandidates(
  {
    audio,
    config,
    db,
    embedBudgetMs = CANDIDATES_EMBED_BUDGET_MS,
  }: OwnerVoiceRecoveryDeps,
  inputTurns: OwnerVoiceTurnRef[],
  signal: AbortSignal,
  exact: boolean
): Promise<ExactOwnerVoiceCandidates> {
  const model = await readIdentityModel(config, signal);
  if (!model) {
    return { candidates: [], unavailable: [] };
  }
  const union = deduplicateTurns(
    inputTurns,
    exact ? [] : maybeYouTurns(db, model, clock()),
    exact ? MAX_EXACT_TURNS : MAX_INPUT_TURNS
  );
  const floor = ownerClipFloor(db, model);
  const unavailable: UnavailableTurn[] = [];
  const now = clock();
  const validated: ValidatedTurn[] = [];
  for (const ref of union) {
    const check = validateTurnDb(
      db,
      model,
      ref,
      floor.offeredSamples,
      floor.confirmSeconds
    );
    if (check.ok) {
      const ageMs = now.getTime() - check.value.endAt.getTime();
      if (exact || ageMs >= MIN_SEARCHED_TURN_AGE_MS) {
        validated.push(check.value);
      }
    } else if (exact && check.transient !== true) {
      unavailable.push({
        jobId: ref.jobId,
        reason: check.reason,
        turnIndex: ref.turnIndex,
      });
    }
  }
  const eligible = validated
    .map((item) => ({
      ...item,
      conversationGroup:
        holdingConversationForTurn(db, item.jobId, item.startAt) ?? item.jobId,
      length: identitySampleCount(item.clipped[0], item.clipped[1]),
    }))
    .sort(
      (a, b) =>
        b.startAt.getTime() - a.startAt.getTime() ||
        b.length - a.length ||
        a.jobId.localeCompare(b.jobId) ||
        a.turnIndex - b.turnIndex
    );

  const audioCache = createAudioCache(audio);
  const perConversation = new Map<string, number>();
  const picked: OwnerVoiceCandidate[] = [];
  const budget = {
    attempts: 0,
    identityDown: false,
    maxAttempts: exact ? MAX_EXACT_TURNS : MAX_CANDIDATES,
  };
  const deadlineSignal = AbortSignal.timeout(embedBudgetMs);
  const embedSignal = AbortSignal.any([signal, deadlineSignal]);
  for (const item of eligible) {
    if ((!exact && picked.length >= MAX_CANDIDATES) || embedSignal.aborted) {
      break;
    }
    const used = perConversation.get(item.conversationGroup) ?? 0;
    if (!exact && used >= MAX_PER_CONVERSATION) {
      continue;
    }
    const verdict = await prepareCandidate(
      { config, db },
      model,
      audioCache,
      item,
      budget,
      embedSignal,
      floor.confirmSeconds
    );
    if (verdict === "ready") {
      perConversation.set(item.conversationGroup, used + 1);
      picked.push(toCandidate(item));
    } else if (exact && verdict !== "transient") {
      unavailable.push({
        jobId: item.jobId,
        reason: verdict,
        turnIndex: item.turnIndex,
      });
    }
  }
  return { candidates: picked, unavailable };
}

export async function ownerVoiceCandidates(
  deps: OwnerVoiceRecoveryDeps,
  inputTurns: OwnerVoiceTurnRef[],
  signal: AbortSignal
): Promise<OwnerVoiceCandidate[]> {
  return (await resolveCandidates(deps, inputTurns, signal, false)).candidates;
}

export function exactOwnerVoiceCandidates(
  deps: OwnerVoiceRecoveryDeps,
  inputTurns: OwnerVoiceTurnRef[],
  signal: AbortSignal
): Promise<ExactOwnerVoiceCandidates> {
  return resolveCandidates(deps, inputTurns, signal, true);
}

/**
 * The stored audio of one turn that passes the exact lookup's stored rules, with the range to play, worked out here and
 * never by the caller: the block around it may hold other people. Null for any turn that fails them. It never asks the
 * speaker model, so a turn whose embedding failed, which the lookup would not offer, still plays; the confirm checks it.
 */
export async function ownerVoiceClip(
  { audio, config, db }: OwnerVoiceRecoveryDeps,
  ref: OwnerVoiceTurnRef,
  signal: AbortSignal
): Promise<{ ogg: Uint8Array; seconds: number; start: number } | null> {
  const model = await readIdentityModel(config, signal);
  if (!model) {
    return null;
  }
  const floor = ownerClipFloor(db, model);
  const check = validateTurnDb(
    db,
    model,
    ref,
    floor.offeredSamples,
    floor.confirmSeconds
  );
  if (!check.ok) {
    return null;
  }
  const { clipped, job } = check.value;
  const ogg = await audio.get(job.objectKey).catch(() => null);
  if (!ogg || !coversRange(oggOpusSeconds(ogg), clipped)) {
    return null;
  }
  // The samples the speaker model hears, so what the owner plays is what is saved.
  const start = Math.floor(clipped[0] * IDENTITY_SAMPLE_RATE);
  return {
    ogg,
    seconds: identitySampleCount(...clipped) / IDENTITY_SAMPLE_RATE,
    start: start / IDENTITY_SAMPLE_RATE,
  };
}

function commitConfirmedTurn(
  db: Db,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  validated: ValidatedTurn,
  embedRange: [number, number],
  minSeconds: number,
  fresh?: FreshSample
): OwnerVoiceConfirmResult {
  try {
    return inTransaction(db, (tx): OwnerVoiceConfirmResult => {
      const allowed = checkTxEligibility(
        tx,
        ref.jobId,
        ref.turnIndex,
        validated.speakerLabel,
        validated.job
      );
      if (!allowed.ok) {
        throw new RefusedTx(allowed.reason);
      }
      const sample = fresh
        ? replaceTurnSample(tx, {
            ...fresh,
            conversationId:
              holdingConversationForTurn(tx, ref.jobId, validated.startAt) ??
              ref.jobId,
            jobId: ref.jobId,
            speakerLabel: validated.speakerLabel,
            turnIndex: ref.turnIndex,
          })
        : usableSampleFor(
            tx,
            model,
            ref,
            validated.speakerLabel,
            validated.parsed,
            embedRange,
            minSeconds
          );
      if (!sample) {
        throw new RefusedTx("identity_unavailable");
      }
      const ownerId = ensureOwnerPerson(tx, allowed.ownerId);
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
  const floor = ownerClipFloor(db, model);
  const check = validateTurnDb(
    db,
    model,
    ref,
    floor.confirmSamples,
    floor.confirmSeconds
  );
  if (!check.ok) {
    return { reason: check.reason, state: "refused" };
  }
  const validated = check.value;
  const embedRange = resolvedEmbedRange(
    validated.clipped,
    ref,
    floor.confirmSamples
  );
  const dbSample = usableSampleFor(
    db,
    model,
    ref,
    validated.speakerLabel,
    validated.parsed,
    embedRange,
    floor.confirmSeconds
  );
  const prepared = dbSample
    ? null
    : readPreparedSample(model, ref, validated.speakerLabel, embedRange);
  const hasSample = dbSample !== null || prepared !== null;
  if (!hasSample && !isBlockKey(validated.job.objectKey)) {
    return { reason: "quiet", state: "refused" };
  }
  if (!hasSample && !switches().transcription) {
    return { reason: "identity_unavailable", state: "refused" };
  }
  const ogg = await audio.get(validated.job.objectKey).catch(() => null);
  if (!ogg || !coversRange(oggOpusSeconds(ogg), embedRange)) {
    return { reason: "no_audio", state: "refused" };
  }

  let fresh: FreshSample | undefined = prepared ?? undefined;
  if (!hasSample) {
    const embedded = await embedCleanRange(
      config,
      db,
      model,
      validated.job,
      ogg,
      embedRange,
      signal,
      floor.confirmSeconds
    );
    if (!embedded.ok) {
      return { reason: embedded.reason, state: "refused" };
    }
    fresh = embedded.fresh;
  }

  const outcome = commitConfirmedTurn(
    db,
    model,
    ref,
    validated,
    embedRange,
    floor.confirmSeconds,
    fresh
  );
  if (outcome.state === "added") {
    dropPreparedSample(model, ref, validated.speakerLabel, embedRange);
    queue.invalidateStale?.();
    speakerUpkeep.soon();
  }
  return outcome;
}
