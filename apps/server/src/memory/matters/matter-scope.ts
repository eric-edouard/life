import { settings } from "../../core/settings";
import { readProjectAreas } from "../identity/read-truth";
import { readMatterById, readMergedInto } from "./matter-index-reads";

// A matter's agent scope: his own areas and projects of `truth/` it falls under, as `agentService.scopes` keys them
// (`area:<id>`, `project:<id>`). His choice for a scope (`selection`) picks what a worker for it starts on; its
// `allowed` instances are the only ones that may see its work. Code holds the second: a turn or a delegated task on an
// instance a scope leaves out is refused, never moved elsewhere.

/** A matter's scope keys, most specific first: its projects, their areas, then its own areas. Pure. */
export const scopeOf = (
  v: { areas?: readonly string[]; projects?: readonly string[] },
  areaOf: (project: string) => string | undefined
) => {
  const projects = v.projects ?? [];
  return [
    ...new Set([
      ...projects.map((p) => `project:${p}`),
      ...projects.flatMap((p) => {
        const area = areaOf(p);
        return area !== undefined && area !== "" ? [`area:${area}`] : [];
      }),
      ...(v.areas ?? []).map((a) => `area:${a}`),
    ]),
  ];
};

/** The scope of a matter whose record can't be read now: it must pass every limit he set (`scopeRecipientsOf`). */
export const UNREADABLE_SCOPE = "matter:unreadable";

/**
 * Matter `id`'s scope keys, read now (a merged matter's are those of the one it went into); none when no scope of his is
 * set or `id` names no matter of the log; `UNREADABLE_SCOPE` while the log can't be read.
 */
export function readScopeOfMatter(id: string | null | undefined) {
  if (
    id === undefined ||
    id === null ||
    id === "" ||
    settings().agentService?.scopes === undefined
  ) {
    return [];
  }
  const m = readMatterById(readMergedInto()(id));
  if (m === null) {
    return [UNREADABLE_SCOPE];
  }
  if (!m) {
    return [];
  }
  const areas = readProjectAreas();
  return scopeOf(m, (p) => areas.get(p));
}

/** The scope keys of project `id`'s own work: the project, then its area; none when no scope of his is set. */
export function readScopeOfProject(id: string) {
  if (settings().agentService?.scopes === undefined) {
    return [];
  }
  const areas = readProjectAreas();
  return scopeOf({ projects: [id] }, (p) => areas.get(p));
}

/** His choice for the first of `scope`'s keys that names one: what a worker for it starts on. */
export const scopeSelectionOf = (scope: readonly string[]) =>
  scope
    .map((k) => settings().agentService?.scopes?.[k]?.selection)
    .find((s) => s !== undefined);

/**
 * The instances every key of `scope` that limits them allows (all must; an unreadable matter's, every limit he set);
 * undefined when none limits them.
 */
export function scopeRecipientsOf(scope: readonly string[]) {
  const scopes = settings().agentService?.scopes ?? {};
  const keys = scope.includes(UNREADABLE_SCOPE) ? Object.keys(scopes) : scope;
  const lists = keys.flatMap((k) => {
    const allowed = scopes[k]?.allowed;
    return allowed !== undefined ? [allowed] : [];
  });
  return lists.length === 0
    ? undefined
    : lists.reduce((a, b) => a.filter((i) => b.includes(i)));
}

/** Why instance `instanceId` may not see the work of `scope`, in words he and the agent read; undefined when it may. */
export function scopeRefusalOf(scope: readonly string[], instanceId: string) {
  const allowed = scopeRecipientsOf(scope);
  return allowed === undefined || allowed.includes(instanceId)
    ? undefined
    : `${instanceId} may not see work in ${scope.join(", ")}: its agent choices allow only ${allowed.join(", ") || "no instance"} (Settings › AI usage › Accounts and models › AI by project)`;
}
