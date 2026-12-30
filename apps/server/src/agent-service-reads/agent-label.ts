import { agentDisplayTitleOf } from "../core/agent-role";
import { sliceWellFormedOf } from "../core/clip-words";
import { localDate } from "../memory/time/zone-store";
import type { AgentRow } from "./agent-service-read";

/** The longest matter title or brief line an agent's label carries, in characters: past it, cut with "…". */
const MATTER_TITLE_MAX = 60;

/** A matter's title on one line, trimmed to `MATTER_TITLE_MAX`; empty for none. Pure. */
export function shortMatterTitleOf(title: string | undefined): string {
  const line = title?.replaceAll(/\s+/g, " ").trim() ?? "";
  return line.length > MATTER_TITLE_MAX
    ? `${sliceWellFormedOf(line, MATTER_TITLE_MAX - 1).trimEnd()}…`
    : line;
}

/** The matter an agent works on and how many others it holds ("Fix the sink +2"); empty for none. Pure. */
export function heldMattersOf(
  matterTitle: string | undefined,
  otherMatters: number
): string {
  const matter = shortMatterTitleOf(matterTitle);
  return matter !== "" && otherMatters > 0
    ? `${matter} +${otherMatters}`
    : matter;
}

/** `label` with the day worker `a` was created, where the owner was then ("· since 28 Dec"); a standing role has no day. */
export const withSinceOf = (
  label: string,
  a: Pick<AgentRow, "created_at" | "role">
): string =>
  a.role === null
    ? `${label} · since ${Temporal.PlainDate.from(localDate(a.created_at)).toLocaleString("en-GB", { day: "numeric", month: "short" })}`
    : label;

/** What agent `a` is called: its name or its role's, else the matter it works on ("+2" for the other matters it holds), else its brief's first line, short, "Worker" for Life's own (`agentDisplayTitleOf`). */
export function agentNameOf(
  a: Pick<AgentRow, "brief" | "name" | "role">,
  matterTitle: string | undefined,
  otherMatters = 0
): string {
  const matter = heldMattersOf(matterTitle, otherMatters);
  const isNamed = Boolean(a.name) || a.role !== null;
  if (isNamed) {
    return agentDisplayTitleOf(a);
  }
  return matter || shortMatterTitleOf(agentDisplayTitleOf(a));
}

/** A registered agent as the owner's lists name it, built at each read and never stored: `agentNameOf`, a worker's ending with its day (`withSinceOf`). */
export const agentLabelOf = (
  a: Pick<AgentRow, "brief" | "created_at" | "name" | "role">,
  matterTitle: string | undefined,
  otherMatters: number
): string => withSinceOf(agentNameOf(a, matterTitle, otherMatters), a);
