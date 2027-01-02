import { existsSync } from "node:fs";

import { parseSourcedRef } from "../../core/source-name";
import type { MatterNow, RawRef } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { messageIdOfMail } from "../../sources/shared/normalize";
import { parseTurnRef } from "../../voice-server/voice-turns";
import type { StoredDraft } from "../asks/draft";
import type { Deletions } from "../corrections/deletions";
import {
  isCut,
  isGone,
  isHiddenUntilRedone,
  isObservationDeleted,
  shownKeyOf,
  sourceRefOf,
} from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import {
  readEpisodeLinesForUnits,
  readObservationsForRefs,
  readRawUnitsByIds,
} from "../index/memory-reads";
import type { AcceptedMatterEvent } from "../matters/matter-events";
import {
  readMatterWithEvents,
  readMergedInto,
} from "../matters/matter-index-reads";
import { readRequestClosureEvents } from "../owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  readSentRefsOf,
} from "../owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  foldSubmittedRequestEvent,
  STEP_DELETED,
} from "../owner-requests/submitted-request-state";
import { lifeRefsOf } from "../refs/refs";
import { runAt } from "../runs/run-ids";
import {
  EPISODES,
  INDEX,
  MATTER_LOG,
  OBSERVATIONS,
  UNITS,
} from "../store/memory-paths";

// Batched read-only provenance expansion (`dec_` -> `matter_` -> `ep_` / `obs_` -> `unit_` / source refs + channels)
// for learned skills and their feedback collector: resolves whether evidence rests on deleted words or hidden sources.

export interface SkillEvidenceInput {
  directDeleted?: boolean;
  refs: readonly string[];
  sources?: readonly string[];
}

export interface ResolvedSkillEvidence {
  deleted: boolean;
  hidden: boolean;
  refs: string[];
  sources: string[];
}

export interface KnownSkillEvidenceStores {
  cards?: ReadonlyMap<string, Omit<SubmittedRequestForOwner, "state">>;
  matters?: ReadonlyMap<
    string,
    { events: readonly AcceptedMatterEvent[]; now: MatterNow }
  >;
}

const TYPED_REF = /^(?:obs|unit|ep|matter|mev|dec|ins|lsk|apt|rem)_/u;
const NON_MEMORY_REF = /^(?:person|project|area):/u;
const MOVE_REF = /^move:([^/]+)\/(.+)$/u;
const NON_TURN_COLON =
  /^(?:area|chat|correction|file|move|msg|name|payment-slip|payments-days|person|project|quiet|screen-words|thread|visual):/u;
const NORMALIZED_TURN_REF = /^[^:\s]+:\d+$/u;

/** Normalizes a raw ref into its canonical deletion/source form without mangling typed Life IDs. */
export function canonicalSkillRefOf(ref: string, channel?: string): string {
  const cleaned = ref.trim().replace(/^life:/u, "");
  if (cleaned === "") {
    return "";
  }
  if (
    cleaned.startsWith("msg:") ||
    cleaned.startsWith("file:") ||
    cleaned.startsWith("chat:") ||
    cleaned.startsWith("correction:") ||
    cleaned.startsWith("move:") ||
    TYPED_REF.test(cleaned) ||
    NON_MEMORY_REF.test(cleaned)
  ) {
    return cleaned;
  }
  return sourceRefOf(channel, cleaned);
}

/** Source channel implied by a ref (`msg:<src>|…`, `chat:<src>|…`, or a voice turn `<job>:<turn>[@<at>]`). */
export function sourceChannelOfSkillRef(ref: string): string | undefined {
  const sourced = parseSourcedRef(ref);
  if ("source" in sourced) {
    return sourced.source;
  }
  if (
    parseTurnRef(ref) !== null ||
    (!NON_TURN_COLON.test(ref) && NORMALIZED_TURN_REF.test(ref))
  ) {
    return "voice";
  }
  return undefined;
}

const isMemoryEvidenceRef = (ref: string): boolean =>
  ref !== "" && !NON_MEMORY_REF.test(ref);

const expandMoveRef = (ref: string): string[] => {
  const match = MOVE_REF.exec(ref);
  if (!match) {
    return [ref];
  }
  const out = [ref];
  if (match[1] !== undefined && match[1] !== "") {
    out.push(match[1]);
  }
  if (match[2] !== undefined && match[2] !== "") {
    out.push(match[2]);
  }
  return out;
};

