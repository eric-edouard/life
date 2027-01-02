import { MIN } from "../../core/clock";
import { eventKey } from "../../records/source";
import type { Unit } from "../../records/unit";
import { holdsName } from "../identity/unit-names";
import type { Evidence } from "../units/gather";
import { isDirect, kindOf, sourceOf } from "../units/sources";
import { isAutomatedOf, isOneTimeCodeOf } from "../units/unit-rules";
import type { Built } from "../units/units";
import { isAgentReport } from "../units/units";

// The arrival gate (docs/glossary.md): which of today's units hold an arrival (new lines no read has shown) worth the
// arrival reader now. Model-free and pure: it decides *when* a unit is read, never *whether*; a unit it holds back waits
// for the night, which screens it with the rules off (`screenHeldArrivals`).

/** A chat is still being written while its last line is this recent… */
export const ARRIVAL_QUIET = 2 * MIN;
/** …unless its first unread line has waited this long. */
export const ARRIVAL_AT_MOST = 10 * MIN;

/** What a caller already holds: the message keys a read has shown, and who he is. */
export interface ArrivalReads {
  /** His name and aliases: a group's line that names him is for him. */
  ownerNames: string[];
  /** The keys (`eventKey`) of the messages a read has shown, or that wait for their file's line. */
  read: ReadonlySet<string>;
}

export type GateAnswer =
  | { due: true; fresh: Built["messages"]; unit: Built }
  | { unit: Built; wait: string };

interface Seen {
  b: Built;
  fresh: Built["messages"];
  now: number;
  read: ArrivalReads;
}

/**
 * Arrivals the reader reads: conversations, in chats and mail (voice waits for a measured cut of its own; notes,
 * imports, activity and a retired source's threads are the night's: nothing new comes from it).
 */
const ARRIVING = new Set(["chat", "mail"]);
export const isArriving = (source: Unit["source"]) =>
  ARRIVING.has(kindOf(source)) && !sourceOf(source).retired;

/** Through whatever the rules below say: his words to Life. */
const isAlwaysThrough = ({ b }: Seen) => Boolean(b.unit.marked?.length);

/**
 * The lines a read may show, per message: excludes already-read messages, agent reports, automated noise, and
 * reactions, while keeping unread messages from others even when he sent a quick partial reply in the same window so
 * coherent exchanges and explicit watches never miss prior lines.
 */
function freshOf(b: Built, read: ArrivalReads) {
  return b.messages.filter(
    (m) =>
      !(
        m.reaction !== undefined ||
        read.read.has(eventKey({ id: m.id, source: b.unit.source })) ||
        isAgentReport(m.sender) ||
        isAutomatedOf(m, b.unit)
      )
  );
}

export function isGroupChat(b: Built) {
  if (kindOf(b.unit.source) !== "chat") {
    return false;
  }
  const others = new Set(
    b.messages.filter((m) => !m.fromMe).map((m) => m.sender)
  );
  return !isDirect(b.unit.source, b.unit.key, others.size);
}

/** The proactive-core plan's layer 1 (its 3.3), in order: the first rule that matches holds the unit for the night. */
const RULES: [string, (s: Seen) => boolean][] = [
  [
    "still-written",
    ({ b, fresh, now }) =>
      now - Date.parse(b.unit.end) < ARRIVAL_QUIET &&
      now - Date.parse(fresh[0]?.at ?? b.unit.end) < ARRIVAL_AT_MOST,
  ],
  [
    "group-not-his",
    ({ b, fresh, read }) =>
      isGroupChat(b) &&
      b.messages.every((m) => !m.fromMe) &&
      fresh.every((m) => !holdsName(m.text, read.ownerNames)),
  ],
];

/**
 * For each unit, whether it is due at `now` (with its unread messages) or which rule holds it for the night. At `night`,
 * the rules below hold nothing: the night screens what the day held (`screenHeldArrivals`).
 */
export function arrivalsDue(
  { built }: Pick<Evidence, "built">,
  read: ArrivalReads,
  now: Date,
  night = false
): GateAnswer[] {
  return built.map((b): GateAnswer => {
    const fresh = freshOf(b, read);
    const wait = waitOf({ b, fresh, now: now.getTime(), read }, night);
    return typeof wait === "string" && wait !== ""
      ? { unit: b, wait }
      : { due: true, fresh, unit: b };
  });
}

