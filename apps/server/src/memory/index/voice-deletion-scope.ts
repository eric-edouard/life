import { MIN } from "../../core/clock";
import type { Episode } from "../../records/episode";
import type { Unit } from "../../records/unit";
import type { Store } from "../../voice-server/voice-store";
import { turnsBetween } from "../../voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone, refKeyOf } from "../corrections/deletions";
import { localDate } from "../time/zone-store";
import { episodeSpanOf } from "../units/episode-span";
import { sourceOf } from "../units/sources";
import { voiceUnitId } from "../units/unit-ids";
import { readEpisodesByIds, readRawUnitsByIds } from "./memory-reads";

interface LoadedVoiceDeletionScope {
  deletedEpisodes: Episode[];
  deletedUnits: Unit[];
  units: Unit[];
  unitsById: ReadonlyMap<string, Unit>;
}

/** Lazy deletion scope over deleted units and deleted episodes resolved by id: never touches disk until queried, needs no turn timestamps, and never scans every file. */
export type VoiceDeletionScope = () => LoadedVoiceDeletionScope;

const EMPTY_LOADED_SCOPE: LoadedVoiceDeletionScope = {
  deletedEpisodes: [],
  deletedUnits: [],
  units: [],
  unitsById: new Map(),
};

const EMPTY_SCOPE: VoiceDeletionScope = () => EMPTY_LOADED_SCOPE;

/** Whether `d` contains any deleted unit or episode that could hide a voice turn by conversation or episode span. */
export function hasVoiceDeletionScope(d: Deletions): boolean {
  for (const ref of d.refs) {
    if (ref.startsWith("unit_") || ref.startsWith("ep_")) {
      return true;
    }
  }
  return false;
}

/**
 * Builds a lazy deletion scope resolved strictly by the deleted `unit_` and `ep_` ids in `d.refs`,
 * loading deleted episodes via `readEpisodesByIds(ids, [])` and only the referenced units via `readRawUnitsByIds`.
 * Works with or without turn timestamps (so timeless `at: null` clips and evidence stay hidden) and never scans every file.
 */
export function voiceDeletionScopeOf(d: Deletions): VoiceDeletionScope {
  const deletedUnitIds: string[] = [];
  const deletedEpisodeIds: string[] = [];
  for (const ref of d.refs) {
    if (ref.startsWith("unit_")) {
      deletedUnitIds.push(ref);
    } else if (ref.startsWith("ep_")) {
      deletedEpisodeIds.push(ref);
    }
  }
  if (deletedUnitIds.length === 0 && deletedEpisodeIds.length === 0) {
    return EMPTY_SCOPE;
  }
  const deletedUnitSet = new Set(deletedUnitIds);
  let loaded: LoadedVoiceDeletionScope | undefined;
  return () => {
    if (loaded !== undefined) {
      return loaded;
    }
    const deletedEpisodes =
      deletedEpisodeIds.length > 0
        ? readEpisodesByIds(deletedEpisodeIds, [])
        : [];
    const unitIds = [
      ...new Set([
        ...deletedUnitIds,
        ...deletedEpisodes.flatMap((ep) => ep.units),
      ]),
    ];
    const units = unitIds.length > 0 ? readRawUnitsByIds(unitIds) : [];
    const deletedUnits = units.filter((u) => deletedUnitSet.has(u.id));
    const unitsById = new Map(units.map((u) => [u.id, u]));
    loaded = { deletedEpisodes, deletedUnits, units, unitsById };
    return loaded;
  };
}

const unitMatchesTurn = (
  u: Unit,
  conversationId: string | undefined,
  at: string | null | undefined,
  turnRef: string | undefined
): boolean => {
  if (turnRef !== undefined && u.refs.some((r) => refKeyOf(r) === turnRef)) {
    return true;
  }
  if (
    sourceOf(u.source).kind === "voice" &&
    conversationId !== undefined &&
    u.key === conversationId
  ) {
    return at === undefined || at === null || at === ""
      ? true
      : u.start <= at && at <= u.end;
  }
  return false;
};

export interface VoiceTurnTarget {
  /** Keep word-level cuts on the turn itself (`fetch` blanks them in place); whole-turn, unit and episode deletions still hide it. */
  allowCuts?: boolean;
  at?: string | null;
  conversationId?: string;
  jobId?: string;
  turnIndex?: number;
}

const directVoiceDeletionOf = (target: VoiceTurnTarget, d: Deletions) => {
  const turnRef =
    target.jobId !== undefined && target.turnIndex !== undefined
      ? `${target.jobId}:${target.turnIndex}`
      : undefined;
  const dayUnit =
    target.conversationId !== undefined &&
    target.conversationId !== "" &&
    target.at !== undefined &&
    target.at !== null &&
    target.at !== ""
      ? voiceUnitId(target.conversationId, localDate(target.at))
      : undefined;
  const isDeleted =
    (turnRef !== undefined &&
      (isGone(turnRef, d) ||
        (target.allowCuts !== true && isCut(turnRef, d)))) ||
    (dayUnit !== undefined && isGone(dayUnit, d));
  return { dayUnit, isDeleted, turnRef };
};

