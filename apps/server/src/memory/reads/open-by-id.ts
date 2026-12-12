import { redact } from "../../core/redact";
import { OWNER } from "../identity/read-truth";
import { noAskPageOf } from "../owner-requests/owner-request-pages";
import { readPaymentSlip } from "../owner-requests/payment-slip";
import type { Ref } from "../refs/refs";
import { parseRef } from "../refs/refs";
import { episodeLine } from "../search/index-rows";
import type { Within } from "../units/recording-cut";
import { WITHIN_REFUSED } from "../units/recording-cut";
import { asData } from "../units/unit-lines";
import { textOf } from "../units/units";
import type { Hit } from "./find-refs";
import { findRef, readsOnce } from "./find-refs";
import { readMatterThread } from "./matter-thread";
import { readPaymentDays } from "./payments-read";
import { readChatsPage, readFetch } from "./words";

/**
 * `fetch`'s one entry, over the one ref grammar (`parseRef`): a malformed ref says why; a person's read part opens by
 * its reader (someone only heard has evidence and no part); any other ref is looked for first (`findRef`), a miss says
 * why, and a hit is shown: an ask page (how to ask a card's part, or the calling server's tool page, `toolPages`; a miss names them all), a matter, an episode, an observation, a message or a file's
 * reading; his payments of some days are `readPaymentDays`'s, a paid card's slip `readPaymentSlip`'s, a matter's thread `readMatterThread`'s, a conversation, unit or
 * turn `readFetch`'s. `fromTurn` and `limit` page a conversation only, and `within` (`at`, `until`) cuts a recording only.
 */
export async function openById(
  id: string,
  from: number | undefined,
  limit: number | undefined,
  readPerson: (
    name: string,
    o: { before?: string; byId: true; part: string; span?: string }
  ) => Promise<string | Record<string, unknown>>,
  reads = readsOnce(),
  within: Within = {},
  toolPages: ReadonlyMap<string, string> = new Map()
): Promise<string | Record<string, unknown>> {
  const ref = parseRef(id);
  if ("error" in ref) {
    return asData([`(${ref.error})`]);
  }
  const isRecording =
    ref.kind === "conversation" || ref.kind === "unit" || ref.kind === "turn";
  const refused = refusalOf(ref, isRecording, within, from, limit);
  if (refused) {
    return asData([`(${refused})`]);
  }
  const own = ownReadOf(ref, readPerson);
  if (own !== undefined) {
    return own;
  }
  // A conversation, unit or turn is looked up and shown by its own reader (`readFetch`, over `findUnit` and `findTurn`).
  if (isRecording) {
    return readFetch(id, from, limit, undefined, within);
  }
  const page = ref.kind === "ask" ? toolPages.get(id.slice(4)) : undefined;
  if (page) {
    return asData([page]);
  }
  const found = await findRef(ref, reads);
  if (!found.found) {
    const why =
      ref.kind === "ask" ? noAskPageOf(id, [...toolPages.keys()]) : found.why;
    return asData([`(${why})`]);
  }
  return shownOf(found, () => readFetch(id, from, limit));
}

/** A ref its own reader opens with no lookup: a person's read part, a matter's thread. */
function ownReadOf(
  ref: Ref,
  readPerson: Parameters<typeof openById>[3]
):
  | ReturnType<typeof readMatterThread>
  | ReturnType<NonNullable<typeof readPerson>>
  | undefined {
  if (ref.kind === "person" && ref.read.subject.startsWith("person:")) {
    const { subject, ...o } = ref.read;
    return readPerson(subject.slice("person:".length), { ...o, byId: true });
  }
  if (ref.kind === "matter" && ref.thread) {
    return readMatterThread(ref.thread.matter, ref.thread.before);
  }
  return undefined;
}

/** Why `fetch` refuses ref `ref` with these options: `within` cuts a recording only, and a read part takes no paging. */
function refusalOf(
  ref: Exclude<ReturnType<typeof parseRef>, { error: string }>,
  isRecording: boolean,
  within: Within,
  from: number | undefined,
  limit: number | undefined
): string | undefined {
  if ((within.at || within.until) && !isRecording) {
    return WITHIN_REFUSED;
  }
  const isPart = ref.kind === "person" || (ref.kind === "matter" && ref.thread);
  return isPart && (from !== undefined || limit !== undefined)
    ? "a read part takes no fromTurn and no limit: it is one bounded piece; its next reads are at its end"
    : undefined;
}

/** A hit as `fetch` shows it: a person's, a conversation's, a unit's or a turn's opened before, by its reader. */
function shownOf(
  hit: Hit,
  open: () => Promise<string | Record<string, unknown>>
) {
  switch (hit.kind) {
    case "appointment":
      return hit.appointment;
    case "ask":
      return asData([hit.page]);
    case "chat":
      return readChatShown(hit);
    case "matter":
      return matterShownOf(hit);
    case "episode": {
      const { episode } = hit;
      return asData([
        episodeLine(episode),
        ...(episode.what ? [episode.what] : []),
        `(its units, to fetch: ${episode.units.join(" ")})`,
      ]);
    }
    case "observation":
      return asData([
        `${hit.observation.date}: ${hit.observation.text} (${hit.observation.id})`,
        `(its evidence: read_observation ${hit.observation.id})`,
      ]);
    case "message":
      // Redacted as every reader of a chat shows it.
      return asData([
        `Message ${hit.event.id} in ${hit.event.chatName ?? hit.event.chat}`,
        `${hit.event.at} ${hit.event.fromMe ? OWNER : hit.event.sender}: ${redact(textOf(hit.event))}`,
      ]);
    case "file":
      return asData([
        `File ${hit.file.ref}`,
        ...[hit.file.description, hit.file.text].flatMap((t) =>
          t === undefined ? [] : [redact(t)]
        ),
      ]);
    case "payments":
      return readPaymentDays(hit);
    case "slip": {
      const slip = readPaymentSlip(hit.card);
      return "refused" in slip ? asData([`(${slip.refused})`]) : slip;
    }
    case "conversation":
    case "person":
    case "turn":
    case "unit":
      return open();
    default:
      return hit satisfies never;
  }
}

/** A matter as `fetch` shows it: its status, goal, next step and steps. */
function matterShownOf({ matter }: Extract<Hit, { kind: "matter" }>) {
  return asData([
    `Matter "${matter.name}" (${matter.id}): ${matter.status}`,
    ...(matter.goal ? [`Goal: ${matter.goal.text}`] : []),
    ...(matter.nextStep ? [`Next step: ${matter.nextStep.text}`] : []),
    ...matter.steps.map((s) => `- ${s.day} ${s.text} (${s.ref})`),
  ]);
}

/**
 * A chat (`chat:<source>|<chat>`, a `life:` link in Life's own words) as agents read chats: its name and source, then
 * `read_chat_history`' own answer for it (`readChatsPage`: redacted, its newest page). Never a Messaging read (no reactions,
 * receipts or file tokens): his app opens a chat with `read_messaging_chat_page`.
 */
export async function readChatShown(hit: Extract<Hit, { kind: "chat" }>) {
  // `read_chat_history`' own lines, under its heading's place: the chat's name first.
  const read = String(
    (await readChatsPage({ chat: hit.chat }, { [hit.source]: hit.table })) ?? ""
  );
  return asData([
    `Chat "${hit.name}" on ${hit.label} (${hit.ref})`,
    ...read.split("\n").slice(2),
  ]);
}