const draftEvidenceOf = (
  draft: StoredDraft | undefined,
  refs: Set<string>,
  sources: Set<string>
): void => {
  if (!draft) {
    return;
  }
  if (draft.channel !== undefined && draft.channel !== "") {
    sources.add(draft.channel);
  }
  for (const raw of [
    draft.onMessage,
    draft.replacesMessage,
    draft.forwards?.message,
    ...(draft.recent ?? []).map((r) => r.id),
  ]) {
    if (raw === undefined || raw === "") {
      continue;
    }
    const canonical = canonicalSkillRefOf(raw, draft.channel);
    if (isMemoryEvidenceRef(canonical)) {
      refs.add(canonical);
    }
  }
};

/** Direct evidence refs and sources carried by a submitted request card. */
function cardDirectEvidenceOf(card: Omit<SubmittedRequestForOwner, "state">): {
  deleted: boolean;
  refs: string[];
  sources: string[];
} {
  const refs = new Set<string>([card.id]);
  const sources = new Set<string>();
  for (const raw of [
    card.subject,
    card.matter,
    card.revises,
    card.merges,
    card.remainderOf,
    ...lifeRefsOf(card.context),
  ]) {
    if (raw === undefined || raw === "") {
      continue;
    }
    for (const part of expandMoveRef(canonicalSkillRefOf(raw))) {
      if (isMemoryEvidenceRef(part)) {
        refs.add(part);
      }
    }
  }
  draftEvidenceOf(card.draft, refs, sources);
  draftEvidenceOf(card.agentDraft, refs, sources);
  // What went is his message now: deleting it there takes what was learned from its card.
  for (const ref of readSentRefsOf(card).refs) {
    refs.add(ref);
  }
  for (const ref of refs) {
    const channel = sourceChannelOfSkillRef(ref);
    if (channel !== undefined) {
      sources.add(channel);
    }
  }
  return {
    deleted: card.withdrawn?.why === STEP_DELETED,
    refs: [...refs],
    sources: [...sources],
  };
}

const rawRefEvidenceOf = (
  list: readonly RawRef[],
  refs: Set<string>,
  sources: Set<string>
): void => {
  for (const item of list) {
    if (item.channel !== undefined && item.channel !== "") {
      sources.add(item.channel);
    }
    const canonical = canonicalSkillRefOf(item.ref, item.channel);
    if (isMemoryEvidenceRef(canonical)) {
      refs.add(canonical);
    }
  }
};

/** Direct evidence refs and sources carried by a matter and its selected event IDs. */
function matterDirectEvidenceOf(
  m: MatterNow,
  eventIds: readonly string[] = []
): { refs: string[]; sources: string[] } {
  const refs = new Set<string>([m.id, ...eventIds]);
  const sources = new Set<string>();
  rawRefEvidenceOf(sourcesOfMatter(m), refs, sources);
  for (const step of m.steps) {
    rawRefEvidenceOf(step.refs, refs, sources);
  }
  rawRefEvidenceOf(m.closed?.refs ?? m.closingRefs ?? [], refs, sources);
  for (const writer of m.writers ?? []) {
    if (writer.source !== undefined) {
      sources.add(writer.source);
    }
  }
  for (const ref of refs) {
    const channel = sourceChannelOfSkillRef(ref);
    if (channel !== undefined) {
      sources.add(channel);
    }
  }
  return { refs: [...refs], sources: [...sources] };
}

export const hasAnyDeletions = (d: Deletions): boolean =>
  d.refs.size > 0 ||
  d.cuts.size > 0 ||
  d.oldHashes.size > 0 ||
  d.hidden.size > 0;

interface MutableEvidenceState {
  deleted: boolean;
  refs: Set<string>;
  sources: Set<string>;
}

const collectRefsWithPrefix = (
  states: readonly MutableEvidenceState[],
  prefix: string
): string[] => {
  const out = new Set<string>();
  for (const state of states) {
    for (const ref of state.refs) {
      if (ref.startsWith(prefix)) {
        out.add(ref);
      }
    }
  }
  return [...out];
};

