import { clock } from "../../core/clock";
import { payments } from "../../payments/backend";
import type { Episode } from "../../records/episode";
import type { FileEntry } from "../../records/file-entry";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import { openStore, withStore } from "../../voice-server/voice-store";
import {
  hasLiveConversation,
  turnPlace,
  turnsBetween,
} from "../../voice-server/voice-turns";
import type { VisualBody } from "../../wire/answer-blocks";
import type { RequestNeed } from "../asks/needs";
import { needRefsOf } from "../asks/needs";
import { deletionsNow } from "../corrections/corrections";
import { isDeleted, isGone } from "../corrections/deletions";
import {
  hiddenRecordWordsOf,
  isSourceHidden,
} from "../corrections/hidden-sources";
import { readEpisode } from "../episodes/person-episodes";
import { withoutHiddenEpisodes } from "../index/hidden-source-reads";
import {
  isVoiceConversationDeleted,
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
import { visibleMatterBookOf } from "../matters/matter-hidden-sources";
import { matterOfSteps } from "../matters/matter-steps";
import { readMatterBook } from "../matters/matters";
import {
  noAskPageOf,
  readAskPage,
} from "../owner-requests/owner-request-pages";
import {
  isPaidRequestOf,
  readAll,
} from "../owner-requests/submitted-request-state";
import type { People } from "../people/read-people";
import { meant, personFor, readPeople } from "../people/read-people";
import type { ReadPartRef } from "../refs/read-part";
import { partErrorOf } from "../refs/read-part";
import type { Ref } from "../refs/refs";
import { lifeRefsOf, parseRef } from "../refs/refs";
import { readIndex } from "../store/read-index";
import { dayNow } from "../time/zone-store";
import {
  cantOpenById,
  messageSourceOf,
  noMessagesIn,
  readMessageById,
} from "../units/message-by-id";
import { readFiles } from "../units/read-files";
import { readUnit } from "../units/read-units";
import type { Tables } from "../units/sources";
import {
  enabledSources,
  readConversationFromSources,
  readySources,
  tables,
} from "../units/sources";
import type { PaymentEvidenceCard } from "./payment-evidence";
import { readPaymentEvidenceProblem } from "./payment-evidence";
import type { AppointmentReads, AppointmentSheet } from "./read-appointments";
import { readAppointmentSheet } from "./read-appointments";

// Whether a ref `fetch` takes (`refs.ts`) names something that exists, each kind by its own reader: a hit with what was
// found, or a miss with why. Only `openById` renders a hit; a card's `life:` links must all hit (`submitOwnerRequest`).

export type Found<T> = ({ found: true } & T) | { found: false; why: string };
type BookMatter = Awaited<ReturnType<typeof readMatterBook>>[number];

/** One open question returned by `fetch("question:<entry>")` (structurally identical to `OpenQuestion`). */
export interface FetchedOpenQuestion {
  answers: string[];
  asked: string;
  entry: number;
  name?: string;
}

/** What a request reads once and shares between its lookups: the people, and the matter book. */
export interface SharedReads {
  book: () => Promise<BookMatter[]>;
  people: () => Promise<People>;
  published?: AppointmentReads["published"];
  question?: (entryId: number) => FetchedOpenQuestion[] | undefined;
  visual?: (entryId: number, index: number) => VisualBody | undefined;
}
export function readsOnce(
  published?: AppointmentReads["published"],
  visual?: (entryId: number, index: number) => VisualBody | undefined,
  question?: (entryId: number) => FetchedOpenQuestion[] | undefined
): SharedReads {
  let people: Promise<People> | undefined;
  let book: Promise<BookMatter[]> | undefined;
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
    question,
    visual,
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
  | { kind: "matter"; matter: BookMatter }
  | {
      kind: "observation";
      observation: {
        date: string;
        id: string;
        ref: string | null;
        speaker: string | null;
        text: string;
      };
    }
  | { from: string; kind: "payments"; to: string }
  | { kind: "person" }
  | { entry: number; kind: "question"; questions: FetchedOpenQuestion[] }
  | { card: string; kind: "slip" }
  | { kind: "turn"; place: { conversation: string; offset: number } }
  | { kind: "unit"; unit: Unit }
  | { kind: "visual"; visual: VisualBody };

const hit = <T extends Hit>(h: T): Found<T> => ({ found: true, ...h });
const miss = (why: string): { found: false; why: string } => ({
  found: false,
  why,
});

/** A paid payment card's slip: found when the card exists and he paid it, its images read only when opened. */
function findSlip(card: string) {
  const d = readAll().get(card);
  return d && isPaidRequestOf(d)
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
  const table = chats()[ref.source];
  const m = source?.messaging;
  const chat = m?.readChatKeyOf()(ref.chat) ?? ref.chat;
  const summary = m
    ?.chatList(clock(), undefined, { chats: [chat], only: true })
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
  if (!unit) {
    return miss(`no unit ${id}`);
  }
  return isSourceHidden(unit.source)
    ? miss(hiddenRecordWordsOf(id))
    : hit({ kind: "unit", unit });
}

/** A turn of the voice server's store, where it is in its conversation. */
export async function findTurn(
  id: string,
  t: { jobId: string; turnIndex: number },
  open = openStore
) {
  if (isSourceHidden("voice")) {
    return miss(hiddenRecordWordsOf(id));
  }
  const d = deletionsNow();
  const scope = voiceDeletionScopeOf(d);
  const place = await withStore((store) => {
    const p = turnPlace(store, t.jobId, t.turnIndex);
    if (!p) {
      return null;
    }
    if (
      isGone(p.conversation, d) ||
      isVoiceTurnDeleted(
        {
          allowCuts: true,
          at: p.at,
          conversationId: p.conversation,
          jobId: t.jobId,
          turnIndex: t.turnIndex,
        },
        d,
        scope
      )
    ) {
      return "deleted" as const;
    }
    if (d.refs.size === 0) {
      return p;
    }
    const visibleBefore = turnsBetween(
      store,
      p.conversation,
      undefined,
      undefined,
      new Map()
    )
      .slice(0, p.offset)
      .filter(
        (x) =>
          !isVoiceTurnDeleted(
            {
              allowCuts: true,
              at: x.at,
              conversationId: p.conversation,
              jobId: x.jobId,
              turnIndex: x.turnIndex,
            },
            d,
            scope
          )
      ).length;
    return { ...p, offset: visibleBefore };
  }, open);
  if (place === "deleted") {
    return miss(`no turn ${id}`);
  }
  return place
    ? hit({ kind: "turn", place })
    : miss(`no turn ${id}: the voice server no longer has it`);
}

/** Why a ref of a kind read elsewhere is never fetched. */
const NOT_FETCHED = {
  instruction: (id: string) =>
    `an instruction (${id}) is read with read_instructions, not fetched`,
  requestForOwner: (id: string) =>
    `a request for the owner (${id}) is his to answer in Life, not to fetch`,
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
      return (readAskPage(ref.id) ?? "") !== ""
        ? undefined
        : noAskPageOf(ref.id);
    case "person":
      return personPartProblemOf(ref.read);
    case "message":
      return messageSourceProblemOf(ref.source);
    case "payments":
      return payments() ? undefined : "payments are off";
    case "appointment":
    case "chat":
    case "conversation":
    case "episode":
    case "file":
    case "instruction":
    case "matter":
    case "observation":
    case "question":
    case "requestForOwner":
    case "slip":
    case "turn":
    case "unit":
    case "visual":
      break;
  }
  return undefined;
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

/** Whether a bare ref opens now (`findRef`): what a drawing's links are checked with, `reads` shared between them. */
export const canOpenRefWith =
  (reads: SharedReads) =>
  async (bare: string): Promise<boolean> => {
    const ref = parseRef(bare);
    return !("error" in ref) && (await findRef(ref, reads)).found;
  };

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
      return hit({ kind: "ask", page: readAskPage(ref.id) as string });
    case "person":
      return await findPerson(ref.read.subject, reads);
    case "matter":
    case "observation":
      return ref.kind === "matter" && ref.thread
        ? await findThread(ref.thread.matter, reads)
        : await findMatterOrObservation(ref.id, ref.kind, reads);
    case "unit":
      return await findUnit(ref.id);
    case "episode":
      return await findEpisode(ref.id);
    case "message":
      return readMessageById(ref);
    case "appointment":
      return await findAppointment(ref.id, reads);
    case "payments":
      return hit({ from: ref.from, kind: "payments", to: ref.to });
    case "slip":
      return findSlip(ref.card);
    case "file":
      return findFile(ref.file);
    case "turn":
      return await findTurn(ref.id, ref, open);
    case "conversation":
      return await findConversation(ref.id, open);
    case "visual": {
      const visual = reads.visual?.(ref.entryId, ref.index);
      return visual
        ? hit({ kind: "visual", visual })
        : miss("visual not found");
    }
    case "question": {
      const questions = reads.question?.(ref.entryId);
      return questions && questions.length > 0
        ? hit({ entry: ref.entryId, kind: "question", questions })
        : miss(`no open question on entry ${ref.entryId}`);
    }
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
  if (!episode) {
    return miss(`no episode ${id}`);
  }
  return withoutHiddenEpisodes([episode]).length === 0
    ? miss(hiddenRecordWordsOf(id))
    : hit({ episode, kind: "episode" });
}

/** An appointment, as `read_life_calendar_appointment` shows it. */
async function findAppointment(id: string, reads: SharedReads) {
  const appointment = await openAppointment({ appointment: id }, reads);
  return appointment
    ? hit({ appointment, kind: "appointment" })
    : miss(`no appointment ${id}`);
}

/** A conversation, imported or recorded. */
async function findConversation(id: string, open = openStore) {
  if (readConversationFromSources(id)) {
    return hit({ kind: "conversation" });
  }
  if (isSourceHidden("voice")) {
    return miss(hiddenRecordWordsOf(id));
  }
  const d = deletionsNow();
  return (await withStore(
    (store) =>
      hasLiveConversation(store, id) &&
      !isVoiceConversationDeleted(store, { id }, d),
    open
  ))
    ? hit({ kind: "conversation" })
    : miss(`no conversation ${id}`);
}

/** A matter's thread, by its matter's id or a step's (`matterOfSteps`, as `read_matter` finds it). */
async function findThread(id: string, reads: SharedReads) {
  const matter = matterOfSteps(visibleMatterBookOf(await reads.book()), [id]);
  return matter ? hit({ kind: "matter", matter }) : miss(`no matter ${id}`);
}

/** Why no message of `source` opens by its id: it is off or holds none, or can't find one by its id (`findMessageIn`). */
function messageSourceProblemOf(source: string) {
  const d = messageSourceOf(source, enabledSources());
  if (!d) {
    return noMessagesIn(source);
  }
  return d.messageAt && "read" in d && d.read
    ? undefined
    : cantOpenById(d.label);
}

/** An appointment as its event sheet shows it (`read_life_calendar_appointment`, `fetch`), its message opened by `readMessageById`. */
export const openAppointment = (
  q: { appointment?: string; pushId?: string },
  reads: SharedReads
) =>
  readAppointmentSheet(q, {
    ...reads,
    message: (key) => {
      const ref = parseRef(`msg:${key}`);
      const found =
        "error" in ref || ref.kind !== "message" ? null : readMessageById(ref);
      return found?.found === true ? found.event : null;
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
  return (personFor(id, meant(id, await reads.people()), true).known ?? "") !==
    ""
    ? hit({ kind: "person" })
    : miss(`no one is ${subject}`);
}

/** A matter from the book (a to-do item's key: the matter holding it, life#2087); an observation by its index row (an owner step's, which no matter holds, too). */
async function findMatterOrObservation(
  id: string,
  kind: "matter" | "observation",
  reads: SharedReads
) {
  const book = visibleMatterBookOf(await reads.book());
  const matter =
    book.find((m) => m.id === id) ??
    (kind === "matter" && !id.startsWith("matter_")
      ? matterOfSteps(book, [id])
      : undefined);
  if (matter || kind === "matter") {
    return matter ? hit({ kind: "matter", matter }) : miss(`no matter ${id}`);
  }
  const observation = findIndexedObservation(id);
  if (observation && isSourceHidden(observation.channel ?? undefined)) {
    return miss(hiddenRecordWordsOf(id));
  }
  return observation
    ? hit({
        kind: "observation",
        observation: {
          date: observation.date,
          id: observation.id,
          ref: observation.ref,
          speaker: observation.speaker,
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
          speaker: string | null;
          superseded_by: string | null;
          text: string;
          unit: string | null;
          unitHash: string | null;
        },
        [string]
      >(
        "select o.id, o.date, o.text, o.channel, o.ref, o.speaker, o.unit, o.superseded_by, l.made_hash as unitHash from observations o left join observation_lines l on l.id = o.id where o.id = ?"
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
        unitHash: observation.unitHash ?? undefined,
      },
      deletionsNow()
    )
    ? observation
    : undefined;
}

/** Why a card's context can't be shown: its first `life:` link that opens nothing; none when it can. */
export function contextProblemOf(context: string, reads: SharedReads) {
  return readRefsProblem(
    lifeRefsOf(context),
    reads,
    (id) => `the link life:${id}`,
    "a `life:` link"
  );
}

/** Why a card can't be asked for its refs: its `context`'s (`contextProblemOf`), its needs' (a QR's message), its `visual.refs`, and live payment provenance; none when all pass. */
export async function readRequestRefsProblem(
  ask: PaymentEvidenceCard & {
    context: string;
    needs?: RequestNeed[];
    visual?: { refs?: readonly string[] };
  },
  reads: SharedReads,
  { typed }: { typed?: true } = {}
) {
  return (
    (await contextProblemOf(ask.context, reads)) ??
    (await readRefsProblem(
      needRefsOf(ask.needs),
      reads,
      (ref) => `the need's \`ref\` ${ref}`,
      "a need's `ref`"
    )) ??
    (await readRefsProblem(
      (ask.visual?.refs ?? []).map((r) =>
        r.startsWith("life:") ? r.slice(5) : r
      ),
      reads,
      (id) => `the visual's \`refs\` entry life:${id}`,
      "a visual's `refs` entry"
    )) ??
    (typed ? undefined : readPaymentEvidenceProblem(ask))
  );
}

/** Why one of `ids` can't be opened: the first that opens nothing, named by `named`; none when all open. */
export async function readRefsProblem(
  ids: readonly string[],
  reads: SharedReads,
  named: (id: string) => string,
  what: string
): Promise<string | undefined> {
  for (const id of ids) {
    const ref = parseRef(id);
    const found = "error" in ref ? miss(ref.error) : await findRef(ref, reads);
    if (!found.found) {
      // A place or an arrival has no ref of its own: say where and when in words.
      const place = id.startsWith("places:")
        ? "; a place or an arrival has none: name it and its time in words and link its matter"
        : "";
      return `${named(id)} opens nothing (${found.why}): ${what} is a ref \`fetch\` opens${place}`;
    }
  }
  return undefined;
}

export { readObservationSource } from "./read-appointments";

export { readDraftShown } from "./draft-shown";
export {
  isVoiceConversationDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
