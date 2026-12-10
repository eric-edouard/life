import { SourceName } from "../../core/names";
import { type MatterNow, sourcesOfMatter } from "../../records/matter-event";
import type { Unit } from "../../records/unit";
import type { InstructionSubject } from "../instructions";
import { readUnitsOf } from "../memory-files";
import { localDate } from "../zones";

// Matter subject & chat helpers shared across readers; Stage 1 filter rebuilds on MatterNow in PR 3.

/** Maximum lookback window (in days) for re-evaluating matters on a policyHash change. */
export const POLICY_LOOKBACK_DAYS = 14;

/** Shared subject builder for `MatterNow` (`instructionsOn`): id, people, projects, and channels from sources and watch. */
export const matterSubjectOf = (
  m: Pick<
    MatterNow,
    "id" | "people" | "primary" | "projects" | "sources" | "watch"
  >
): InstructionSubject => ({
  channels: [
    ...new Set([
      ...sourcesOfMatter(m).flatMap((s) => (s.channel ? [s.channel] : [])),
      ...(m.watch?.triggers?.flatMap((e) =>
        e.from_me && e.chat ? [e.chat] : []
      ) ?? []),
    ]),
  ],
  matter: m.id,
  people: m.people,
  projects: m.projects,
});

interface SourceWithRef {
  at: string;
  channel?: string;
  ref: string;
}

function chatOfSources(
  matterPeople: readonly string[],
  sources: readonly SourceWithRef[],
  units: readonly Unit[],
  refOf: (ref: string) => string
) {
  // The newest by time, never by list order: a re-offer's new source may sit anywhere in the list.
  const newest = sources.reduce<SourceWithRef | undefined>(
    (best, s) => (!best || Date.parse(s.at) > Date.parse(best.at) ? s : best),
    undefined
  );
  if (!newest) {
    return;
  }
  const raw = newest.ref.startsWith("msg:") ? newest.ref.slice(4) : newest.ref;
  const bar = raw.indexOf("|");
  const id = bar >= 0 ? raw.slice(bar + 1) : raw;
  const channel = newest.channel ?? (bar >= 0 ? raw.slice(0, bar) : undefined);
  const source = channel ? SourceName.safeParse(channel).data : undefined;
  const people = new Set(matterPeople.map((p) => refOf(p)));
  const unit = source
    ? (units.find(
        (u) =>
          u.source === source && (u.refs.includes(id) || u.refs.includes(raw))
      ) ??
      units.find(
        (u) =>
          u.source === source && u.people.some((up) => people.has(refOf(up)))
      ))
    : undefined;
  return { chat: unit?.key ?? "", id, people, source };
}

/** Current matter's newest source placed among an arrival's already-read units. */
export const matterChatOfNow = (
  m: Pick<MatterNow, "people" | "primary" | "sources">,
  units: readonly Unit[],
  refOf: (ref: string) => string
) => chatOfSources(m.people, sourcesOfMatter(m), units, refOf);

/** Each of `matters`' chat keys for `MatterNow` rows, from the units of each matter's newest source's day. */
export function readChatsOfMatters(
  matters: readonly Pick<MatterNow, "id" | "people" | "primary" | "sources">[],
  refOf: (ref: string) => string = (r) => r
) {
  const items = matters.map((m) => ({
    id: m.id,
    people: m.people,
    sources: sourcesOfMatter(m),
  }));
  const days = items.flatMap((m) =>
    m.sources.length > 0
      ? [
          localDate(
            m.sources
              .map((s) => s.at)
              .toSorted()
              .at(-1) ?? ""
          ),
        ]
      : []
  );
  const units = readUnitsOf([...new Set(days)]);
  return new Map(
    items.flatMap((m) => {
      const chat = chatOfSources(m.people, m.sources, units, refOf)?.chat;
      return chat ? [[m.id, [chat]] as const] : [];
    })
  );
}

/** Maps an item channel string to a known `SourceName` (or `"memory"` fallback) for `readsOf`. */
export const sourceOfChannel = (channel: string): SourceName | "memory" =>
  SourceName.safeParse(channel).data ?? "memory";
