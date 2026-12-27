import { existsSync } from "node:fs";

import { rowsOf } from "../../core/jsonl";
import { parseSourcedRef } from "../../core/source-name";
import type {
  LearnedSkillEvent,
  LearnedSkillScope,
} from "../../records/learned-skill";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  mergeNonWeakeningSkillScope,
  normalizeSkillScope,
} from "../../records/learned-skill";
import type { MatterNow, RawRef } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { messageIdOfMail } from "../../sources/shared/normalize";
import { parseTurnRef } from "../../voice-server/voice-turns";
import type { StoredDraft } from "../asks/draft";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import {
  isCut,
  isGone,
  isHiddenUntilRedone,
  isObservationDeleted,
  shownKeyOf,
  sourceRefOf,
} from "../corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../corrections/hidden-sources";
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
  eventIdsOf,
  OWNER_REQUESTS,
} from "../owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  foldSubmittedRequestEvent,
  STEP_DELETED,
} from "../owner-requests/submitted-request-state";
import { lifeRefsOf } from "../refs/refs";
import { runAt } from "../runs/run-ids";
import { readAppendedList } from "../store/appended-reads";
import {
  EPISODES,
  INDEX,
  LEARNED_SKILLS,
  MATTER_LOG,
  OBSERVATIONS,
  UNITS,
} from "../store/memory-paths";
import { SOURCES } from "../units/sources";

// Pure read door for situational learned skills (`memory/learned-skills.jsonl`): projects append-only skill events,
// honors owner edits/disables/removals across regeneration, and excludes deleted or hidden-source evidence at read time.

export interface LearnedSkill {
  description: string;
  id: string;
  reason: string;
  refs: string[];
  text: string;
}

export type LearnedSkillStatus = "active" | "disabled" | "removed" | "retired";

export interface ProjectedLearnedSkill extends LearnedSkill {
  at: string;
  ownerEdited: boolean;
  retiredAt?: string;
  scope?: LearnedSkillScope;
  sources: string[];
  status: LearnedSkillStatus;
}

export interface ReadLearnedSkillsOptions {
  deletions?: Deletions;
  hiddenSources?: readonly string[];
  path?: string;
}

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

/**
 * The messages `card`'s send made, each by the ref a deletion of it records: its receipt read back as its source reads
 * the message (`messageIdOf`; a mail sent from an Apple Mail account is Gmail's copy). `isTraced` is false when one
 * can't be told, so deleting it could not reach what was learned from the card.
 */
export function readSentRefsOf(
  card: Pick<SubmittedRequestForOwner, "draft" | "send">
): { isTraced: boolean; refs: string[] } {
  const channel = card.draft?.channel;
  const source = SOURCES.find((s) => s.name === channel);
  let isTraced = true;
  const refs = (card.send ? eventIdsOf(card.send) : []).map((receipt) => {
    const id =
      source?.send?.messageIdOf?.(card.draft?.chat ?? "", receipt) ?? receipt;
    if (id.startsWith("$") || (source?.kind === "mail" && id === receipt)) {
      isTraced = false;
    }
    const own = SOURCES.find((s) => id.startsWith(`${s.name}:`))?.name;
    return sourceRefOf(own ?? channel, id);
  });
  return { isTraced, refs };
}

/** Direct evidence refs and sources carried by a submitted request card. */
export function cardDirectEvidenceOf(
  card: Omit<SubmittedRequestForOwner, "state">
): { deleted: boolean; refs: string[]; sources: string[] } {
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
export function matterDirectEvidenceOf(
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

const hasAnyDeletions = (d: Deletions): boolean =>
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
      if (!ref.startsWith("dec_")) {
        continue;
      }
      const card = cards.get(ref);
      if (!card) {
        continue;
      }
      const direct = cardDirectEvidenceOf(card);
      if (direct.deleted) {
        state.deleted = true;
      }
      for (const r of direct.refs) {
        state.refs.add(r);
      }
      for (const s of direct.sources) {
        state.sources.add(s);
      }
    }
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
      for (const r of direct.refs) {
        state.refs.add(r);
      }
      for (const s of direct.sources) {
        state.sources.add(s);
      }
    }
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
      if (!ref.startsWith("ep_")) {
        continue;
      }
      const ep = byId.get(ref);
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
      if (!ref.startsWith("obs_")) {
        continue;
      }
      const obs = byId.get(ref);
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
      if (!ref.startsWith("unit_")) {
        continue;
      }
      const unit = byId.get(ref);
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

/** Every source channel named on a skill's provenance, scope, or refs. */
const skillSourcesOf = (
  skill: Pick<ProjectedLearnedSkill, "refs" | "scope" | "sources">
): string[] => {
  const channels = new Set<string>(skill.sources);
  if (skill.scope?.channel !== undefined && skill.scope.channel !== "") {
    channels.add(skill.scope.channel);
  }
  for (const ref of skill.refs) {
    const channel = sourceChannelOfSkillRef(ref);
    if (channel !== undefined) {
      channels.add(channel);
    }
  }
  return [...channels];
};

