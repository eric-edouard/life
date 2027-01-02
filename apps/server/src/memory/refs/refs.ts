import { DAY } from "../../core/clock";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { SourceName } from "../../core/source-name";
import { parseSourcedRef } from "../../core/source-name";
import { AppointmentId } from "../../records/appointment";
import {
  EpisodeId,
  InstructionId,
  isoDateTime,
  SUBJECT_PREFIX,
  SubjectRef,
  UnitId,
} from "../../records/fields";
import { LedgerEntry } from "../../records/ledger-entry";
import { ObservationId } from "../../records/observation";
import { parseTurnRef } from "../../voice-server/voice-turns";
import { answerIconOf, optionRoleOf } from "../../wire/answer-icon";
import { MatterId } from "../../wire/matter-id";
import { shownRecipientOf } from "../asks/draft";
import { isDay } from "../time/zone-time";
import type { ReadPartRef } from "./read-part";
import { parseReadPartRef } from "./read-part";
import { isAskPage, SubmittedRequestId } from "./ref-kinds";

// The one grammar of what `fetch` opens (`openById`), which a card's `life:` links name and the phone is told the kind of
// (`lifeLinksOf`). Pure: whether a ref names something that exists is its kind's reader's to say (`find-refs.ts`).

/** A ref `fetch` takes, by kind; any other id is a conversation's (a recorded conversation or an imported one). */
export type Ref = { id: string } & (
  | { kind: "appointment" }
  | { kind: "ask" }
  | { chat: string; kind: "chat"; source: SourceName }
  | { kind: "requestForOwner" }
  | { kind: "conversation" }
  | { kind: "episode" }
  | { kind: "file"; file: string }
  | { kind: "instruction" }
  | { kind: "matter"; thread?: { before?: string; matter: string } }
  | { kind: "message"; message: string; source: SourceName }
  | { kind: "observation" }
  | { from: string; kind: "payments"; to: string }
  | { kind: "person"; read: ReadPartRef }
  | { entryId: number; kind: "question" }
  | { card: string; kind: "slip" }
  | { jobId: string; kind: "turn"; turnIndex: number }
  | { kind: "unit" }
  | { entryId: number; index: number; kind: "visual" }
);
export type RefKind = Ref["kind"];
/** The kinds a phone is told of a card's links (`lifeLinksOf`). */
export type LifeLinkKind = Exclude<RefKind, "question">;

const LIFE = "life:";
/** A matter's thread: `<matter or step id>/thread[/before/<day>]` (`readMatterThread`). */
const THREAD = /^([^/]+)\/thread(?:\/before\/([^/]+))?$/;
/** His entry on the Life thread, as a deletion names it: `thread:<id>`. */
const THREAD_ENTRY = /^thread:([1-9]\d*)$/;
/** A thread entry's ref, as a deletion names it. */
export const threadEntryRefOf = (id: number) => `thread:${id}`;
/** The thread entry a ref names (`threadEntryRefOf`), or none. Pure. */
export const parseThreadEntryRef = (ref: string) => {
  const n = THREAD_ENTRY.exec(ref)?.[1];
  return typeof n === "string" && n !== "" ? Number(n) : undefined;
};
/** Whether a ref is a reminder's: its id, as its rings on the thread and a deletion name it. */
export const isReminderRef = (ref: string) => /^rem_[0-9a-f]+$/u.test(ref);
/**
 * Screen words (glossary) as `fetch` and a deletion name them: one row (`screen-words:12`), or all between two instants
 * (`screen-words:<from>/<to>`, `to` left out), of one app by its bundle id or Windows program (`…/com.example.app`) or of every one.
 */
const SCREEN_WORDS = "screen-words:";
const SCREEN_ROW = /^[1-9]\d*$/;
export const screenWordsRefOf = (row: number | ScreenWordsSpan) =>
  typeof row === "number"
    ? `${SCREEN_WORDS}${row}`
    : `${SCREEN_WORDS}${[row.from, row.to, ...(row.app === undefined ? [] : [row.app])].join("/")}`;
