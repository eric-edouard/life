import { z } from "zod";
import { digest } from "../../core/hash";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { isoDateTime } from "../../records/fields";
import type { StoredDraft } from "../asks/draft";
import type { RequestForOwner } from "./requests-for-owner";

// The revision a card's answer names (`cardVersion`): the answer's schema, the version of a card's act-read fields, and
// the one refusal when the card moved since it was read.

/** Canonical key-sorted value for stable hashing independent of property order. */
const canonicalOf = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalOf);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
        .map(([k, v]) => [k, canonicalOf(v)])
    );
  }
  return value;
};

/** Send-relevant payload of a draft: every field on `StoredDraft` minus display-only fields (`people`, `quoted`, `recent`, `styleDigest`, `translation`, `translations`). */
const draftVersionPayloadOf = ({
  people: _people,
  quoted: _quoted,
  recent: _recent,
  styleDigest: _styleDigest,
  translation: _translation,
  translations: _translations,
  ...sent
}: StoredDraft) => canonicalOf(sent);

/** Format of `RequestForOwner.cardVersion`: 16 lowercase hex chars from SHA-256 (`cardVersionOf`). */
export const CARD_VERSION = /^[0-9a-f]{16}$/;

/**
 * Refusal when the card's `cardVersion` changed between read and answer/edit (single stale refusal, read by MCP
 * `host/http/mcp.ts` -> Kit `MCPClient.swift` `MCPError.refused` -> `LifeStore+Actions.swift` which shows it and calls
 * `refreshItems()`, and by CLI `host/command.ts`).
 */
export const STALE_DECISION =
  "Not done: this card changed since you saw it; read it again.";
/** `STALE_DECISION`'s words, as `cardMoved` carries them (kind `card_moved`). */
export const STALE_WORDS = STALE_DECISION.slice("Not done: ".length);

/** Shared Zod fields for `answer_request_for_owner` (MCP) and `bun life memory answer-decision` (CLI). */
export const OwnerAnswerFields = {
  cardVersion: z
    .string()
    .regex(CARD_VERSION, "a 16-hex cardVersion")
    .optional()
    .describe(
      "The `cardVersion` of the card you read (required for acting answers and `edit`; omitted for `later`, `revise`, `undo`, `rate`)."
    ),
  name: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "A new person's (or organization's) name, where the option takes a name"
    ),
  note: z.string().min(1).max(4000).optional(),
  options: z.array(z.string()).default([]),
  person: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("person:<id>, or a name Life knows"),
  until: isoDateTime
    .optional()
    .describe("With `later`: his own time, in the future"),
};

/** Whether `options` is a Later pick (`later` on any card, or `not-now` on a `your move` card), which needs no `cardVersion`. */
export const isLaterOptions = (
  options: readonly string[],
  group?: RequestForOwnerGroup
) =>
  options.length === 1 &&
  (options[0] === "later" ||
    ((group === undefined || group === "your move") &&
      options[0] === "not-now"));

/** Shared Zod input parser for acting answers (CLI `answer-decision` and direct callers); `answerRequestForOwner` enforces `cardVersion` at runtime. */
export const OwnerAnswerInput = z.object(OwnerAnswerFields).strict();

/** Act-only inputs outside `RequestForOwner`'s own fields that an acting answer reads (`cardVersionOf`). */
export interface RequestVersionAction {
  /** For `fix:budget/*`: the current monthly budget cap that `raise` doubles. */
  budgetMonthly?: number;
  /** For `ends: "matter"` or `your move`: open step refs that closing would end. */
  closingSteps?: readonly string[];
  /** For `agent question` with `doneSeen`: `{ eventId, state }` of the payment/access look. */
  doneSeen?: { eventId?: string; state: string };
  /** For `ending`: the closing ref basis (`closingRefs[0].ref`). */
  endingBasis?: string;
}

/**
 * Deterministic version token of a card's act-read fields alone (never read-time fields like `title`, `context`,
 * `said`, `since`, `likelyPeople`, `needs`, `matter`, `onMatters`, or `draft.recent`). An unchanged card read at two
 * different times yields the same `cardVersion`.
 */
export function cardVersionOf(
  d: Pick<
    RequestForOwner,
    "about" | "draft" | "goal" | "group" | "options" | "ref" | "subject"
  >,
  act: RequestVersionAction = {}
): string {
  return digest(
    "sha256",
    JSON.stringify({
      about: d.about,
      ...(act.budgetMonthly === undefined
        ? {}
        : { budgetMonthly: act.budgetMonthly }),
      ...(act.closingSteps === undefined
        ? {}
        : { closingSteps: [...act.closingSteps].sort() }),
      ...(act.doneSeen ? { doneSeen: act.doneSeen } : {}),
      draft: d.draft ? draftVersionPayloadOf(d.draft) : null,
      ...(act.endingBasis === undefined
        ? {}
        : { endingBasis: act.endingBasis }),
      goal: d.goal,
      group: d.group,
      options: d.options.map((o) => ({
        ...(o.adds ? { adds: true } : {}),
        ...(o.ends ? { ends: o.ends } : {}),
        id: o.id,
        ...(o.looks ? { looks: true } : {}),
        ...(o.outgoing ? { outgoing: true } : {}),
        ...(o.runs ? { runs: true } : {}),
      })),
      ref: d.ref,
      subject: d.subject,
    }),
    16
  );
}
