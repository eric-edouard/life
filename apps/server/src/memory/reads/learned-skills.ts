import { existsSync } from "node:fs";

import { rowsOf } from "../../core/jsonl";
import type {
  LearnedSkillEvent,
  LearnedSkillScope,
} from "../../records/learned-skill";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  mergeNonWeakeningSkillScope,
  normalizeSkillScope,
} from "../../records/learned-skill";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone } from "../corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../corrections/hidden-sources";
import { readAppendedList } from "../store/appended-reads";
import { LEARNED_SKILLS } from "../store/memory-paths";
import {
  hasAnyDeletions,
  resolveSkillEvidenceBatch,
  sourceChannelOfSkillRef,
} from "./skill-evidence";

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

const isOwnerLockedSkill = (skill: ProjectedLearnedSkill): boolean =>
  skill.ownerEdited ||
  skill.status === "disabled" ||
  skill.status === "removed";

const applyLearnedEvent = (
  existing: ProjectedLearnedSkill | undefined,
  event: Extract<LearnedSkillEvent, { kind: "learned" }>
): ProjectedLearnedSkill | undefined => {
  // Owner edits, disables, and removals are never overwritten or resurrected by model regeneration.
  if (existing && isOwnerLockedSkill(existing)) {
    return existing;
  }
  // A retired skill stays retired unless newer evidence supersedes it after the retirement instant.
  if (
    existing?.status === "retired" &&
    existing.retiredAt !== undefined &&
    Date.parse(event.at) <= Date.parse(existing.retiredAt)
  ) {
    return existing;
  }
  const mergedScope = existing
    ? mergeNonWeakeningSkillScope(existing.scope, event.scope)
    : { ok: true as const, scope: normalizeSkillScope(event.scope) };
  if (!mergedScope.ok) {
    return existing;
  }
  return {
    at: event.at,
    description: event.description,
    id: event.id,
    ownerEdited: false,
    reason: event.reason,
    refs: [...new Set([...(existing?.refs ?? []), ...event.refs])],
    scope: mergedScope.scope,
    sources: [
      ...new Set([...(existing?.sources ?? []), ...(event.sources ?? [])]),
    ],
    status: "active",
    text: event.text,
  };
};

const applySkillEvent = (
  existing: ProjectedLearnedSkill | undefined,
  event: LearnedSkillEvent
): ProjectedLearnedSkill | undefined => {
  if (event.kind === "learned") {
    return applyLearnedEvent(existing, event);
  }
  if (!existing) {
    return undefined;
  }
  switch (event.kind) {
    case "edited":
      return {
        ...existing,
        at: event.at,
        description: event.description,
        ownerEdited: true,
        reason: event.reason ?? existing.reason,
        scope: event.scope ?? existing.scope,
        text: event.text,
      };
    case "disabled":
      return { ...existing, at: event.at, status: "disabled" };
    case "enabled":
      return {
        ...existing,
        at: event.at,
        retiredAt: undefined,
        status: "active",
      };
    case "removed":
      return { ...existing, at: event.at, status: "removed" };
    case "retired":
      // Never let a model retirement overwrite an owner-edited, disabled, or removed skill.
      return isOwnerLockedSkill(existing)
        ? existing
        : {
            ...existing,
            at: event.at,
            reason: event.reason,
            retiredAt: event.at,
            status: "retired",
          };
    default:
      return existing;
  }
};

/** Pure projection of append-only `LearnedSkillEvent` rows into current per-id skill state. */
export function projectLearnedSkills(
  events: readonly LearnedSkillEvent[]
): ProjectedLearnedSkill[] {
  const byId = new Map<string, ProjectedLearnedSkill>();
  for (const event of events) {
    const next = applySkillEvent(byId.get(event.id), event);
    if (next) {
      byId.set(event.id, next);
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