/** The span a ref names, its instants in UTC. */
export interface ScreenWordsSpan {
  app?: string;
  from: string;
  to: string;
}
/** What a screen words ref names, why it names nothing, or undefined for any other ref. Pure. */
export function parseScreenWordsRef(
  ref: string
): { error: string } | { id: number } | { span: ScreenWordsSpan } | undefined {
  if (!ref.startsWith(SCREEN_WORDS)) {
    return undefined;
  }
  const rest = ref.slice(SCREEN_WORDS.length);
  if (SCREEN_ROW.test(rest)) {
    return { id: Number(rest) };
  }
  const [from, to, app, ...more] = rest.split("/");
  const start = isoDateTime.safeParse(from).data;
  const end = isoDateTime.safeParse(to).data;
  if (
    start === undefined ||
    end === undefined ||
    app === "" ||
    more.length > 0 ||
    Date.parse(start) >= Date.parse(end)
  ) {
    return {
      error: `${ref} is no screen words: screen-words:<number>, or screen-words:<from>/<to>[/<app>] with two instants and their offset`,
    };
  }
  return {
    span: {
      ...(app === undefined ? {} : { app }),
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
    },
  };
}
/** A chat ref (glossary): `chat:<source>|<chat key>`, as Messaging, the connector and links name a chat. */
const CHAT = "chat:";
/** A chat ref of `source`'s chat `chat` (its chat key). */
export const chatRefOf = (source: string, chat: string) =>
  `${CHAT}${source}|${chat}`;
const SOURCED = /^(?:msg|chat):/;
const FILE = "file:";
/** His payments of some days, as `read_payments` shows them: `payments-days:<from>/<to>`, real days, `to` included, a year at most. */
const PAYMENTS = "payments-days:";
const PAYMENT_DAYS_MAX = 366;
/** A paid payment card's slip in his Photos (`readPaymentSlip`): `payment-slip:<dec_id>`. */
const SLIP = "payment-slip:";
/** A previously drawn thread visual (`visual:<entryId>` or zero-based `visual:<entryId>:<index>`). */
const VISUAL = /^visual:([1-9]\d*)(?::(0|[1-9]\d*))?$/;
/** An open question in his Ask Life thread (`question:<entryId>`). */
const QUESTION_REF = /^question:([1-9]\d*)$/;
/** A day that is on the calendar (`2026-02-30` is not). */
const isRealDay = (d: string) => {
  const at = Date.parse(`${d}T00:00:00Z`);
  return (
    isDay(d) && !Number.isNaN(at) && new Date(at).toISOString().startsWith(d)
  );
};

/** The kinds told by their id's form alone. */
const BY_FORM: {
  is: (id: string) => boolean;
  kind:
    | "appointment"
    | "episode"
    | "instruction"
    | "matter"
    | "observation"
    | "requestForOwner"
    | "unit";
}[] = [
  { is: (id) => AppointmentId.safeParse(id).success, kind: "appointment" },
  {
    is: (id) => SubmittedRequestId.safeParse(id).success,
    kind: "requestForOwner",
  },
  { is: (id) => EpisodeId.safeParse(id).success, kind: "episode" },
  { is: (id) => InstructionId.safeParse(id).success, kind: "instruction" },
  {
    is: (id) =>
      MatterId.safeParse(id).success ||
      // A to-do item's key opens the matter holding it (life#2087).
      LedgerEntry.shape.id.safeParse(id).success,
    kind: "matter",
  },
  { is: (id) => ObservationId.safeParse(id).success, kind: "observation" },
  { is: (id) => UnitId.safeParse(id).success, kind: "unit" },
];