const turnUnitIdsOf = (
  dayUnit: string | undefined,
  units: ReturnType<VoiceDeletionScope>["units"],
  target: VoiceTurnTarget,
  turnRef: string | undefined
): Set<string> => {
  const turnUnits = new Set<string>();
  if (dayUnit !== undefined) {
    turnUnits.add(dayUnit);
  }
  for (const u of units) {
    if (unitMatchesTurn(u, target.conversationId, target.at, turnRef)) {
      turnUnits.add(u.id);
    }
  }
  return turnUnits;
};

const episodeCoversTurnAt = (
  ep: ReturnType<VoiceDeletionScope>["deletedEpisodes"][number],
  turnUnits: ReadonlySet<string>,
  atMs: number,
  unitsById: ReturnType<VoiceDeletionScope>["unitsById"]
): boolean => {
  if (!ep.units.some((uId) => turnUnits.has(uId))) {
    return false;
  }
  if (
    ep.start?.includes(" ") === true &&
    ep.end?.includes(" ") === true &&
    Number.isFinite(atMs)
  ) {
    const { from, to } = episodeSpanOf(ep, unitsById);
    if (from !== undefined && from !== "" && to !== undefined && to !== "") {
      const startMs = Date.parse(from);
      const endMs = Date.parse(to);
      return startMs <= atMs && atMs < endMs + MIN;
    }
  }
  return true;
};

/**
 * Whether a voice turn (a clip or its `before` turn) is hidden by any deletion in `d`:
 * direct turn deletion/cut (`jobId:turnIndex`), conversation-day unit deletion, frozen chapter unit deletion, or
 * episode deletion.
 */
export function isVoiceTurnDeleted(
  target: VoiceTurnTarget,
  d: Deletions = deletionsNow(),
  scope?: VoiceDeletionScope
): boolean {
  const { dayUnit, isDeleted, turnRef } = directVoiceDeletionOf(target, d);
  if (isDeleted) {
    return true;
  }
  const resolved = (scope ?? voiceDeletionScopeOf(d))();
  if (
    resolved.deletedUnits.some((u) =>
      unitMatchesTurn(u, target.conversationId, target.at, turnRef)
    )
  ) {
    return true;
  }
  if (resolved.deletedEpisodes.length === 0) {
    return false;
  }
  const turnUnits = turnUnitIdsOf(dayUnit, resolved.units, target, turnRef);
  if (turnUnits.size === 0) {
    return false;
  }
  const atMs =
    target.at !== undefined && target.at !== null && target.at !== ""
      ? Date.parse(target.at)
      : Number.NaN;
  return resolved.deletedEpisodes.some((ep) =>
    episodeCoversTurnAt(ep, turnUnits, atMs, resolved.unitsById)
  );
}

/**
 * Whether recorded conversation `conv` has nothing visible left after deletions `d`:
 * directly deleted (`conv.id`), every stored turn (or every turn of `personIds`, when given) deleted by
 * `isVoiceTurnDeleted`, or (when it has no turns yet) its conversation-day or chapter unit/episode is deleted.
 */
export function isVoiceConversationDeleted(
  store: Store,
  conv: { id: string; personIds?: readonly string[]; startedAt?: string },
  d: Deletions = deletionsNow(),
  scope?: VoiceDeletionScope
): boolean {
  if (isGone(conv.id, d)) {
    return true;
  }
  if (d.refs.size === 0) {
    return false;
  }
  const resolvedScope = scope ?? voiceDeletionScopeOf(d);
  const allTurns = turnsBetween(
    store,
    conv.id,
    undefined,
    undefined,
    new Map()
  );
  const { personIds } = conv;
  const turns =
    personIds !== undefined && personIds.length > 0
      ? allTurns.filter(
          (t) => t.personId !== null && personIds.includes(t.personId)
        )
      : allTurns;
  if (turns.length === 0) {
    return (
      isVoiceTurnDeleted(
        { allowCuts: true, at: conv.startedAt, conversationId: conv.id },
        d,
        resolvedScope
      ) ||
      isVoiceTurnDeleted(
        { allowCuts: true, conversationId: conv.id },
        d,
        resolvedScope
      )
    );
  }
  return turns.every((t) =>
    isVoiceTurnDeleted(
      {
        allowCuts: true,
        at: t.at,
        conversationId: conv.id,
        jobId: t.jobId,
        turnIndex: t.turnIndex,
      },
      d,
      resolvedScope
    )
  );
}