/** Pure projection of append-only `LearnedSkillEvent` rows into current per-id skill state. */
export function projectLearnedSkills(
  events: readonly LearnedSkillEvent[]
): ProjectedLearnedSkill[] {
  const byId = new Map<string, ProjectedLearnedSkill>();
  for (const event of events) {
    const existing = byId.get(event.id);
    switch (event.kind) {
      case "learned": {
        // Owner edits, disables, and removals are never overwritten or resurrected by model regeneration.
        if (
          existing &&
          (existing.ownerEdited ||
            existing.status === "disabled" ||
            existing.status === "removed")
        ) {
          break;
        }
        // A retired skill stays retired unless newer evidence supersedes it after the retirement instant.
        if (
          existing?.status === "retired" &&
          existing.retiredAt !== undefined &&
          Date.parse(event.at) <= Date.parse(existing.retiredAt)
        ) {
          break;
        }
        const mergedScope = existing
          ? mergeNonWeakeningSkillScope(existing.scope, event.scope)
          : { ok: true as const, scope: normalizeSkillScope(event.scope) };
        if (!mergedScope.ok) {
          break;
        }
        byId.set(event.id, {
          at: event.at,
          description: event.description,
          id: event.id,
          ownerEdited: false,
          reason: event.reason,
          refs: [...new Set([...(existing?.refs ?? []), ...event.refs])],
          scope: mergedScope.scope,
          sources: [
            ...new Set([
              ...(existing?.sources ?? []),
              ...(event.sources ?? []),
            ]),
          ],
          status: "active",
          text: event.text,
        });
        break;
      }
      case "edited": {
        if (!existing) {
          break;
        }
        byId.set(event.id, {
          ...existing,
          at: event.at,
          description: event.description,
          ownerEdited: true,
          reason: event.reason ?? existing.reason,
          scope: event.scope ?? existing.scope,
          text: event.text,
        });
        break;
      }
      case "disabled": {
        if (!existing) {
          break;
        }
        byId.set(event.id, {
          ...existing,
          at: event.at,
          status: "disabled",
        });
        break;
      }
      case "enabled": {
        if (!existing) {
          break;
        }
        byId.set(event.id, {
          ...existing,
          at: event.at,
          retiredAt: undefined,
          status: "active",
        });
        break;
      }
      case "removed": {
        if (!existing) {
          break;
        }
        byId.set(event.id, {
          ...existing,
          at: event.at,
          status: "removed",
        });
        break;
      }
      case "retired": {
        // Never let a model retirement overwrite an owner-edited, disabled, or removed skill.
        if (
          !existing ||
          existing.ownerEdited ||
          existing.status === "disabled" ||
          existing.status === "removed"
        ) {
          break;
        }
        byId.set(event.id, {
          ...existing,
          at: event.at,
          reason: event.reason,
          retiredAt: event.at,
          status: "retired",
        });
        break;
      }
    }
  }
  return [...byId.values()];
}

const readEvents = (path: string): readonly LearnedSkillEvent[] => {
  if (!existsSync(path)) {
    return [];
  }
  return path === LEARNED_SKILLS
    ? readAppendedList(path, LearnedSkillEventSchema)
    : rowsOf(path, LearnedSkillEventSchema);
};

/** Keep a lesson and all its evidence together, even after an edit or dismissal. */
export function readLearnedSkillsCatalog(
  opts: ReadLearnedSkillsOptions = {}
): ProjectedLearnedSkill[] {
  const deletions = opts.deletions ?? deletionsNow();
  const hidden = opts.hiddenSources ?? hiddenSourcesNow();
  const direct = projectLearnedSkills(
    readEvents(opts.path ?? LEARNED_SKILLS)
  ).filter(
    (skill) =>
      !isGone(skill.id, deletions) &&
      skill.refs.length > 0 &&
      skill.refs.every(
        (ref) => !isGone(ref, deletions) && !isCut(ref, deletions)
      ) &&
      !skillSourcesOf(skill).some((source) => isSourceHidden(source, hidden))
  );
  if (
    direct.length === 0 ||
    (!hasAnyDeletions(deletions) && hidden.length === 0)
  ) {
    return direct;
  }
  const resolved = resolveSkillEvidenceBatch(
    direct.map((skill) => ({
      refs: skill.refs,
      sources: skillSourcesOf(skill),
    })),
    deletions,
    hidden
  );
  return direct.filter((_, i) => {
    const entry = resolved[i];
    return entry !== undefined && !entry.deleted && !entry.hidden;
  });
}

export function readLearnedSkills(
  opts: ReadLearnedSkillsOptions = {}
): LearnedSkill[] {
  return readLearnedSkillsCatalog(opts)
    .filter((skill) => skill.status === "active")
    .map(({ description, id, reason, refs, text }) => ({
      description,
      id,
      reason,
      refs,
      text,
    }));
}