/** A ref's kind and parts, or why it is malformed. */
export function parseRef(id: string): Ref | { error: string } {
  if (isAskPage(id)) {
    return { id, kind: "ask" };
  }
  if (SUBJECT_PREFIX.test(id)) {
    const read = parseReadPartRef(id);
    return "error" in read ? read : { id, kind: "person", read: read.ref };
  }
  if (SOURCED.test(id)) {
    return parseSourcedRef(id);
  }
  const thread = THREAD.exec(id);
  if (thread?.[1] !== undefined) {
    return parseThreadRef(id, thread[1], thread[2]);
  }
  if (id.startsWith(FILE)) {
    return id.length > FILE.length
      ? { file: id.slice(FILE.length), id, kind: "file" }
      : { error: `"${id}" is not a file ref (file:<ref>)` };
  }
  if (id.startsWith(PAYMENTS)) {
    const [from = "", to = "", ...rest] = id.slice(PAYMENTS.length).split("/");
    return rest.length === 0 &&
      isRealDay(from) &&
      isRealDay(to) &&
      from <= to &&
      Date.parse(to) - Date.parse(from) < PAYMENT_DAYS_MAX * DAY
      ? { from, id, kind: "payments", to }
      : {
          error: `"${id}" is not a payments ref (payments-days:<from>/<to>, real days, from first, a year at most)`,
        };
  }
  if (id.startsWith(SLIP)) {
    const card = id.slice(SLIP.length);
    return SubmittedRequestId.safeParse(card).success
      ? { card, id, kind: "slip" }
      : { error: `"${id}" is not a slip ref (payment-slip:<dec_id>)` };
  }
  if (id.startsWith("visual:")) {
    const m = VISUAL.exec(id);
    if (!m) {
      return {
        error: `"${id}" is not a visual ref (visual:<entryId> or visual:<entryId>:<index>)`,
      };
    }
    return {
      entryId: Number(m[1]),
      id,
      index: m[2] === undefined ? 0 : Number(m[2]),
      kind: "visual",
    };
  }
  if (id.startsWith("question:")) {
    const m = QUESTION_REF.exec(id);
    if (!m) {
      return {
        error: `"${id}" is not a question ref (question:<entryId>)`,
      };
    }
    return {
      entryId: Number(m[1]),
      id,
      kind: "question",
    };
  }
  const form = BY_FORM.find((f) => f.is(id));
  if (form) {
    return { id, kind: form.kind };
  }
  const turn = parseTurnRef(id);
  if (turn) {
    return { id, kind: "turn", ...turn };
  }
  return id.trim() === id && id !== ""
    ? { id, kind: "conversation" }
    : { error: `"${id}" is not a ref` };
}

/** A matter's thread ref: its head a matter's id or a step's, `before` a day. */
function parseThreadRef(
  id: string,
  matter: string,
  before: string | undefined
): Ref | { error: string } {
  const head = BY_FORM.find((f) => f.is(matter))?.kind;
  if (head !== "matter" && head !== "observation") {
    return { error: `"${matter}" in "${id}" is not a matter's id` };
  }
  if (before !== undefined && !isDay(before)) {
    return { error: `before "${before}" in "${id}" is not a day (YYYY-MM-DD)` };
  }
  return { id, kind: "matter", thread: { before, matter } };
}

/** The `life:` destinations of a Markdown text's links and images (the phone opens both), as a Markdown reader finds them (never in code), percent-decoded, each once; a `life://` deep link is the app's, never a ref. */
export function lifeRefsOf(markdown: string) {
  const refs = new Set<string>();
  const add = (href: string) => {
    if (href.startsWith(LIFE) && !href.startsWith(`${LIFE}//`)) {
      try {
        refs.add(decodeURIComponent(href.slice(LIFE.length)));
      } catch {
        refs.add(href.slice(LIFE.length));
      }
    }
    return "";
  };
  Bun.markdown.render(markdown, {
    image: (_: unknown, { src }: { src: string }) => add(src),
    link: (_: unknown, { href }: { href: string }) => add(href),
  });
  return [...refs];
}

/** A card's `life:` links with their kinds, for the phone; worked out when read, never stored. A malformed one is left out, and a `question:` ref, which agents alone open. */
export const lifeLinksOf = (context: string | null) =>
  lifeRefsOf(context ?? "").flatMap((ref) => {
    const r = parseRef(ref);
    return "error" in r || r.kind === "question" ? [] : [{ kind: r.kind, ref }];
  });

