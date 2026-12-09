import { clock } from "../core/clock";
import { payments } from "../payments/backend";
import type { Episode } from "../records/episode";
import type { Correction } from "../records/observation";
import type { SourceEvent } from "../records/source";
import type { FileEntry, Unit } from "../records/unit";
import { readImportedConversation } from "../sources/assistants";
import type { Descriptor } from "../sources/contract";
import { openStore, withStore } from "../sources/voice-server/voice-store";
import { turnPlace } from "../sources/voice-server/voice-turns";
import { isPaidDecisionOf, readAll } from "./decisions/agent-question-state";
import { askPageOf, noAskPageOf } from "./decisions/decision-request";
import { isDeleted } from "./deletions";
import { matterOfSteps } from "./matters/matter-steps";
import { readMatterBook } from "./matters/matters";
import { deletionsNow, readIndex, readUnit } from "./memory-files";
import { findMessageIn } from "./message-by-id";
import { readFiles } from "./message-files";
import { type Need, needRefsOf } from "./needs";
import { readEpisode } from "./person-episodes";
import {
  type AppointmentReads,
  type AppointmentSheet,
  readAppointmentSheet,
} from "./read-appointments";
import { partErrorOf, type ReadPartRef } from "./read-part";
import { lifeRefsOf, parseRef, type Ref } from "./refs";
import { enabledSources, readySources, type Tables, tables } from "./sources";
import { meant, type People, personFor, readPeople } from "./who";
import { dayNow } from "./zones";

// Whether a ref `fetch` takes (`refs.ts`) names something that exists, each kind by its own reader: a hit with what was
// found, or a miss with why. Only `openById` renders a hit; a card's `life:` links must all hit (`requestDecision`).

export type Found<T> = ({ found: true } & T) | { found: false; why: string };
type Matter = Awaited<ReturnType<typeof readMatterBook>>[number];

/** What a request reads once and shares between its lookups: the people, and the matter book. */
export interface SharedReads {
  book: () => Promise<Matter[]>;
  people: () => Promise<People>;
  published?: AppointmentReads["published"];
}
export function readsOnce(
  published?: AppointmentReads["published"]
): SharedReads {
  let people: Promise<People> | undefined;
  let book: Promise<Matter[]> | undefined;
  const readPeopleOnce = () => {
    people ??= readPeople();
    return people;
  };
  return {
    book: () => {
      book ??= readPeopleOnce().then((p) => readMatterBook(p, dayNow()));
      return book;
    },
    people: readPeopleOnce,
    published,
  };
}

/** What a hit holds, by its kind (a person's, a conversation's nothing: their readers open them). */
export type Hit =
  | { appointment: AppointmentSheet; kind: "appointment" }
  | { kind: "ask"; page: string }
  | {
      chat: string;
      kind: "chat";
      label: string;
      name: string;
      ref: string;
      source: string;
      table: NonNullable<Tables["CHATS"][keyof Tables["CHATS"]]>;
    }
  | { kind: "conversation" }
  | { episode: Episode; kind: "episode" }
  | { event: SourceEvent; isSticker?: true; kind: "message" }
  | { file: FileEntry; kind: "file" }
  | { kind: "matter"; matter: Matter }
  | {
      kind: "observation";
      observation: { date: string; id: string; text: string };
    }
  | { from: string; kind: "payments"; to: string }
  | { kind: "person" }
  | { card: string; kind: "slip" }
  | { kind: "turn"; place: { conversation: string; offset: number } }
  | { kind: "unit"; unit: Unit };

const hit = <T extends Hit>(h: T): Found<T> => ({ found: true, ...h });
const miss = (why: string): { found: false; why: string } => ({
  found: false,
  why,
});

/** A paid payment card's slip: found when the card exists and he paid it, its images read only when opened. */
function findSlip(card: string) {
  const d = readAll().get(card);
  return d && isPaidDecisionOf(d)
    ? hit({ card, kind: "slip" as const })
    : miss(`${card} is not a paid payment card`);
}

