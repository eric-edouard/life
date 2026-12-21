// Owner-voice recovery: pick clean, playable candidate turns from refused wakes and recent "Maybe you" voices,
// pre-embed missing candidate clips so offered clips already have an exact-bounds vector, and confirm one turn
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
import type { AudioStore, Sample } from "../store/index";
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
  embedCleanRange,
  type FreshSample,
  type OwnerVoiceRefusalReason,
  type OwnerVoiceTurnRef,
  type OwnerVoiceWord,
  rememberSampleBounds,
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

export type OwnerVoiceConfirmResult =
  | { reason: null; state: "added" }
  | { reason: OwnerVoiceRefusalReason; state: "refused" };

const CANDIDATE_WINDOW_DAYS = 30;
const MAX_CANDIDATES = 8;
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

function storePreEmbeddedSample(
  db: Db,
  vouched: () => Date,
  item: ValidatedTurn,
  fresh: FreshSample
): Sample | null {
  return inTransaction(db, (tx) => {
    const allowed = checkTxEligibility(
      tx,
      vouched,
      item.jobId,
      item.turnIndex,
      item.speakerLabel,
      item.job
    );
    if (!allowed.ok) {
      return null;
    }
    const conversationId =
      holdingConversationForTurn(tx, item.jobId, item.startAt) ?? item.jobId;
    return replaceTurnSample(tx, {
      ...fresh,
      conversationId,
      jobId: item.jobId,
      speakerLabel: item.speakerLabel,
      turnIndex: item.turnIndex,
    });
  });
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
  extraTurns: OwnerVoiceTurnRef[]
): OwnerVoiceTurnRef[] {
  const seen = new Set<string>();
  const union: OwnerVoiceTurnRef[] = [];
  for (const ref of [...inputTurns.slice(0, MAX_INPUT_TURNS), ...extraTurns]) {
    const key = `${ref.jobId}:${ref.turnIndex}`;
    if (!seen.has(key)) {
      seen.add(key);
      union.push(ref);
    }
  }
  return union;
}

interface CandidateAudioCache {
  durationOf: (objectKey: string) => Promise<number | null>;
  load: (
    objectKey: string
  ) => Promise<{ bytes: Uint8Array; seconds: number } | null>;
}

function createAudioCache(audio: AudioStore): CandidateAudioCache {
  const durationCache = new Map<string, number | null>();
  const load = async (objectKey: string) => {
    if (durationCache.get(objectKey) === null) {
      return null;
    }
    const bytes = await audio.get(objectKey).catch(() => null);
    const seconds = bytes ? oggOpusSeconds(bytes) : null;
    durationCache.set(objectKey, seconds);
    return bytes && seconds !== null ? { bytes, seconds } : null;
  };
  return {
    durationOf: async (objectKey: string) => {
      const cached = durationCache.get(objectKey);
      return cached !== undefined
        ? cached
        : ((await load(objectKey))?.seconds ?? null);
    },
    load,
  };
}

async function prepareCandidate(
  deps: Pick<OwnerVoiceRecoveryDeps, "config" | "db">,
  vouched: () => Date,
  model: IdentityModel,
  audioCache: CandidateAudioCache,
  item: ValidatedTurn,
  budget: { attempts: number; identityDown: boolean },
  signal: AbortSignal
): Promise<boolean> {
  if (item.hasUsableSample) {
    return coversRange(
      await audioCache.durationOf(item.job.objectKey),
      item.clipped
    );
  }
  if (budget.identityDown || budget.attempts >= MAX_CANDIDATES) {
    return false;
  }
  const loaded = await audioCache.load(item.job.objectKey);
  if (!loaded || !coversRange(loaded.seconds, item.clipped)) {
    return false;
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
    signal
  );
  if (!embedded.ok) {
    if (embedded.serviceDown) {
      budget.identityDown = true;
    }
    return false;
  }
  const stored = storePreEmbeddedSample(deps.db, vouched, item, embedded.fresh);
  if (!stored) {
    return false;
  }
  rememberSampleBounds(stored.id, item.clipped);
  return true;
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
  const union = deduplicateTurns(inputTurns, maybeYouTurns(db, model, clock()));
  const eligible = union
    .flatMap((ref) => {
      const check = validateTurnDb(
        db,
        vouched,
        model,
        ref,
        MIN_OFFERED_CLIP_SAMPLES
      );
      return check.ok ? [check.value] : [];
    })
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
  const budget = { attempts: 0, identityDown: false };
  for (const item of eligible) {
    if (picked.length >= MAX_CANDIDATES) {
      break;
    }
    const used = perConversation.get(item.conversationGroup) ?? 0;
    if (
      used >= MAX_PER_CONVERSATION ||
      !(await prepareCandidate(
        { config, db },
        vouched,
        model,
        audioCache,
        item,
        budget,
        signal
      ))
    ) {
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
  fresh?: FreshSample
): { outcome: OwnerVoiceConfirmResult; storedSampleId: string | null } {
  try {
    return inTransaction(db, (tx) => {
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
      return {
        outcome: { reason: null, state: "added" } as const,
        storedSampleId: fresh ? sample.id : null,
      };
    });
  } catch (error) {
    if (error instanceof RefusedTx) {
      return {
        outcome: { reason: error.reason, state: "refused" },
        storedSampleId: null,
      };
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
  const hasUsableSample =
    usableSampleFor(
      db,
      model,
      ref,
      validated.speakerLabel,
      validated.parsed,
      embedRange
    ) !== null;
  if (!hasUsableSample && !isBlockKey(validated.job.objectKey)) {
    return { reason: "quiet", state: "refused" };
  }
  if (!hasUsableSample && !switches().transcription) {
    return { reason: "identity_unavailable", state: "refused" };
  }
  const ogg = await audio.get(validated.job.objectKey).catch(() => null);
  if (!ogg || !coversRange(oggOpusSeconds(ogg), embedRange)) {
    return { reason: "no_audio", state: "refused" };
  }

  let fresh: FreshSample | undefined;
  if (!hasUsableSample) {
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

  const { outcome, storedSampleId } = commitConfirmedTurn(
    db,
    vouched,
    model,
    ref,
    validated,
    embedRange,
    fresh
  );
  if (outcome.state === "added") {
    if (storedSampleId !== null) {
      rememberSampleBounds(storedSampleId, embedRange);
    }
    queue.invalidateStale?.();
    speakerUpkeep.soon();
  }
  return outcome;
}
