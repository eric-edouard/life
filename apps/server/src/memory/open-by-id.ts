import { clock } from "../core/clock";
import { redact } from "../core/redact";
import type { Descriptor } from "../sources/contract";
import { findRef, type Hit, readsOnce } from "./find-refs";
import { episodeLine } from "./index-rows";
import { readMatterThread } from "./matters/matter-thread";
import { readPaymentSlip } from "./payment-slip";
import { paymentsOf } from "./payments-read";
import { OWNER } from "./read-truth";
import { WITHIN_REFUSED, type Within } from "./recording-cut";
import { parseRef, type Ref } from "./refs";
import { readySources, type Tables, tables } from "./sources";
import { asData, chatsOf, fetchOf } from "./words";

/**
 * `fetch`'s one entry, over the one ref grammar (`parseRef`): a malformed ref says why; a person's read part opens by
 * its reader (someone only heard has evidence and no part); any other ref is looked for first (`findRef`), a miss says
 * why, and a hit is shown: an ask page (how to ask a card's part, or the calling server's tool page, `toolPage`), a matter, an episode, an observation, a message or a file's
 * reading; his payments of some days are `paymentsOf`'s, a paid card's slip `readPaymentSlip`'s, a matter's thread `readMatterThread`'s, a conversation, unit or
 * turn `fetchOf`'s. `fromTurn` and `limit` page a conversation only, and `within` (`at`, `until`) cuts a recording only.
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
  toolPage: (id: string) => string | undefined = () => undefined
): Promise<string | Record<string, unknown>> {
  const ref = parseRef(id);
  if ("error" in ref) {
    return asData([`(${ref.error})`]);
  }
  const isRecording =
    ref.kind === "conversation" || ref.kind === "unit" || ref.kind === "turn";
  if ((within.at || within.until) && !isRecording) {
    return asData([`(${WITHIN_REFUSED})`]);
  }
  const isPart = ref.kind === "person" || (ref.kind === "matter" && ref.thread);
  if (isPart && (from !== undefined || limit !== undefined)) {
    return asData([
      "(a read part takes no fromTurn and no limit: it is one bounded piece; its next reads are at its end)",
    ]);
  }
  const own = ownReadOf(ref, readPerson);
  if (own) {
    return own;
  }
  // A conversation, unit or turn is looked up and shown by its own reader (`fetchOf`, over `findUnit` and `findTurn`).
  if (isRecording) {
    return fetchOf(id, from, limit, undefined, within);
  }
  const page = ref.kind === "ask" ? toolPage(id) : undefined;
  if (page) {
    return asData([page]);
  }
  const found = await findRef(ref, reads);
  if (!found.found) {
    return asData([`(${found.why})`]);
  }
  return shownOf(found, () => fetchOf(id, from, limit));
}

/** A ref its own reader opens with no lookup: a person's read part, a chat, a matter's thread. */
function ownReadOf(ref: Ref, readPerson: Parameters<typeof openById>[3]) {
  if (ref.kind === "person" && ref.read.subject.startsWith("person:")) {
    const { subject, ...o } = ref.read;
    return readPerson(subject.slice("person:".length), { ...o, byId: true });
  }
  if (ref.kind === "chat") {
    return chatOpenedOf(ref);
  }
  if (ref.kind === "matter" && ref.thread) {
    return readMatterThread(ref.thread.matter, ref.thread.before);
  }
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
    case "matter": {
      const { matter } = hit;
      return asData([
        `Matter "${matter.name}" (${matter.id}): ${matter.status}`,
        ...(matter.goal ? [`Goal: ${matter.goal.text}`] : []),
        ...(matter.nextStep ? [`Next step: ${matter.nextStep.text}`] : []),
        ...matter.steps.map((s) => `- ${s.day} ${s.text} (${s.ref})`),
      ]);
    }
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
        `${hit.event.at} ${hit.event.fromMe ? OWNER : hit.event.sender}: ${redact(hit.event.text)}`,
      ]);
    case "file":
      return asData([
        `File ${hit.file.ref}`,
        ...[hit.file.description, hit.file.text].flatMap((t) =>
          t === undefined ? [] : [redact(t)]
        ),
      ]);
    case "payments":
      return paymentsOf(hit);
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

/**
 * A chat ref (`chat:<source>|<chat>`, a `life:` link in Life's own words) as agents read chats: its name and source,
 * then `read_chats`' own answer for it (`chatsOf`: redacted, its newest page). Never a Messaging read (no reactions,
 * receipts or file tokens): his app opens a chat with `read_chat_page`. "No such chat" when no source on holds it.
 */
export async function chatOpenedOf(
  ref: Extract<Ref, { kind: "chat" }>,
  sources: () => Pick<
    Descriptor,
    "label" | "messaging" | "name"
  >[] = readySources,
  chats: () => Partial<Tables["CHATS"]> = () => tables().CHATS
) {
  const source = sources().find((s) => s.name === ref.source);
  const table = chats()[ref.source as keyof Tables["CHATS"]];
  const m = source?.messaging;
  const key = m?.readChatKeyOf()(ref.chat) ?? ref.chat;
  const summary = m
    ?.chatList(clock(), undefined, { chats: [key] })
    .find((c) => c.chat === key);
  if (!(source && table && summary)) {
    return asData([`(No such chat: ${ref.id})`]);
  }
  // `read_chats`' own lines, under its heading's place: the chat's name first.
  const read = String(
    (await chatsOf({ chat: key }, { [ref.source]: table })) ?? ""
  );
  const name = summary.name ?? (summary.members.join(", ") || key);
  return asData([
    `Chat "${name}" on ${source.label} (${ref.id})`,
    ...read.split("\n").slice(2),
  ]);
}
