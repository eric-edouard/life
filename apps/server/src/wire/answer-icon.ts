import { z } from "zod";

import type { RequestForOwnerGroup } from "../core/request-for-owner-group";

// An answer icon (docs/glossary.md): the icon on one answer of a card, one key of this fixed set; the phone maps a key
// to its symbol and draws nothing for a key it doesn't know. An agent picks one for an option (`Option.icon`), never
// one of Life's acts (`LIFE_ACT_ICONS`): those say what Life itself does on his tap, so nothing else looks like them.
// A key is stored on an asked card's option, so removing or renaming one is a rename with its migration.

/** Life's acts: it sends the draft, writes the event, closes the step or looks for it done, starts an agent. */
export const LIFE_ACT_ICONS = [
  "send",
  "add_to_calendar",
  "done",
  "agent",
] as const;

/** Every key: Life's acts, then the ones an agent may pick (an array: the formatter sorts object keys). */
export const ANSWER_ICONS = [
  ...LIFE_ACT_ICONS,
  "start",
  "no",
  "later",
  "drop",
  "open",
  "person",
  "people",
  "organization",
  "link",
  "hide",
  "date",
  "place",
] as const;

export const AnswerIcon = z.enum(ANSWER_ICONS);
export type AnswerIcon = z.infer<typeof AnswerIcon>;

/** Whether `icon` is one of Life's acts, which only Life draws. */
export const isLifeActIcon = (icon: string) =>
  (LIFE_ACT_ICONS as readonly string[]).includes(icon);

/** An option's marks, as far as its icon goes (a request's `Option`, Life's own `OwnerAnswerOption`). */
interface Marked {
  adds?: true;
  ends?: "matter" | "step";
  icon?: AnswerIcon;
  looks?: true;
  outgoing?: true;
}

/**
 * The one rule for an answer's icon: Life's act when the option is one (sends, adds, looks), else the icon given (the
 * agent's, or Life's own pick on its cards), else the done check when it closes a step or matter. An `ends` option
 * keeps a given icon so a plain drop ("Drop it", which closes the matter unwanted) reads as one, not as done.
 */
export const answerIconOf = (o: Marked): AnswerIcon | undefined => {
  if (o.outgoing === true) {
    return "send";
  }
  if (o.adds === true) {
    return "add_to_calendar";
  }
  if (o.looks === true) {
    return "done";
  }
  if (o.icon !== undefined) {
    return o.icon;
  }
  if (o.ends !== undefined) {
    return "done";
  }
  return undefined;
};

/** What an option is to his app, so it reads no id or label (`option role`, docs/glossary.md). */
export type OptionRole =
  | "decline"
  | "discard"
  | "later"
  | "no-reply"
  | "not-yet"
  | "organization"
  | "put-off"
  | "run-check"
  | "send"
  | "show-on-computer"
  | "start";

/** Whether `role` is a put-off role (`later` or `put-off`), which always takes precedence over `plainNo`. */
export const isPutOffRole = (role?: OptionRole): boolean =>
  role === "later" || role === "put-off";

const PUT_OFF_IDS = new Set(["not-now", "wait"]);
const PUT_OFF_LABELS = new Set(["Later", "Not now", "Not yet"]);

interface OptionRoleCard {
  doneSeenBy?: "access" | "payment" | "tap";
  group?: RequestForOwnerGroup | null;
  plan?: unknown;
}

interface OptionRoleInput {
  closesReply?: true;
  discards?: true;
  icon?: string;
  id: string;
  label: string;
  looks?: true;
  outgoing?: true;
  role?: OptionRole;
}

const cardOptionRoleOf = (
  card: OptionRoleCard,
  o: OptionRoleInput
): OptionRole | undefined => {
  if (Boolean(card.plan) && (o.id === "start" || o.id === "decline")) {
    return o.id;
  }
  if (o.id === "start" && card.group === "your move") {
    return "start";
  }
  if (card.group === "name" && o.id === "organization") {
    return "organization";
  }
  if (
    (card.group === "your move" && o.id === "not-yet") ||
    (card.group === "ending" && o.id === "false")
  ) {
    return "not-yet";
  }
  if (card.group === "fix" && o.id === "run-check") {
    return "run-check";
  }
  if (
    (card.group === "fix" && o.id === "show-on-computer") ||
    (card.doneSeenBy === "access" && o.looks === true)
  ) {
    return "show-on-computer";
  }
  return undefined;
};

const optionOwnRoleOf = (o: OptionRoleInput): OptionRole | undefined => {
  if (o.discards === true) {
    return "discard";
  }
  if (o.closesReply === true || o.role === "no-reply") {
    return "no-reply";
  }
  if (o.id === "later") {
    return "later";
  }
  if (
    o.icon === "later" ||
    PUT_OFF_IDS.has(o.id) ||
    PUT_OFF_LABELS.has(o.label)
  ) {
    return "put-off";
  }
  return o.outgoing ? "send" : undefined;
};

/** The one rule for an option's role on the wire: a plan's start or decline, the start of a your move, a name card's organization, "Not yet" on a step or ending card, "Show on my computer" on a fix or access card, "Discard" (`discards` -> `discard`), Life's "No reply needed" (`closesReply` -> `no-reply`), the Later pick (`isLaterOptions` on his app's side), any other put-off (by icon, id or label), a send. Pure. */
export const optionRoleOf = (
  card: OptionRoleCard,
  o: OptionRoleInput
): OptionRole | undefined => cardOptionRoleOf(card, o) ?? optionOwnRoleOf(o);
