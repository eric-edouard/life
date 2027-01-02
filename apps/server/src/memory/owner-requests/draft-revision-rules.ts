import { clipWords } from "../../core/clip-words";
import { AGENT_SERVICE_ID, OWNER_ASKER } from "../../core/life-names";
import { notDone } from "../../core/refused";
import type { StoredDraft } from "../asks/draft";
import { bubblesOf, shownRecipientOf } from "../asks/draft";
import { isRedraftOf } from "./request-submission";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { isOwnerComposedMessage } from "./submitted-request-events";

// Revision target validation, replacement-chain traversal, and owner-shaped draft guards for `draft-contest.ts`.

type Asker = Pick<SubmittedRequestForOwner, "agent" | "asker">;

const sameAsker = (a: Asker, b: Asker) =>
  a.asker === b.asker && a.agent === b.agent;

const REPLACEABLE_OWN_STATES = new Set([
  "held",
  "open",
  "scheduled",
  "waiting",
]);

/** Why a non-draft card replaced by a newer work revision (`revises`) was withdrawn. */
export const REPLACED_WORK_REVISION = "replaced by a newer revision";

/** Why another asker's card gave way to the one he asked Life for: its asker hears it (`isWithdrawnForIt`). */
export const ASKED_LIFE_INSTEAD =
  "he asked Life for a message into its chat instead";

/** Whether an agent's draft is partly his: edited by hand, redrafted on his change, or being changed now. Another message he asks for never takes it away. */
export const isShapedByHim = (
  d: Pick<SubmittedRequestForOwner, "changed" | "handEditedAt" | "revision">
) =>
  d.handEditedAt !== undefined ||
  d.revision !== undefined ||
  isRedraftOf(d.changed);

/** The latest card that replaced `id` (`withdrawn.replacedBy`, `supersededBy`), while the same asker's own: another asker's, his own typed card and a Face ID check are never named. */
function replacedByOf(
  list: readonly SubmittedRequestForOwner[],
  id: string
): SubmittedRequestForOwner | undefined {
  const byId = new Map(list.map((x) => [x.id, x]));
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const nextId = cur.withdrawn?.replacedBy ?? cur.supersededBy;
    if (nextId === undefined || nextId === "") {
      break;
    }
    const next = byId.get(nextId);
    if (
      !next ||
      !sameAsker(next, cur) ||
      isOwnerComposedMessage(next) ||
      next.options.some((o) => o.verifiesOwner === true)
    ) {
      break;
    }
    cur = next;
  }
  return cur && cur.id !== id ? cur : undefined;
}

const isWorkRevisionTarget = (d: SubmittedRequestForOwner): boolean =>
  d.state === "open" &&
  (d.draft === undefined ||
    ((d.reviewFiles?.length ?? 0) > 0 && d.handEditedAt === undefined)) &&
  !d.options.some(
    (o) =>
      o.pays === true ||
      o.purchaseReport !== undefined ||
      o.signsIn === true ||
      o.runsAdmin === true
  );

function throwUnrevisableCard(
  list: readonly SubmittedRequestForOwner[],
  d: SubmittedRequestForOwner | undefined,
  id: string,
  asker: Asker
): never {
  if (d && sameAsker(d, asker) && d.state !== "open") {
    const latest = replacedByOf(list, id);
    if (latest) {
      throw notDone(
        `${id} was replaced by ${latest.id} (${latest.state === "open" ? "still open" : `now ${latest.state}`}); read ${latest.id} before revising or asking a new card without \`revises\`.`
      );
    }
    throw notDone(
      `${id} is ${d.state}, no longer open; ask a new card without \`revises\` if still needed.`
    );
  }
  throw notDone(
    `${id} is no open card of yours he asked to change; read it again.`
  );
}

/**
 * The card a revision (`revises`) by `asker` takes the place of:
 * - For a draft card: its own open card he asked to change (`revision`, with `changed: ["edit:words"]`).
 * - For a non-draft card (e.g., work-inspection approval when deliverable changes): its own open card (never Face ID,
 *   sign-in or admin) with non-empty `changed`, replacing the previous decision atomically.
 * The agent service's `claim` checks assignment ownership (`isMine`). Throws otherwise.
 */
