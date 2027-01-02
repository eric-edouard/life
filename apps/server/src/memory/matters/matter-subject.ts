import { DAY } from "../../core/clock";
import type { SourceName } from "../../core/source-name";
import type { MatterNow } from "../../records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import type { Unit } from "../../records/unit";
import { sourceRefOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import type { People } from "../people/read-people";
import { isReplyMatterKeyOf } from "../replies/reply-matter";
import { sourceByName } from "../units/sources";
import type { InstructionSubject } from "./instructions";
import type { MatterBatchItem } from "./matter-candidates";
import { touchOf } from "./matter-candidates";
import { POLICY_LOOKBACK_DAYS } from "./matter-due";
import { isEligibleForMatterReview, isOpenMatter } from "./matter-events";
import { REOPEN_WINDOW_MS } from "./matter-index-reads";

// Pure subject, chat, and candidate-relevance helpers over `MatterNow` (retained after retiring Stage 1 `matter-filter`).

/** Matters one call sees at most: the safety net, not the rule (owner's choice of 3 Dec 2026). */
export const MAX_MATTERS_PER_CALL = 60;
const WORD = /[\p{L}\p{N}]{4,}/gu;
const wordsOf = (text: string) => new Set(text.toLowerCase().match(WORD));
const MARKED_WORDS = 2;

/** Shared subject builder for `MatterNow` (`instructionsOn`): id, people, projects, and channels from sources and watch. */
export const matterSubjectOf = (
  m: Pick<
    MatterNow,
    "id" | "people" | "primary" | "projects" | "sources" | "watch"
  >
): InstructionSubject => ({
  channels: [
    ...new Set([
      ...sourcesOfMatter(m).flatMap((s) =>
        s.channel !== undefined && s.channel !== "" ? [s.channel] : []
      ),
      ...(m.watch?.triggers.flatMap((e) =>
        e.from_me === true && e.chat !== undefined && e.chat !== ""
          ? [e.chat]
          : []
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
  const newest = sources.reduce<SourceWithRef | undefined>(
    (best, s) => (!best || Date.parse(s.at) > Date.parse(best.at) ? s : best),
    undefined
  );
  if (!newest) {
    return undefined;
  }
  const raw = newest.ref.startsWith("msg:") ? newest.ref.slice(4) : newest.ref;
  const bar = raw.indexOf("|");
  const id = bar !== -1 ? raw.slice(bar + 1) : raw;
  const channel =
    newest.channel ?? (bar !== -1 ? raw.slice(0, bar) : undefined);
  const source =
    channel !== undefined && channel !== ""
      ? sourceByName(channel)?.name
      : undefined;
  const people = new Set(matterPeople.map((p) => refOf(p)));
  const unit =
    source !== undefined && source !== ""
      ? (units.find(
          (u) =>
            u.source === source && (u.refs.includes(id) || u.refs.includes(raw))
        ) ??
        units.find(
          (u) =>
            u.source === source && u.people.some((up) => people.has(refOf(up)))
        ))
      : undefined;
  const canonical = sourceRefOf(channel, newest.ref);
  return {
    at: newest.at,
    chat: unit?.key ?? "",
    id,
    people,
    // `sourceRefOf` drops a recorded turn's instant, and `fetch` can't open it without.
    ref: canonical.startsWith("msg:") ? canonical : newest.ref,
    source,
  };
}

/** Current matter's newest source placed among an arrival's already-read units. */
export const matterChatOfNow = (
  m: Pick<MatterNow, "people" | "primary" | "sources">,
  units: readonly Unit[],
  refOf: (ref: string) => string
) => chatOfSources(m.people, sourcesOfMatter(m), units, refOf);

/** Maps an item channel string to a known `SourceName` (or `"memory"` fallback) for `readsOf`. */
export const sourceOfChannel = (channel: string): SourceName =>
  sourceByName(channel)?.name ?? "memory";

/** 14-day bounded policy staleness check: true iff `m` is open, updated within `POLICY_LOOKBACK_DAYS`, and `policyHash` differs. */
export function isPolicyStale(
  m: MatterNow,
  now: Date,
  policyHashFor: (m: MatterNow) => string
): boolean {
  if (!isOpenMatter(m)) {
    return false;
  }
  if (now.getTime() - Date.parse(m.lastEventAt) > POLICY_LOOKBACK_DAYS * DAY) {
    return false;
  }
  return m.policyHash !== policyHashFor(m);
}

/** The matters one call sees, most relevant first, at most `MAX_MATTERS_PER_CALL`. */
export function relevantMattersOf(
  items: readonly MatterBatchItem[],
  all: readonly MatterNow[],
  now: Date
): MatterNow[] {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const itemWords = wordsOf(items.map((i) => i.text).join(" "));
  const sharedWordsOf = (m: MatterNow) =>
    [...wordsOf(`${titleOfMatter(m)} ${m.goal} ${matterKeyOf(m)}`)].filter(
      (w) => itemWords.has(w)
    ).length;
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    const isMarked = m.feedback !== undefined && m.feedback !== null;
    const isShown =
      isEligibleForMatterReview(m) ||
      isMarked ||
      nowMs - Date.parse(m.closed?.at ?? m.lastEventAt) <= REOPEN_WINDOW_MS;
    if (!(isShown && (touch || isMarked))) {
      return [];
    }
    if (touch === "ref") {
      return [{ m, shared: Number.POSITIVE_INFINITY }];
    }
    const shared = sharedWordsOf(m);
    return shared >= (touch ? 1 : MARKED_WORDS) ? [{ m, shared }] : [];
  });
  return ranked
    .toSorted(
      (a, b) =>
        b.shared - a.shared || b.m.lastEventAt.localeCompare(a.m.lastEventAt)
    )
    .slice(0, MAX_MATTERS_PER_CALL)
    .map((x) => x.m);
}

/** Whether everyone who wrote reply matter `m`'s cited messages is someone he knows, his own lines aside; never when one couldn't be read, or none is cited. */
const isReplyFromKnownWriters = (
  m: Pick<MatterNow, "writers">,
  people: Pick<People, "isKnownWriter">
): boolean => {
  const others = (m.writers ?? []).filter((w) => w.by !== OWNER);
  return (
    others.length > 0 &&
    others.every(
      (w) => w.by !== undefined && people.isKnownWriter(w.by, w.source)
    )
  );
};

/**
 * Trust boundary (SECURITY.md, "Agents"; `isOneOfHis`): an inferred Matter may only trigger unattended tool use if it
 * involves someone `isKnownToHim` knows, was opened by his own ask/agent (`origin !== "inferred"`), or has an open
 * step he authored himself (a to-do item or a source authored by `person:me` / `ask_…`). It also decides an agent's
 * power on such a matter (`powerOf`): full when it passes, read-only otherwise.
 * An inferred reply matter passes only by who wrote to him (`isReplyFromKnownWriters`): its steps and the people it names
 * are the model's, and never count.
 * An explicitly authorized wait (`wait_match`) bypasses this check because the owner or an authorized step registered it.
 */
export const isMatterAuthorizedForUnattendedWork = (
  m: Pick<MatterNow, "matterKey" | "origin" | "people" | "steps" | "writers">,
  people: Pick<People, "isKnownToHim" | "isKnownWriter">
): boolean => {
  if (m.origin !== "inferred") {
    return true;
  }
  if (isReplyMatterKeyOf(m.matterKey)) {
    return isReplyFromKnownWriters(m, people);
  }
  return (
    m.people.some((p) => people.isKnownToHim(p)) ||
    m.steps.some(
      (s) =>
        !s.ending &&
        (s.kind === "todo_item" ||
          s.refs.some((r) => r.by === OWNER || r.ref.startsWith("ask_")))
    )
  );
};