/** A card as he is shown it: its `life:` links (`lifeLinksOf`), each option's answer icon (`answerIconOf`) and role (`optionRoleOf`) and its draft's chat by a name, never an account id (`shownRecipientOf`), worked out when read. Pure. */
export const shownCardOf = <
  O extends Parameters<typeof answerIconOf>[0] & { id: string; label: string },
  C extends {
    context: string | null;
    doneSeenBy?: "access" | "payment" | "tap";
    group?: RequestForOwnerGroup | null;
    plan?: unknown;
    draft?: { chat?: string; to?: string } | null;
    options: readonly O[];
  },
>(
  card: C & { options: readonly O[] }
) => ({
  ...card,
  ...(card.draft !== null &&
  card.draft !== undefined &&
  typeof card.draft.to === "string" &&
  card.draft.to !== ""
    ? {
        draft: {
          ...card.draft,
          to: shownRecipientOf({ chat: card.draft.chat, to: card.draft.to }),
        },
      }
    : {}),
  lifeLinks: lifeLinksOf(card.context),
  options: card.options.map((o) => {
    const icon = answerIconOf(o);
    const shown = icon ? { ...o, icon } : o;
    const role = optionRoleOf(card, shown);
    return role ? { ...shown, role } : shown;
  }),
});

/**
 * Full `life://open?kind=…&ref=…` deep link that opens `ref` in the Life app, deriving `kind` from `SubjectRef` /
 * `parseRef` alone. Returns `null` for malformed refs, `ask/<page>` docs pages, and `question:<entryId>` refs (which are not app items). Pure.
 */
export function deepLinkOf(ref: string): string | null {
  if (SubjectRef.safeParse(ref).success) {
    return `life://open?${new URLSearchParams({ kind: "person", ref }).toString()}`;
  }
  const parsed = parseRef(ref);
  if (
    "error" in parsed ||
    parsed.kind === "ask" ||
    parsed.kind === "question"
  ) {
    return null;
  }
  return `life://open?${new URLSearchParams({ kind: parsed.kind, ref }).toString()}`;
}

/**
 * Full `life://open?kind=requestForOwner&ref=…` deep link for any ask or card ref (`dec_…`, `fix:…`, `move:…`, `obs_…`,
 * `person:inf_…`, a `matter_…` "looks done" check): stamps `kind=requestForOwner` so the phone always routes it to `.ask` even on
 * a cold launch before `ThreadRequests` has loaded. Pure.
 */
export function askDeepLinkOf(ref: string): string {
  return `life://open?${new URLSearchParams({ kind: "requestForOwner", ref }).toString()}`;
}

/** Why a deletion may not name a ref: a person, a project or an area is his directory's, and that has its own door. */
export const deletionRefusalOf = (id: string) =>
  SUBJECT_PREFIX.test(id)
    ? `${id} is his directory's, not memory's: change it with change_directory_entry`
    : null;

/** Kinds that are Life's own reading of someone's words (a fact, an episode, an appointment, a page, a card, a matter), never the words. */
const DERIVED_KINDS = new Set<RefKind>([
  "appointment",
  "ask",
  "requestForOwner",
  "episode",
  "instruction",
  "observation",
  "person",
]);

/**
 * Whether a source ref names Life's own reading rather than someone's words or a record: a matter (a to-do item's key
 * is his own record), a thread, or a derived kind. A malformed ref is never raw. Pure.
 */
export function isDerivedRefOf(id: string): boolean {
  const ref = parseRef(id);
  if ("error" in ref) {
    return true;
  }
  if (ref.kind === "matter") {
    return ref.thread !== undefined || MatterId.safeParse(id).success;
  }
  return DERIVED_KINDS.has(ref.kind);
}

/** `text` with each link to a record down to its words, for where no link can be drawn. */
export const linkWordsOf = (text: string) =>
  text.replaceAll(/\[([^\]]*)\]\(life:[^)]*\)/gu, "$1");

export { SubmittedRequestId, latestInUseOf } from "./ref-kinds";
