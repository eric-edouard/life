import { readAppended } from "../core/files";
import { isEndingCheck } from "../records/fact-check";
import { type Link, LinkBatch } from "../records/link";
import { LINKS, readFactCheckAnswers, readFactChecks } from "./memory-files";

// The read boundary for links. A move changes the schedule. A terminal link closes its step
// probably until his word, and only those terminal links can produce an ending check.
type LinkEvidence = Link & { at: string; judgedAt: string };

export const readBatches = () =>
  readAppended(
    LINKS,
    LinkBatch,
    (last?: LinkBatch[]) => [...(last ?? [])],
    (all, b) => {
      all.push(b);
    }
  );

/** Resolve re-read steps before comparing outcomes, so a successor's new move supersedes the old ending. */
function* currentLinks(
  batches: LinkBatch[],
  isCurrent: (id: string) => boolean,
  atOf: ReadonlyMap<string, string>,
  reopenedAt: ReadonlyMap<string, string>,
  refused: Pick<ReadonlySet<string>, "has">,
  successors: ReadonlyMap<string, readonly string[]>
) {
  const reopened = (ref: string, at: string) =>
    Date.parse(reopenedAt.get(ref) ?? "") >= Date.parse(at);
  for (const { at: judgedAt, links } of batches) {
    for (const link of links) {
      const at = atOf.get(link.later);
      if (!(at && isCurrent(link.later)) || reopened(link.earlier, at)) {
        continue;
      }
      const blocked = (ref: string) =>
        link.relation !== "moved" && refused.has(ref);
      if (blocked(link.earlier)) {
        continue;
      }
      for (const ref of successors.get(link.earlier) ?? [link.earlier]) {
        if (isCurrent(ref) && !blocked(ref) && !reopened(ref, at)) {
          yield { ...link, at, earlier: ref, judgedAt };
        }
      }
    }
  }
}

/** A move supersedes earlier evidence. After the latest move, the first accepted ending stands. */
export function endingsOf(
  batches: LinkBatch[],
  isCurrent: (id: string) => boolean,
  atOf: ReadonlyMap<string, string>,
  reopenedAt: ReadonlyMap<string, string> = new Map(),
  refused: Pick<ReadonlySet<string>, "has"> = new Set(),
  successors: ReadonlyMap<string, readonly string[]> = new Map()
) {
  const moves = new Map<string, LinkEvidence>();
  const terminal: LinkEvidence[] = [];
  for (const link of currentLinks(
    batches,
    isCurrent,
    atOf,
    reopenedAt,
    refused,
    successors
  )) {
    if (link.relation === "moved") {
      const previous = moves.get(link.earlier);
      if (!previous || Date.parse(previous.at) < Date.parse(link.at)) {
        moves.set(link.earlier, link);
      }
    } else {
      terminal.push(link);
    }
  }
  const linkEndings = new Map<string, LinkEvidence>();
  for (const link of terminal) {
    const move = moves.get(link.earlier);
    if (
      !linkEndings.has(link.earlier) &&
      (!move || Date.parse(link.at) > Date.parse(move.at))
    ) {
      linkEndings.set(link.earlier, link);
    }
  }
  return { linkEndings, moves };
}

/** His rejection of an ending keeps the step open even if another record seems to end it. */
export function endingsRead(
  current: ReadonlySet<string>,
  atOf: ReadonlyMap<string, string>,
  reopenedAt: ReadonlyMap<string, string>,
  successors: ReadonlyMap<string, readonly string[]> = new Map()
) {
  const answers = readFactCheckAnswers();
  const refusedAt = new Map<string, string>();
  for (const check of readFactChecks().filter(isEndingCheck)) {
    const answer = answers.get(check.ref);
    if (answer?.answer === "false") {
      for (const ref of [check.ref, ...(successors.get(check.ref) ?? [])]) {
        if ((refusedAt.get(ref) ?? "") < answer.at) {
          refusedAt.set(ref, answer.at);
        }
      }
    }
  }
  return {
    ...endingsOf(
      readBatches(),
      (id) => current.has(id),
      atOf,
      reopenedAt,
      refusedAt,
      successors
    ),
    refusedAt,
  };
}
