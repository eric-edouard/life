import type { Unit } from "../../records/unit";
import { kindOf } from "./sources";
import type { HandleFrom } from "./units";
import { conversationKeyOf, UNKNOWN } from "./units";

/**
 * A unit as every reader of its people sees it today: each mapped by `refOf` (its units keep them unresolved), a mail's
 * senders no one knows left out (lists and shops, not people).
 */
export const unitNow = <U extends Unit>(
  u: U,
  refOf: (ref: string, from?: HandleFrom, inConversation?: string) => string
): U => ({
  ...u,
  people: u.people
    .map((p) => refOf(p, u.source, conversationKeyOf(u)))
    .filter((p) => !(p.startsWith(UNKNOWN) && kindOf(u.source) === "mail")),
});