export function revisedOf(
  list: SubmittedRequestForOwner[],
  id: string,
  changed: readonly string[] | undefined,
  asker: Asker
) {
  const d = list.find((x) => x.id === id);
  const isOwn =
    asker.asker === AGENT_SERVICE_ID
      ? d?.asker === AGENT_SERVICE_ID
      : d !== undefined && sameAsker(d, asker);
  // His Send can land between his "Change something…" and this revision: say so, so his change is never lost unsaid.
  if (d && isOwn && d.revision && d.state === "answered") {
    throw notDone(
      `he already answered ${id} before your revision came; tell him his change wasn't made.`
    );
  }
  if (d?.options.some((o) => o.verifiesOwner === true) === true) {
    throw notDone(`${id} is a Face ID check and cannot be revised.`);
  }
  if (d !== undefined && isOwn && isWorkRevisionTarget(d)) {
    if (changed === undefined || changed.length === 0) {
      throw notDone(
        'a revision says what changed in `changed` (e.g. `["condition"]`, `["option"]`, or `["edit:words"]`).'
      );
    }
    return d;
  }
  if (!(d && isOwn && d.state === "open" && d.revision)) {
    throwUnrevisableCard(list, d, id, asker);
  }
  if (changed?.includes("edit:words") !== true) {
    throw notDone('a revision says `changed: ["edit:words"]`.');
  }
  return d;
}

/** Refuses a merge when either the held or waiting card was shaped by the owner (`isShapedByHim`). */
export const refuseShapedMerge = (
  merged:
    | { held: SubmittedRequestForOwner; waiting: SubmittedRequestForOwner }
    | undefined
) => {
  if (!merged) {
    return;
  }
  const shaped = isShapedByHim(merged.held)
    ? merged.held
    : isShapedByHim(merged.waiting)
      ? merged.waiting
      : undefined;
  if (shaped) {
    throw notDone(
      `${shaped.id} was edited or shaped by him; read it again and never merge over his words.`
    );
  }
};

/** The main session's own card `id` that its ask `revises`, whatever he said of it; throws, saying what to do next, when it can't be replaced. */
export function ownRevisedOf(list: SubmittedRequestForOwner[], id: string) {
  const d = list.find((x) => x.id === id);
  if (
    d?.asker !== OWNER_ASKER ||
    d.agent !== undefined ||
    isOwnerComposedMessage(d)
  ) {
    throw notDone(
      `${id} is no card of yours; ask without \`revises\`: another asker's draft in that chat gives way to your card.`
    );
  }
  if (d.options.some((o) => o.verifiesOwner === true)) {
    throw notDone(`${id} is a Face ID check and cannot be revised.`);
  }
  if (!REPLACEABLE_OWN_STATES.has(d.state)) {
    const latest = replacedByOf(list, id);
    if (latest && REPLACEABLE_OWN_STATES.has(latest.state)) {
      throw notDone(
        `${id} was replaced by ${latest.id} (${latest.state === "open" ? "still open" : `now ${latest.state}`}); read ${latest.id} and pass \`revises: "${latest.id}"\` or ask a new card without \`revises\`.`
      );
    }
    throw notDone(
      `${id} is ${d.state}, no longer open; ask a new card without \`revises\` if a message is still needed.`
    );
  }
  return d;
}

/** The main session's own card a redraft without `revises` takes the place of: the only one in its chat, if any. */
export function onlyOwnOf(own: SubmittedRequestForOwner[]) {
  const [only] = own;
  if (own.length > 1) {
    throw notDone(
      `you have ${own.length} cards open there (${own.map((d) => d.id).join(", ")}); name the one to replace in \`revises\`.`
    );
  }
  if (only?.handEditedAt !== undefined) {
    throw notDone(
      `he edited ${only.id} by hand; read it, then replace it with \`revises: "${only.id}"\` if he asked for that.`
    );
  }
  return only;
}

/** A draft's first words, else its first file's name or its reaction: how the main session tells two of its cards apart. */
export const firstWordsOf = (d: StoredDraft) =>
  clipWords(
    bubblesOf(d)[0] ?? d.files?.[0]?.name ?? d.reaction ?? shownRecipientOf(d),
    8
  );