/** A chat by its ref, on a source that can be read now and holds it: its key in that source, its name and table. */
export function findChat(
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
  const chat = m?.readChatKeyOf()(ref.chat) ?? ref.chat;
  const summary = m
    ?.chatList(clock(), undefined, { chats: [chat] })
    .find((c) => c.chat === chat);
  return source && table && summary
    ? hit({
        chat,
        kind: "chat",
        label: source.label,
        name: summary.name ?? (summary.members.join(", ") || chat),
        ref: ref.id,
        source: ref.source,
        table,
      })
    : miss(`no chat ${ref.id} on a source that is on`);
}

/** A unit by its id. */
export async function findUnit(id: string) {
  const unit = await readUnit(id);
  return unit ? hit({ kind: "unit", unit }) : miss(`no unit ${id}`);
}

/** A turn of the voice server's store, where it is in its conversation. */
export async function findTurn(
  id: string,
  t: { jobId: string; turnIndex: number },
  open = openStore
) {
  const place = await withStore(
    (store) => turnPlace(store, t.jobId, t.turnIndex),
    open
  );
  return place
    ? hit({ kind: "turn", place })
    : miss(`no turn ${id}: the voice server no longer has it`);
}

/** Why a ref of a kind read elsewhere is never fetched. */
const NOT_FETCHED = {
  decision: (id: string) =>
    `a decision (${id}) is his to answer in Life, not to fetch`,
  instruction: (id: string) =>
    `an instruction (${id}) is read with read_instructions, not fetched`,
};
const isNotFetched = (
  ref: Ref
): ref is Extract<Ref, { kind: keyof typeof NOT_FETCHED }> =>
  ref.kind in NOT_FETCHED;

/**
 * Why `fetch` never opens a ref of its kind or source (beside `NOT_FETCHED`'s), told without reading a record: an ask page
 * there is not, a read part not linked, a message source that is off or can't open one by its id, payments off.
 */
function refusalOf(ref: Ref) {
  switch (ref.kind) {
    case "ask":
      return askPageOf(ref.id) ? undefined : noAskPageOf(ref.id);
    case "person":
      return personPartProblemOf(ref.read);
    case "message":
      return messageSourceProblemOf(ref.source);
    case "payments":
      return payments() ? undefined : "payments are off";
    default:
      return;
  }
}

/**
 * Whether a card's `life:` link to `id` may open, told without reading (`findRef` says whether it does, by the same
 * `refusalOf`): never a bare conversation id (any other string parses as one: a payment id would be a dead link), a
 * unit only once read, a step's key (a to-do item's, life#2087) only when a matter holds it (`isHeld`: its caller knows).
 */
export function isOpenableRef(
  id: string,
  isUnitRead: (id: string) => boolean = () => false,
  isHeld = false
) {
  const ref = parseRef(id);
  return (
    !("error" in ref) &&
    ref.kind !== "conversation" &&
    !isNotFetched(ref) &&
    (ref.kind !== "unit" || isUnitRead(id)) &&
    (ref.kind !== "matter" ||
      (ref.thread?.matter ?? id).startsWith("matter_") ||
      isHeld) &&
    refusalOf(ref) === undefined
  );
}

/** Whether `ref` names something that exists, by its kind's reader. */
export async function findRef(
  ref: Ref,
  reads: SharedReads,
  open = openStore
): Promise<Found<Hit>> {
  if (isNotFetched(ref)) {
    return miss(NOT_FETCHED[ref.kind](ref.id));
  }
  const refused = refusalOf(ref);
  if (refused !== undefined) {
    return miss(refused);
  }
  switch (ref.kind) {
    case "chat":
      return findChat(ref);
    case "ask":
      // refusalOf found its page.
      return hit({ kind: "ask", page: askPageOf(ref.id) as string });
    case "person":
      return findPerson(ref.read.subject, reads);
    case "matter":
    case "observation":
      return ref.kind === "matter" && ref.thread
        ? findThread(ref.thread.matter, reads)
        : findMatterOrObservation(ref.id, ref.kind, reads);
    case "unit":
      return findUnit(ref.id);
    case "episode":
      return findEpisode(ref.id);
    case "message":
      return findMessage(ref);
    case "appointment":
      return await findAppointment(ref.id, reads);
    case "payments":
      return hit({ from: ref.from, kind: "payments", to: ref.to });
    case "slip":
      return findSlip(ref.card);
    case "file":
      return findFile(ref.file);
    case "turn":
      return findTurn(ref.id, ref, open);
    case "conversation":
      return findConversation(ref.id, open);
    default:
      return ref satisfies never;
  }
}

