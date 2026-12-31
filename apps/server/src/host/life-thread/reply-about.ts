import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  isDiscardedOf,
  isHiddenByDeletion,
} from "../../memory/owner-requests/submitted-request-state";
import type { HiddenVisibilityNow } from "../../memory/reads/hidden-visibility";
import { isMailChannel } from "../../sources/shared/format-message";
import { hisOwnWordsOf, MainSessionScreen } from "../../wire/main-session-wire";
import { MatterId } from "../../wire/matter-id";
import { sentAtOf } from "./life-thread-items";

/** What a reply header can name, as his phones decode it. */
export const REPLY_ABOUT_KINDS = [
  "mail",
  "matter",
  "message",
  "person",
  "request",
] as const;

/** What his words were about, over them in his bubble (glossary, "reply header"): what it is, its state in a line, and what opens it. */
export interface ReplyAbout {
  kind: (typeof REPLY_ABOUT_KINDS)[number];
  line: string;
  ref: string;
  title: string;
}

/** What tells a page's reply headers apart: his requests as they stand, what he deleted and what he hid. */
export interface ReplyAboutReads {
  gone: ReadonlySet<string>;
  requests: ReadonlyMap<string, SubmittedRequestForOwner>;
  visibility:
    | Pick<
        HiddenVisibilityNow,
        "isMatterIdHidden" | "isRefHidden" | "isRequestHidden"
      >
    | undefined;
}

const REPLY_ABOUT_LINES = {
  mail: "Draft mail",
  matter: "Matter",
  message: "Draft message",
  person: "Person",
  request: "Request",
} as const satisfies Record<ReplyAbout["kind"], string>;

/** What was open as he wrote an entry, or nothing: a stored one that no longer reads never costs the page. */
const screenOf = (screen: string | null) =>
  screen === null
    ? undefined
    : MainSessionScreen.safeParse(JSON.parse(screen)).data;

/** The ref of what was open as he wrote an entry, or null. */
export const replyRefOnScreenOf = (screen: string | null): string | null =>
  screenOf(screen)?.open ?? null;

/** The title of what was open as he wrote an entry, which its header shows, or null. */
export const titleOnScreenOf = (screen: string | null) =>
  screenOf(screen)?.title ?? null;

const kindOf = (
  ref: string,
  d: SubmittedRequestForOwner | undefined
): ReplyAbout["kind"] => {
  if (MatterId.safeParse(ref).success) {
    return "matter";
  }
  if (ref.startsWith("person:")) {
    return "person";
  }
  if (!d?.draft) {
    return "request";
  }
  return isMailChannel(d.draft.channel ?? "mail") ? "mail" : "message";
};

/** How it stands, in the words his phones draw from his tap on (`RequestThreadItem.replyLine`, on each). */
const lineOf = (
  kind: ReplyAbout["kind"],
  d: SubmittedRequestForOwner | undefined
) => {
  if (d?.draft && sentAtOf(d)) {
    return "Sent";
  }
  if (d?.state === "scheduled") {
    return "Scheduled";
  }
  if (d?.state === "withdrawn" || d?.state === "lapsed") {
    return "No longer needed";
  }
  // Life saw it done, whether or not he had said so.
  if (d?.doneSeen?.state === "seen") {
    return "Done";
  }
  if (d?.answer) {
    return isDiscardedOf(d) ? "Discarded" : "Answered";
  }
  return REPLY_ABOUT_LINES[kind];
};

const isHidden = (
  ref: string,
  d: SubmittedRequestForOwner | undefined,
  visibility: ReplyAboutReads["visibility"]
) =>
  visibility !== undefined &&
  (visibility.isRefHidden(ref) ||
    visibility.isMatterIdHidden(ref) ||
    (d !== undefined &&
      visibility.isRequestHidden({
        draft: d.draft,
        matter:
          d.matter !== undefined && d.matter !== "" ? { id: d.matter } : null,
        subject: d.subject,
      })));

/**
 * An entry's words and, when he wrote them on an open request, matter or person, what they were about. His phone put
 * the title before his words ("About <title>: …"), and they are kept so: the phone draws the header in its place. One he
 * deleted or hid is not named at all.
 */
export function replyOf(
  e: Pick<ThreadEntryRow, "screen" | "words">,
  { gone, requests, visibility }: ReplyAboutReads
): { about?: ReplyAbout; words: string | null } {
  const { words } = e;
  const screen = screenOf(e.screen);
  const ref = screen?.open;
  const title = screen?.title;
  if (words === null || ref === undefined || title === undefined) {
    return { words };
  }
  const own = hisOwnWordsOf({ screen: { title }, words });
  const d = requests.get(ref);
  // A matter's words, and a request's on a matter, go with no "About": what was open says it.
  if (own === words && !d && !MatterId.safeParse(ref).success) {
    return { words };
  }
  if (
    gone.has(ref) ||
    (d !== undefined && isHiddenByDeletion(gone, d)) ||
    isHidden(ref, d, visibility)
  ) {
    return { words: own };
  }
  const kind = kindOf(ref, d);
  return { about: { kind, line: lineOf(kind, d), ref, title }, words };
}