const addAll = (target: Set<string>, items: readonly string[]): void => {
  for (const item of items) {
    target.add(item);
  }
};

const expandCardsInStates = (
  states: readonly MutableEvidenceState[],
  knownCards?: ReadonlyMap<string, Omit<SubmittedRequestForOwner, "state">>
): void => {
  const cardIds = collectRefsWithPrefix(states, "dec_");
  if (cardIds.length === 0) {
    return;
  }
  const cards = new Map(knownCards);
  const missing = cardIds.filter((id) => !cards.has(id));
  if (missing.length > 0 && existsSync(OWNER_REQUESTS)) {
    const { rows } = readRequestClosureEvents(missing, CARD_FOLD);
    for (const row of rows) {
      foldSubmittedRequestEvent(cards, row);
    }
  }
  for (const state of states) {
    for (const ref of [...state.refs]) {
      const card = ref.startsWith("dec_") ? cards.get(ref) : undefined;
      if (!card) {
        continue;
      }
      const direct = cardDirectEvidenceOf(card);
      if (direct.deleted) {
        state.deleted = true;
      }
      addAll(state.refs, direct.refs);
      addAll(state.sources, direct.sources);
    }
  }
};

const applyMatterEvidence = (
  state: MutableEvidenceState,
  matters: ReadonlyMap<
    string,
    { events: readonly AcceptedMatterEvent[]; now: MatterNow }
  >,
  gone: ReadonlySet<string>
): void => {
  for (const ref of [...state.refs]) {
    if (!ref.startsWith("matter_")) {
      continue;
    }
    if (gone.has(ref)) {
      state.deleted = true;
      continue;
    }
    const loaded = matters.get(ref);
    if (!loaded) {
      continue;
    }
    const openedId = loaded.events.find((e) => e.kind === "opened")?.id;
    const direct = matterDirectEvidenceOf(
      loaded.now,
      openedId !== undefined ? [openedId] : []
    );
    addAll(state.refs, direct.refs);
    addAll(state.sources, direct.sources);
  }
};

const expandMattersInStates = (
  states: readonly MutableEvidenceState[],
  deletions: Deletions,
  knownMatters?: ReadonlyMap<
    string,
    { events: readonly AcceptedMatterEvent[]; now: MatterNow }
  >
): void => {
  const matterIds = collectRefsWithPrefix(states, "matter_");
  if (matterIds.length === 0 || !existsSync(MATTER_LOG)) {
    return;
  }
  const matters = new Map(knownMatters);
  const missing = matterIds.filter((id) => !matters.has(id));
  const mergedOf = missing.length > 0 ? readMergedInto(deletions) : undefined;
  const gone = new Set<string>();
  for (const id of missing) {
    const resolvedId = mergedOf ? mergedOf(id) : id;
    const loaded = readMatterWithEvents(resolvedId, deletions);
    if (loaded) {
      matters.set(id, loaded);
    } else if (hasAnyDeletions(deletions)) {
      gone.add(id);
    }
  }
  for (const state of states) {
    applyMatterEvidence(state, matters, gone);
  }
};

const expandEpisodesInStates = (
  states: readonly MutableEvidenceState[],
  deletions: Deletions
): void => {
  const epIds = collectRefsWithPrefix(states, "ep_");
  if (epIds.length === 0 || !(existsSync(EPISODES) || existsSync(INDEX))) {
    return;
  }
  const byId = new Map<string, { run: string; units: Set<string> }>();
  for (const ep of readEpisodeLinesForUnits({ extraIds: epIds, unitIds: [] })) {
    const cur = byId.get(ep.id) ?? { run: ep.madeBy.run, units: new Set() };
    cur.run = ep.madeBy.run;
    for (const unitId of ep.units) {
      cur.units.add(unitId);
    }
    byId.set(ep.id, cur);
  }
  for (const state of states) {
    for (const ref of [...state.refs]) {
      const ep = ref.startsWith("ep_") ? byId.get(ref) : undefined;
      if (!ep) {
        continue;
      }
      if (
        isHiddenUntilRedone(shownKeyOf.episode(ref), runAt(ep.run), deletions)
      ) {
        state.deleted = true;
      }
      for (const unitId of ep.units) {
        state.refs.add(unitId);
      }
    }
  }
};

