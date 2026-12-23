import { join } from "node:path";

import { clock, DAY, MIN } from "../../core/clock";
import { filesIn, readJson } from "../../core/files";
import { digest } from "../../core/hash";
import type { CommunicationStyleLine } from "../../records/communication-style";
import { CommunicationStyle } from "../../records/communication-style";
import { storedRecordOf } from "../../records/fields";
import type { Unit } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import { isHiddenUntilRedone, shownKeyOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { chatRefOf } from "../refs/refs";
import { COMMUNICATION_STYLES } from "../store/memory-paths";
import { kindOf } from "../units/sources";
import { PERSON } from "../units/units";
import { REBUILD_AFTER } from "./style-samples";
import type { StyleRef } from "./style-targets";
import { readCanonicalChatRef } from "./style-targets";
import { readStyleWants } from "./style-wants";

/** A style's file: a person's by their id, a chat's (`chat:…`) and an address's (`mail:…`) by the digest of their ref. */
export const communicationStylePath = (ref: StyleRef) =>
  ref.startsWith("person:")
    ? join(COMMUNICATION_STYLES, `${ref.slice("person:".length)}.json`)
    : join(
        COMMUNICATION_STYLES,
        `${ref.startsWith("chat:") ? "chat" : "mail"}-${digest("sha256", ref, 8)}.json`
      );

/**
 * A stored style, or undefined when there is none (or it is in the 6 Nov shape), or when he deleted words it could have
 * been read from since: its lines quote messages, so it shows again only once made again. An unknown shape throws.
 */
export const readStyleOf = (ref: StyleRef) => {
  const style = storedRecordOf(
    CommunicationStyle,
    readJson(communicationStylePath(ref))
  );
  return style &&
    isHiddenUntilRedone(
      shownKeyOf.communicationStyle(style.page),
      style.built,
      deletionsNow()
    )
    ? undefined
    : style;
};

/**
 * Whether the style of `page` could have been read from `unit` (its people as they are now, `unitNow`). A mail, or a
 * chat-day naming no one he knows (his own messages alone don't say to whom), could be any person's: one hidden too
 * many costs a call, one too few shows words he deleted.
 */
export function couldStyleHoldUnit(page: StyleRef, unit: Unit) {
  const kind = kindOf(unit.source);
  if (kind === "mail") {
    return !page.startsWith("chat:");
  }
  if (kind !== "chat") {
    return false;
  }
  return page.startsWith("chat:")
    ? page === readCanonicalChatRef(chatRefOf(unit.source, unit.key))
    : PERSON.test(page) &&
        (unit.people.includes(page) ||
          !unit.people.some((p) => PERSON.test(p) && p !== OWNER));
}

/** The stored styles' keys (`shownKeyOf`) that `units` could have been read into. */
export const readStylesHolding = async (units: readonly Unit[]) =>
  units.length === 0
    ? []
    : (await filesIn(COMMUNICATION_STYLES, ".json")).flatMap((f) => {
        const style = storedRecordOf(
          CommunicationStyle,
          readJson(join(COMMUNICATION_STYLES, f))
        );
        return style && units.some((u) => couldStyleHoldUnit(style.page, u))
          ? [shownKeyOf.communicationStyle(style.page)]
          : [];
      });

/** A style's digest: what an agent's draft names (`styleDigest`), changed whenever its lines change. */
export const styleDigestOf = (lines: readonly CommunicationStyleLine[]) =>
  digest("sha256", JSON.stringify(lines), 12);

/** A style as a draft takes it: its digest and lines; `"none"` with no lines where no writing exists yet. */
export interface ChatStyleRead {
  digest: string;
  lines: CommunicationStyleLine[];
}

export const NO_STYLE: ChatStyleRead = { digest: "none", lines: [] };

/** A style as a reader shows it: read, or wanted and being made by `host/watcher/style-refresh.ts`. */
export type StyleNow = ChatStyleRead | { state: "being made" };

export const isBeingMade = (s: StyleNow): s is { state: "being made" } =>
  "state" in s;

/**
 * How long drafts wait on a want (`being made`). Past it, a want not made yet (its calls failed, or a run held the lock)
 * no longer holds them: they take the stored style or `"none"`, and no other want for its ref is appended while it is
 * kept (`WANT_KEPT`).
 */
const DRAFTS_WAIT = 30 * MIN;

/** A style as stored now, a pure read: its digest and lines, `being made` while wanted (`DRAFTS_WAIT`), else `"none"`. */
export function styleForChat(
  ref: StyleRef,
  wants = readStyleWants,
  now = clock()
): StyleNow {
  const lines = readStyleOf(ref)?.lines ?? [];
  if (lines.length > 0) {
    return { digest: styleDigestOf(lines), lines };
  }
  return wants().some(
    (w) => w.ref === ref && now.getTime() - Date.parse(w.at) < DRAFTS_WAIT
  )
    ? { state: "being made" }
    : NO_STYLE;
}

/** Style lines as `now` shows them: each writer's, with its first quote. Nothing when there is none. */
export const communicationStyleBlock = (lines: CommunicationStyleLine[]) =>
  lines.length > 0
    ? [
        `How you write to them and how they write to you (read every ${REBUILD_AFTER / DAY} days from your latest messages; follow yours when drafting):`,
        ...lines.map((l) => {
          const [q] = l.quotes;
          return `- ${l.writer === "owner" ? "you" : "they"}${l.kind ? `, ${l.kind}` : ""}${l.source ? ` (${l.source})` : ""}: ${l.text}${q ? ` E.g. "${q.text}"` : ""}`;
        }),
        "",
      ]
    : [];

/** A style's head as a reader shows it: its digest, or that it is being made. */
export const styleHeadOf = (s: StyleNow) =>
  isBeingMade(s)
    ? "(its communication style is being made)"
    : `(styleDigest: ${s.digest})`;

/** One named style's state head and, when ready, its writing lines. */
export function communicationStyleLinesOf(subject: string, style: StyleNow) {
  return [
    `${subject} ${styleHeadOf(style)}:`,
    ...(isBeingMade(style) ? [] : communicationStyleBlock(style.lines)),
  ];
}

/** The communication styles of people `refs`, each headed by the person's name and its digest (`none` with no writing), or that it is being made. */
export const communicationStylesOf = (
  refs: readonly string[],
  nameOf: (ref: string) => string
) =>
  refs.flatMap((ref) =>
    communicationStyleLinesOf(`With ${nameOf(ref)}`, styleForChat(ref))
  );
