import "./only-in-tests";
import { OWNER_REQUESTS_VERSION } from "../memory/owner-requests/submitted-request-events";
import type { SubmittedRequestForOwner } from "../memory/owner-requests/submitted-request-events";

/** An open card of Life's holding a LINE draft into `!ana`, as read: Send or Discard. Made up. */
export const draftCardFixture = (
  id: string,
  over: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner => ({
  asker: "life",
  at: "2026-12-24T09:08:00.000Z",
  context: "",
  deadline: "2026-12-24T09:59:00.000Z",
  draft: { channel: "line", chat: "!ana", text: `Draft of ${id}`, to: "Ana" },
  id,
  kind: "asked",
  links: [],
  onSilence: null,
  options: [
    { id: "send", label: "Send", outgoing: true },
    { discards: true, id: "discard", label: "Discard" },
  ],
  question: `Send ${id}?`,
  schemaVersion: OWNER_REQUESTS_VERSION,
  state: "open",
  title: id,
  ...over,
});

/** The owner's pick of `option` on card `id`, from his app. */
export const pickedFixture = (
  id: string,
  option: string,
  at: string
): NonNullable<SubmittedRequestForOwner["answer"]> => ({
  at,
  id,
  kind: "answered",
  options: [option],
  schemaVersion: OWNER_REQUESTS_VERSION,
  via: "connector",
});

/** Card `id` withdrawn, as its line is stored. */
export const withdrawnFixture = (
  id: string,
  at: string,
  over: Partial<NonNullable<SubmittedRequestForOwner["withdrawn"]>> = {}
): NonNullable<SubmittedRequestForOwner["withdrawn"]> => ({
  at,
  id,
  kind: "withdrawn",
  schemaVersion: OWNER_REQUESTS_VERSION,
  why: "over",
  ...over,
});
