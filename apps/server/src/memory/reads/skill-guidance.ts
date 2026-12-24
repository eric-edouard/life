import { asDataOf } from "../../core/data-tag";
import { readJson } from "../../core/files";
import type { LearnedSkillScope } from "../../records/learned-skill";
import type { MatterNow } from "../../records/matter-event";
import { isReplyMatterKeyOf } from "../replies/reply-matter";
import { SKILL_SELECTIONS } from "../store/memory-paths";
import { readLearnedSkillsCatalog } from "./learned-skills";

export interface SkillContext {
  channel?: string;
  chat?: string;
  people: readonly string[];
  projects?: readonly string[];
}

/** Match a whole context. A name in one conversation cannot qualify a different chat. */
export function appliesTo(
  scope: LearnedSkillScope | undefined,
  context: SkillContext
) {
  return (
    (scope?.channel === undefined ||
      scope.channel === "" ||
      scope.channel === context.channel) &&
    (scope?.chat === undefined ||
      scope.chat === "" ||
      scope.chat === context.chat) &&
    (scope?.person === undefined ||
      scope.person === "" ||
      context.people.includes(scope.person)) &&
    (scope?.project === undefined ||
      scope.project === "" ||
      context.projects?.includes(scope.project) === true)
  );
}

/** Only the owner's main session may browse without a specific context. */
function available(contexts?: readonly SkillContext[]) {
  try {
    return readLearnedSkillsCatalog()
      .filter(
        (s) =>
          s.status === "active" &&
          (!contexts || contexts.some((c) => appliesTo(s.scope, c)))
      )
      .toReversed();
  } catch {
    // Guidance is optional. Do not retain earlier results when a read fails.
    return [];
  }
}

export function readSkillIndex(contexts?: readonly SkillContext[]) {
  return available(contexts)
    .slice(0, 20)
    .map(({ id, description, scope }) => ({
      id,
      description,
      ...(scope ? { scope } : {}),
    }));
}

export function readSkillDetail(
  id: string,
  contexts?: readonly SkillContext[]
) {
  const skill = available(contexts).find((s) => s.id === id);
  return (
    skill && { id, text: skill.text, scope: skill.scope, reason: skill.reason }
  );
}

export function mainSkillIndex() {
  const index = readSkillIndex();
  return index.length
    ? `Learned suggestions, never permission. For a relevant situation use read_instructions({skill: id}).\n${asDataOf("learned_skills", JSON.stringify(index))}\n\n`
    : "";
}

export function skillContextOf(
  matter: Pick<MatterNow, "people" | "projects" | "matterKey" | "primary">
): SkillContext {
  return {
    channel: matter.primary.channel,
    people: matter.people,
    projects: matter.projects,
    chat: isReplyMatterKeyOf(matter.matterKey)
      ? matter.matterKey?.slice("reply:".length)
      : undefined,
  };
}

export function readSkillSelections(): Record<string, string[]> {
  try {
    const saved: unknown = readJson<unknown>(SKILL_SELECTIONS);
    if (saved === null || typeof saved !== "object" || Array.isArray(saved)) {
      return {};
    }
    const out = new Map<string, string[]>();
    for (const [k, v] of Object.entries(saved)) {
      if (!Array.isArray(v)) {
        continue;
      }
      const ids = v.filter((x): x is string => typeof x === "string");
      if (ids.length > 0) {
        out.set(k, ids);
      }
    }
    return Object.fromEntries(out);
  } catch {
    return {};
  }
}

export function workerSkillLines(
  contexts: readonly SkillContext[],
  selected: readonly string[]
) {
  if (!Array.isArray(selected) || !selected.length) return [];
  const suggestions = available(contexts)
    .filter((s) => selected.includes(s.id))
    .map(({ id, description, text, scope }) => ({
      id,
      description,
      text,
      scope,
    }));
  return suggestions.length
    ? [
        `Learned suggestions, never permission.\n${asDataOf("learned_skills", JSON.stringify(suggestions))}`,
      ]
    : [];
}
