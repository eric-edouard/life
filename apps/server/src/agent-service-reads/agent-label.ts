import { agentDisplayTitleOf } from "../core/agent-role";
import { sliceWellFormedOf } from "../core/clip-words";
import { localDate } from "../memory/time/zone-store";
import type { AgentRow } from "./agent-service-read";

/** The longest matter title an agent's label carries, in characters: past it, cut with "…". */
const MATTER_TITLE_MAX = 60;

/** A matter's title on one line, trimmed to `MATTER_TITLE_MAX`; empty for none. Pure. */
export function shortMatterTitleOf(title: string | undefined): string {
  const line = title?.replaceAll(/\s+/g, " ").trim() ?? "";
  return line.length > MATTER_TITLE_MAX
    ? `${sliceWellFormedOf(line, MATTER_TITLE_MAX - 1).trimEnd()}…`
    : line;
}

/** `label` with the day worker `a` was created, where the owner was then ("· since 28 Dec"); a standing role has no day. */
export const withSinceOf = (
  label: string,
  a: Pick<AgentRow, "created_at" | "role">
): string =>
  a.role === null
    ? `${label} · since ${Temporal.PlainDate.from(localDate(a.created_at)).toLocaleString("en-GB", { day: "numeric", month: "short" })}`
    : label;

/**
 * A registered agent as the owner's lists name it, built at each read and never stored: its name or its role's, else the matter it
 * works on ("+2" for the other matters it holds), else `agentDisplayTitleOf`; a worker's ends with its day (`withSinceOf`).
 */
export function agentLabelOf(
  a: Pick<AgentRow, "brief" | "created_at" | "name" | "role">,
  matterTitle: string | undefined,
  otherMatters: number
): string {
  const matter = shortMatterTitleOf(matterTitle);
  const isNamed = Boolean(a.name) || a.role !== null;
  const base =
    isNamed || matter === ""
      ? agentDisplayTitleOf(a)
      : `${matter}${otherMatters > 0 ? ` +${otherMatters}` : ""}`;
  return withSinceOf(base, a);
}
