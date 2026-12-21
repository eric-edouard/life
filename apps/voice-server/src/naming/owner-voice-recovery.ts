// Owner-voice recovery: pick clean, playable candidate turns from refused wakes and recent "Maybe you" voices,
// prepare missing embeddings in memory under a shared deadline without touching SQLite, and confirm one turn
// through the same validation before writing the owner's per-turn answer and evidence.

import { clock, DAY } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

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
  identitySampleCount,
  MIN_EVIDENCE_SAMPLES,
  MIN_OFFERED_CLIP_SAMPLES,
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
  type FreshSample,
  type OwnerVoiceRefusalReason,
  type OwnerVoiceTurnRef,
  type OwnerVoiceWord,
  readPreparedSample,
  rememberPreparedSample,
  resolvedEmbedRange,
  usableSampleFor,
  type ValidatedTurn,
  validateTurnDb,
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

export interface ExactOwnerVoiceCandidates {
  candidates: OwnerVoiceCandidate[];
  unavailable: OwnerVoiceTurnRef[];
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

type PrepareVerdict = "ready" | "transient" | "unavailable";

async function prepareCandidate(
  deps: Pick<OwnerVoiceRecoveryDeps, "config" | "db">,
  vouched: () => Date,
  model: IdentityModel,
  audioCache: CandidateAudioCache,
  item: ValidatedTurn,
  budget: { attempts: number; identityDown: boolean; maxAttempts: number },
  embedSignal: AbortSignal
): Promise<PrepareVerdict> {
  if (item.hasUsableSample) {
    const duration = await audioCache.durationOf(item.job.objectKey);
    if (!duration.ok) {
      return duration.transient ? "transient" : "unavailable";
    }
    return coversRange(duration.seconds, item.clipped)
      ? "ready"
      : "unavailable";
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
    return loaded.transient ? "transient" : "unavailable";
  }
  if (!coversRange(loaded.seconds, item.clipped)) {
    return "unavailable";
  }
  budget.attempts += 1;
  const embedded = await embedCleanRange(
    deps.config,
    deps.db,
    vouched,
    model,
    item.job,
    loaded.bytes,
    item.clipped,
    embedSignal
  );
  if (!embedded.ok) {
    if (embedded.serviceDown) {
      budget.identityDown = true;
    }
    return embedded.transient ? "transient" : "unavailable";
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
  mac: Pick<MacSocket, "vouchedThrough">;
}

async function resolveCandidates(
  {
    audio,
    config,
    db,
    embedBudgetMs = CANDIDATES_EMBED_BUDGET_MS,
    mac,
  }: OwnerVoiceRecoveryDeps,
  inputTurns: OwnerVoiceTurnRef[],
  signal: AbortSignal,
  exact: boolean
): Promise<ExactOwnerVoiceCandidates> {
  const model = await readIdentityModel(config, signal);
  if (!model) {
    return { candidates: [], unavailable: [] };
  }
  const vouched = () => mac.vouchedThrough();
  const union = deduplicateTurns(
    inputTurns,
    exact ? [] : maybeYouTurns(db, model, clock()),
    exact ? MAX_EXACT_TURNS : MAX_INPUT_TURNS
  );
  const unavailable: OwnerVoiceTurnRef[] = [];
  const validated: ValidatedTurn[] = [];
  for (const ref of union) {
    const check = validateTurnDb(
      db,
      vouched,
      model,
      ref,
      MIN_OFFERED_CLIP_SAMPLES
    );
    if (check.ok) {
      validated.push(check.value);
    } else if (exact && check.transient !== true) {
      unavailable.push({ jobId: ref.jobId, turnIndex: ref.turnIndex });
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
      vouched,
      model,
      audioCache,
      item,
      budget,
      embedSignal
    );
    if (verdict === "ready") {
      perConversation.set(item.conversationGroup, used + 1);
      picked.push(toCandidate(item));
    } else if (exact && verdict === "unavailable") {
      unavailable.push({ jobId: item.jobId, turnIndex: item.turnIndex });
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

function commitConfirmedTurn(
  db: Db,
  vouched: () => Date,
  model: IdentityModel,
  ref: OwnerVoiceTurnRef,
  validated: ValidatedTurn,
  embedRange: [number, number],
  fresh?: FreshSample
): OwnerVoiceConfirmResult {
  try {
    return inTransaction(db, (tx): OwnerVoiceConfirmResult => {
      const allowed = checkTxEligibility(
        tx,
        vouched,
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
            embedRange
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
  const check = validateTurnDb(db, vouched, model, ref, MIN_EVIDENCE_SAMPLES);
  if (!check.ok) {
    return { reason: check.reason, state: "refused" };
  }
  const validated = check.value;
  const embedRange = resolvedEmbedRange(validated.clipped, ref);
  const dbSample = usableSampleFor(
    db,
    model,
    ref,
    validated.speakerLabel,
    validated.parsed,
    embedRange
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
      vouched,
      model,
      validated.job,
      ogg,
      embedRange,
      signal
    );
    if (!embedded.ok) {
      return { reason: embedded.reason, state: "refused" };
    }
    fresh = embedded.fresh;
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
    dropPreparedSample(model, ref, validated.speakerLabel, embedRange);
    queue.invalidateStale?.();
    speakerUpkeep.soon();
  }
  return outcome;
}