const expandObservationsInStates = (
  states: readonly MutableEvidenceState[],
  deletions: Deletions
): void => {
  const obsIds = collectRefsWithPrefix(states, "obs_");
  if (obsIds.length === 0 || !(existsSync(OBSERVATIONS) || existsSync(INDEX))) {
    return;
  }
  const byId = new Map(
    readObservationsForRefs({ ids: obsIds, sourceRefs: [], unitIds: [] }).map(
      (obs) => [obs.id, obs] as const
    )
  );
  for (const state of states) {
    for (const ref of [...state.refs]) {
      const obs = ref.startsWith("obs_") ? byId.get(ref) : undefined;
      if (!obs) {
        continue;
      }
      if (isObservationDeleted(obs, deletions)) {
        state.deleted = true;
      }
      const sourceRef = canonicalSkillRefOf(obs.source.ref, obs.source.channel);
      if (isMemoryEvidenceRef(sourceRef)) {
        state.refs.add(sourceRef);
      }
      if (obs.unit !== "") {
        state.refs.add(obs.unit);
      }
      state.sources.add(obs.source.channel);
    }
  }
};

const expandUnitsInStates = (
  states: readonly MutableEvidenceState[],
  deletions: Deletions
): void => {
  const unitIds = collectRefsWithPrefix(states, "unit_");
  if (unitIds.length === 0 || !(existsSync(UNITS) || existsSync(INDEX))) {
    return;
  }
  const byId = new Map(
    readRawUnitsByIds(unitIds).map((unit) => [unit.id, unit] as const)
  );
  for (const state of states) {
    for (const ref of [...state.refs]) {
      const unit = ref.startsWith("unit_") ? byId.get(ref) : undefined;
      if (!unit) {
        continue;
      }
      if (
        isGone(unit.id, deletions) ||
        isCut(unit.id, deletions) ||
        deletions.oldHashes.has(unit.hash)
      ) {
        state.deleted = true;
      }
      state.sources.add(unit.source);
    }
  }
};

/** Whether he deleted or cut `ref`, or, of a Gmail message, the Apple Mail copy it was read as before Gmail's came in. */
const isTaken = (ref: string, d: Deletions): boolean => {
  const mail = ref.startsWith("msg:gmail|")
    ? messageIdOfMail(ref.slice("msg:gmail|".length))
    : undefined;
  return [ref, ...(mail === undefined ? [] : [`msg:mail|mail:${mail}`])].some(
    (r) => isGone(r, d) || isCut(r, d)
  );
};

/**
 * Resolves underlying provenance (`dec_` -> `matter_` -> `ep_` / `obs_` -> `unit_` / source refs + channels) in batched
 * read-only store lookups, returning whether any item rests on deleted/cut/oldHash evidence or a hidden source.
 */
export function resolveSkillEvidenceBatch(
  items: readonly SkillEvidenceInput[],
  deletions: Deletions,
  hiddenSources: readonly string[],
  known?: KnownSkillEvidenceStores
): ResolvedSkillEvidence[] {
  const states: MutableEvidenceState[] = items.map((item) => {
    const refs = new Set<string>();
    for (const raw of item.refs) {
      for (const part of expandMoveRef(canonicalSkillRefOf(raw))) {
        if (isMemoryEvidenceRef(part)) {
          refs.add(part);
        }
      }
    }
    const sources = new Set<string>(
      (item.sources ?? []).filter((s) => s !== "")
    );
    return { deleted: item.directDeleted === true, refs, sources };
  });

  expandCardsInStates(states, known?.cards);
  expandMattersInStates(states, deletions, known?.matters);
  expandEpisodesInStates(states, deletions);
  expandObservationsInStates(states, deletions);
  expandUnitsInStates(states, deletions);

  return states.map((state) => {
    const refs = [...state.refs];
    for (const ref of refs) {
      const channel = sourceChannelOfSkillRef(ref);
      if (channel !== undefined) {
        state.sources.add(channel);
      }
    }
    const sources = [...state.sources];
    const deleted =
      state.deleted || refs.some((ref) => isTaken(ref, deletions));
    const hidden = sources.some((source) =>
      isSourceHidden(source, hiddenSources)
    );
    return { deleted, hidden, refs, sources };
  });
}