/** Unit drops allowed through to the hits-only meaning call (`life-output`, `not-kept`, `duplicate`, `one-time-code` stay out). */
const MEANING_ALLOWED_DROPS = new Set(["automated", "newsletter", "too-short"]);

/**
 * Lines the arrival gate skips today (automated/newsletter/too-short units, agent reports, automated mail, and
 * `group-not-his` chats) that are at or after `since`: read by a hits-only meaning call while a meaning wait is open.
 * One-time login codes are always excluded, even inside mixed threads or chats. Never opens or changes a matter.
 */
export function skippedForMeaningOf(
  { built }: Pick<Evidence, "built">,
  due: readonly GateAnswer[],
  sinceMs: number
): { messages: Built["messages"]; unit: Built }[] {
  const heldGroups = new Set(
    due
      .filter((a) => "wait" in a && a.wait === "group-not-his")
      .map((a) => a.unit)
  );
  const out: { messages: Built["messages"]; unit: Built }[] = [];
  for (const b of built) {
    if (
      !isArriving(b.unit.source) ||
      (b.unit.drop !== undefined && !MEANING_ALLOWED_DROPS.has(b.unit.drop))
    ) {
      continue;
    }
    const isDroppedForMeaning = b.unit.drop !== undefined;
    const isGroupHeld = heldGroups.has(b);
    const messages = b.messages.filter(
      (m) =>
        !m.reaction &&
        Date.parse(m.at) >= sinceMs &&
        !isOneTimeCodeOf(m, b.unit) &&
        (isDroppedForMeaning ||
          isGroupHeld ||
          isAgentReport(m.sender) ||
          isAutomatedOf(m, b.unit))
    );
    if (messages.length > 0) {
      out.push({ messages, unit: b });
    }
  }
  return out;
}

const EMOJI_ONLY = /^[\p{RGI_Emoji}\s]+$/v;
const TRAILING_STOPS = /[.!]+$/;
const LAUGH = /^(?:(?:ha){2,}h?|l+o+l+|5{3,})$/;
/** Words that close or only acknowledge a chat (case and trailing `.`/`!` folded); a laugh is matched below. */
const CLOSING_WORDS = new Set(
  "ok okay k kk thanks thx ty merci cool nice np ครับ ค่ะ โอเค".split(" ")
);
/** Whether a chat line asks nothing back: emoji only, or a closing word ("ok", "thanks", "haha", "555"). "Hey?" does. */
const isClosingLine = (text: string) => {
  const t = text.trim().toLowerCase().replace(TRAILING_STOPS, "");
  return EMOJI_ONLY.test(t) || CLOSING_WORDS.has(t) || LAUGH.test(t);
};

/**
 * Whether a too-short unit is a nudge he owes an answer to: a direct chat whose fresh lines hold another person's (his
 * yes of 6 Dec 2026: "Hey?", a name, "??" after an unanswered question), one that is not only an emoji or a closing
 * word ("ok", "thanks": `isClosingLine`). The drop still stands for extraction.
 */
const isNudge = ({ b, fresh }: Seen) =>
  b.unit.drop === "too-short" &&
  kindOf(b.unit.source) === "chat" &&
  isDirect(
    b.unit.source,
    b.unit.key,
    new Set(b.messages.filter((m) => !m.fromMe).map((m) => m.sender)).size
  ) &&
  fresh.some((m) => !(m.fromMe || isClosingLine(m.text)));

/** The rule that holds a unit for the night, or nothing when it is due. */
function waitOf(seen: Seen, night: boolean) {
  if (
    typeof seen.b.unit.drop === "string" &&
    seen.b.unit.drop !== "" &&
    !isNudge(seen)
  ) {
    return "dropped";
  }
  if (!isArriving(seen.b.unit.source)) {
    return "night-only";
  }
  if (seen.fresh.length === 0) {
    return "nothing-new";
  }
  return night || isAlwaysThrough(seen)
    ? undefined
    : RULES.find(([, test]) => test(seen))?.[0];
}