/** A file of the archive, by its ref. */
function findFile(ref: string) {
  const file = readFiles().get(ref);
  return file ? hit({ file, kind: "file" }) : miss(`no file ${ref}`);
}

/** An episode as it stands (`episodesNow`): none once he deleted or hid it. */
async function findEpisode(id: string) {
  const episode = await readEpisode(id);
  return episode ? hit({ episode, kind: "episode" }) : miss(`no episode ${id}`);
}

/** An appointment, as `read_appointments` shows it. */
async function findAppointment(id: string, reads: SharedReads) {
  const appointment = await openAppointment({ appointment: id }, reads);
  return appointment
    ? hit({ appointment, kind: "appointment" })
    : miss(`no appointment ${id}`);
}

/** A conversation, imported or recorded. */
async function findConversation(id: string, open = openStore) {
  return readImportedConversation(id) ||
    (await withStore(
      (store) =>
        store.db
          .query("select 1 from turns where conversation_id = ? limit 1")
          .get(id),
      open
    ))
    ? hit({ kind: "conversation" })
    : miss(`no conversation ${id}`);
}

/** A matter's thread, by its matter's id or a step's (`matterOfSteps`, as `read_matter` finds it). */
async function findThread(id: string, reads: SharedReads) {
  const matter = matterOfSteps(await reads.book(), [id]);
  return matter ? hit({ kind: "matter", matter }) : miss(`no matter ${id}`);
}

/** The source a message is opened from: one he turned on, with a reader of chat or mail. */
const messageSourceOf = (source: string) =>
  enabledSources().find(
    (x) => x.name === source && (x.kind === "chat" || x.kind === "mail")
  );

/** Why no message of `source` opens by its id: it is off or holds none, or can't find one by its id (`findMessageIn`). */
function messageSourceProblemOf(source: string) {
  const d = messageSourceOf(source);
  if (!d) {
    return noMessagesIn(source);
  }
  return d.messageAt && "read" in d && d.read
    ? undefined
    : cantOpenById(d.label);
}

const noMessagesIn = (source: string) =>
  `${source} is off or holds no messages`;
const cantOpenById = (label: string) =>
  `Life can't open a ${label} message by its id: link its unit (unit_…) instead`;

/** A message by its ref: only from a source he turned on, one with a reader of chat or mail. */
export function findMessage(ref: { message: string; source: string }) {
  const d = messageSourceOf(ref.source);
  return d ? findMessageIn(d, ref.message) : miss(noMessagesIn(ref.source));
}

/** An appointment as its event sheet shows it (`read_appointments`, `fetch`), its message opened by `findMessage`. */
export const openAppointment = (
  q: { appointment?: string; pushId?: string },
  reads: SharedReads
) =>
  readAppointmentSheet(q, {
    ...reads,
    message: (key) => {
      const ref = parseRef(`msg:${key}`);
      const found =
        "error" in ref || ref.kind !== "message" ? null : findMessage(ref);
      return found?.found ? found.event : null;
    },
  });

/** The parts a link may name: always there (an add-on's go with it, a conversation summary is his alone). */
const LINKED_PARTS = ["now", "page", "evidence", "latest"];

/** Why a read part is never linked: a project's or an area's has none yet, a person's only of a part always there. */
const personPartProblemOf = (read: ReadPartRef) =>
  read.subject.startsWith("person:")
    ? (partErrorOf(read, LINKED_PARTS) ?? undefined)
    : `no read parts for ${read.subject} yet: only a person's`;

