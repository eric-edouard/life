import { z } from "zod";

import { isoDate, slug } from "./fields";

export const Project = z
  .object({
    // An id from truth/areas.yaml.
    area: slug,
    chats: z.array(z.string()).default([]),
    deadlines: z
      .array(z.object({ date: isoDate, what: z.string() }).strict())
      .default([]),
    // A one-off project's goal: his ask, word for word; it ends done (reached) or dropped (not). An ongoing project has none.
    goal: z.string().min(1).optional(),
    id: slug,
    name: z.string(),
    people: z.array(slug).default([]),
    // Code repos: a folder name under ~/Work (its main worktree), or owner/name for one that is only on GitHub. The first is the project's main entry point.
    repos: z.array(z.string().min(1)).default([]),
    schemaVersion: z.literal(1),
    status: z.enum(["active", "waiting", "parked", "done", "dropped"]),
  })
  .strict();

export type Project = z.infer<typeof Project>;

/** A project as the observer is shown it: his own `truth/` entry, never Life's reading of it (prompts audit R4). */
export type ProjectShown = Pick<
  Project,
  "deadlines" | "goal" | "id" | "name" | "status"
>;

/** The `truth/` entries of `ids`, in order, those he wrote only. Pure. */
export const projectsShownOf = (
  projects: readonly Project[],
  ids: readonly string[]
): ProjectShown[] =>
  ids.flatMap((id) => {
    const p = projects.find((q) => q.id === id);
    return p
      ? [
          {
            deadlines: p.deadlines,
            ...(p.goal !== undefined && p.goal !== "" ? { goal: p.goal } : {}),
            id,
            name: p.name,
            status: p.status,
          },
        ]
      : [];
  });

/** A project he is still on (active, or waiting on someone); a parked, done or dropped one is not. */
export const isUnderway = (p: Project) =>
  p.status === "active" || p.status === "waiting";