/** A person as `fetch` reads them by id (`personFor`), their read part already checked (`personPartProblemOf`). */
async function findPerson(subject: string, reads: SharedReads) {
  const id = subject.slice("person:".length);
  return personFor(id, meant(id, await reads.people()), true).known
    ? hit({ kind: "person" })
    : miss(`no one is ${subject}`);
}

/** A matter from the book (a to-do item's key: the matter holding it, life#2087); an observation by its index row (an owner step's, which no matter holds, too). */
async function findMatterOrObservation(
  id: string,
  kind: "matter" | "observation",
  reads: SharedReads
) {
  const book = await reads.book();
  const matter =
    book.find((m) => m.id === id) ??
    (kind === "matter" && !id.startsWith("matter_")
      ? matterOfSteps(book, [id])
      : undefined);
  if (matter || kind === "matter") {
    return matter ? hit({ kind: "matter", matter }) : miss(`no matter ${id}`);
  }
  const observation = findIndexedObservation(id);
  return observation
    ? hit({
        kind: "observation",
        observation: {
          date: observation.date,
          id: observation.id,
          text: observation.text,
        },
      })
    : miss(`no observation ${id}`);
}

/**
 * An observation as the index holds it (its source's channel and ref), none when absent or he deleted it. The index lags
 * his other corrections until its next rebuild: a gating read applies them live (`readObservationNow`).
 */
export function findIndexedObservation(id: string) {
  const observation = readIndex((db) =>
    db
      .query<
        {
          channel: string | null;
          date: string;
          id: string;
          ref: string | null;
          superseded_by: string | null;
          text: string;
          unit: string | null;
        },
        [string]
      >(
        "select id, date, text, channel, ref, unit, superseded_by from observations where id = ?"
      )
      .get(id)
  );
  return observation &&
    !isDeleted(
      {
        channel: observation.channel ?? undefined,
        id: observation.id,
        ref: observation.ref ?? "",
        unit: observation.unit ?? undefined,
      },
      deletionsNow()
    )
    ? observation
    : undefined;
}

/** Why a card's context can't be shown: blank, or its first `life:` link that opens nothing; none when it can. */
export function contextProblemOf(context: string, reads: SharedReads) {
  if (context.trim() === "") {
    return Promise.resolve(
      "`context` is required, in Markdown: why you ask, why you drafted this, what you tried, with links"
    );
  }
  return refsProblemOf(
    lifeRefsOf(context),
    reads,
    (id) => `the link life:${id}`,
    "a `life:` link"
  );
}

/** Why a card can't be asked for its refs: its `context`'s (`contextProblemOf`), then its needs' (a QR's message); none when all open. */
export async function decisionRefsProblemOf(
  ask: { context: string; needs?: Need[] },
  reads: SharedReads
) {
  return (
    (await contextProblemOf(ask.context, reads)) ??
    refsProblemOf(
      needRefsOf(ask.needs),
      reads,
      (ref) => `the qr need's \`ref\` ${ref}`,
      "a QR's `ref`"
    )
  );
}

/** Why one of `ids` can't be opened: the first that opens nothing, named by `named`; none when all open. */
export async function refsProblemOf(
  ids: readonly string[],
  reads: SharedReads,
  named: (id: string) => string,
  what: string
) {
  for (const id of ids) {
    const ref = parseRef(id);
    // biome-ignore lint/performance/noAwaitInLoops: stops at the first dead ref
    const found = "error" in ref ? miss(ref.error) : await findRef(ref, reads);
    if (!found.found) {
      return `${named(id)} opens nothing (${found.why}): ${what} is a ref \`fetch\` opens`;
    }
  }
}

/** Why his correction's next step can't be shown: its `context` (a `matter-direction`'s), by a card's rule; none when it has none or can. */
export function nextStepContextProblemOf(c: Correction, reads: SharedReads) {
  const context =
    c.kind === "matter-direction" ? c.nextStep?.context : undefined;
  return context === undefined ? undefined : contextProblemOf(context, reads);
}
