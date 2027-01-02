import { z } from "zod";

import { digest } from "../../core/hash";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { isoDateTime } from "../../records/fields";
import type { StoredDraft } from "../asks/draft";
import type { StoredReviewFile } from "../asks/review-files";
import type { EventCalendarTarget } from "./owner-request-add";
import type { RequestForOwner } from "./requests-for-owner";
import type { SendFailed } from "./submitted-request-events";

// The revision a card's answer names (`cardVersion`): the answer's schema, the version of a card's act-read fields, and
// the one refusal when the card moved since it was read.

/** Canonical key-sorted value for stable hashing independent of property order. */
const canonicalOf = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalOf);
  }
  if (value !== null && value !== undefined && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
        .map(([k, v]) => [k, canonicalOf(v)])
    );
  }
  return value;
};

/** Send-relevant payload of a draft: every field on `StoredDraft` minus display-only fields (`people`, `quoted` except for edits, `recent`, `styleDigest`, `translation`, `translations`). */
const draftVersionPayloadOf = ({
  people: _people,
  quoted,
  recent: _recent,
  styleDigest: _styleDigest,
  translation: _translation,
  translations: _translations,
  ...sent
}: StoredDraft) =>
  canonicalOf(
    sent.replacesMessage !== undefined && quoted ? { ...sent, quoted } : sent
  );

/** The send-relevant digest of `draft` alone (16 hex): what an answer stamps (`Answered.draftVersion`) and the send checks again just before it starts. */
export const draftVersionOf = (draft: StoredDraft) =>
  digest("sha256", JSON.stringify(draftVersionPayloadOf(draft)), 16);

/** Format of `RequestForOwner.cardVersion`: 16 lowercase hex chars from SHA-256 (`cardVersionOf`); a draft card's first `DRAFT_HALF` are its draft's alone. */
export const CARD_VERSION = /^[0-9a-f]{16}$/;

/** The hex chars of a draft card's `cardVersion` that cover only what acting on the draft approves (`draftApprovedOf`). */
const DRAFT_HALF = 8;

/**
 * Whether his answer is about the draft alone: one option that sends or discards it, closing and adding nothing, with
 * none of his words. Such an answer goes whatever else moved on the card.
 */
export const isDraftAloneAnswer = (
  card: {
    draft?: object | null;
    options: readonly {
      adds?: boolean;
      discards?: boolean;
      ends?: unknown;
      id: string;
      outgoing?: boolean;
    }[];
  },
  picked: readonly string[],
  note?: string
) => {
  if (!card.draft || picked.length !== 1 || (note ?? "") !== "") {
    return false;
  }
  const option = card.options.find((o) => o.id === picked[0]);
  return (
    option !== undefined &&
    (option.outgoing === true || option.discards === true) &&
    option.ends === undefined &&
    option.adds !== true
  );
};

/** Whether the version his answer names is not the card's `now`: by its draft's half when only the draft is acted on (`isDraftAlone`), else whole. None named is always stale. */
export const isStaleVersion = (
  named: string | undefined,
  now: string,
  isDraftAlone: boolean
) =>
  isDraftAlone
    ? named?.slice(0, DRAFT_HALF) !== now.slice(0, DRAFT_HALF)
    : named !== now;

/**
 * Refusal when the card's `cardVersion` changed between read and answer/edit (single stale refusal, read by MCP
 * `host/http/mcp.ts` -> Kit `MCPClient.swift` `MCPError.refused` -> `LifeStore+Actions.swift` which shows it and calls
 * `refreshItems()`, and by CLI `host/command.ts`).
 */
export const STALE_OWNER_REQUEST =
  "Not done: this card changed since you saw it; read it again.";
/** `STALE_OWNER_REQUEST`'s words, as `cardMoved` carries them (kind `card_moved`). */
export const STALE_WORDS = STALE_OWNER_REQUEST.slice("Not done: ".length);

/** Shared Zod fields for `answer_request_for_owner` (MCP) and `bun life memory answer-request-for-owner` (CLI). */
export const OwnerAnswerFields = {
  cardVersion: z
    .string()
    .regex(CARD_VERSION, "a 16-hex cardVersion")
    .optional()
    .describe(
      "The `cardVersion` of the card you read (required for acting answers and `edit`; checked on `revise` when sent; omitted for `later`, `undo`, `rate`)."
    ),
  excludeVoices: z
    .array(z.string().min(1).max(200))
    .max(50)
    .optional()
    .describe(
      "Voice keys from `clips[].voiceKey` (`<jobId> <speakerLabel>`) taken out as a different voice on a mixed voice card so they are left unnamed instead of joining this answer."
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
  ownerVerified: z
    .literal(true)
    .optional()
    .describe(
      "Set only after the paired phone or Mac app’s system identity check succeeds for this `verifiesOwner` option. Only the phone can confirm `unlocksHost`, after unlocking."
    ),
  person: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("person:<id>, or a name Life knows"),
  until: isoDateTime
    .optional()
    .describe(
      "With `later` or `not-yet`: {{owner}}'s own return time, in the future and strictly before any known deadline"
    ),
};

/** Whether `options` is a Later pick (`later` on any card), which needs no `cardVersion`. ("Not yet" is an acting answer and requires `cardVersion`.) */
export const isLaterOptions = (
  options: readonly string[],
  _group?: RequestForOwnerGroup
) => options.length === 1 && options[0] === "later";

/** Shared Zod input parser for acting answers (CLI `answer-request-for-owner` and direct callers); `answerRequestForOwner` enforces `cardVersion` at runtime. */
export const OwnerAnswerInput = z.object(OwnerAnswerFields).strict();

/** Act-relevant closure effect bound into `cardVersionOf` for one closing option (`ends`, `your move` done/drop, `ending` outdated). */
export interface RequestVersionClosure {
  action: "done" | "drop";
  matterId: string | null;
  matterOutcome: "closes_matter" | "keeps_matter_open" | "no_matter";
  optionId: string;
  stepRefs: readonly string[];
  todoItemRefs: readonly string[];
}

/** Act-only inputs outside `RequestForOwner`'s own fields that an acting answer reads (`cardVersionOf`). */
export interface RequestVersionAction {
  purchase?: import("../asks/purchase").Purchase;
  /** The account and calendar being approved, or null when no calendar is chosen. */
  eventTarget?: EventCalendarTarget | null;
  /** Persisted return time shown for `Not yet` / `Later`, when set and valid. */
  askAgainAt?: string | null;
  /** For `agent question`: the message that stopped its last send, read ids included (`sendBlockOf`). */
  blockedBy?: SendFailed["wrote"];
  /** For `fix:budget/*`: the current monthly budget cap that `raise` doubles. */
  budgetMonthly?: number;
  /** Per-option closure effects (step refs, linked to-dos, matter id and outcome) bound before the tap. */
  closures?: readonly RequestVersionClosure[];
  /** For `agent question` with `doneSeen`: `{ eventId, state }` of the payment/access look. */
  doneSeen?: { eventId?: string; state: string };
  /** For `ending`: the closing ref basis (`closingRefs[0].ref`). */
  endingBasis?: string;
  /** Bound review files whose bytes/metadata must match the revision the owner inspected. */
  reviewFiles?: readonly Pick<
    StoredReviewFile,
    | "changed"
    | "id"
    | "label"
    | "mime"
    | "name"
    | "optionId"
    | "sha256"
    | "size"
  >[];
}

const canonicalClosuresOf = (closures: readonly RequestVersionClosure[]) =>
  [...closures]
    .sort((a, b) => a.optionId.localeCompare(b.optionId))
    .map((c) => ({
      action: c.action,
      matterId: c.matterId,
      matterOutcome: c.matterOutcome,
      optionId: c.optionId,
      stepRefs: [...c.stepRefs].sort((a, b) => a.localeCompare(b)),
      todoItemRefs: [...c.todoItemRefs].sort((a, b) => a.localeCompare(b)),
    }));

/**
 * Deterministic version token of a card's act-read fields alone (never read-time fields like `title`, `context`,
 * `said`, `since`, `likelyPeople`, `needs`, `matter`, `onMatters`, or `draft.recent`). An unchanged card read at two
 * different times yields the same `cardVersion`. Always from the stored card, never as shown: a name drawn over an
 * account id must not move it. With a draft, its first half covers only what acting on that draft approves, so an
 * answer about the draft alone stands when the rest moved (`isStaleVersion`).
 */
export function cardVersionOf(
  d: Pick<
    RequestForOwner,
    "about" | "draft" | "goal" | "group" | "options" | "ref" | "subject"
  > & {
    askAgainAt?: string | null;
    reviewFiles?: readonly Pick<
      StoredReviewFile,
      | "changed"
      | "id"
      | "label"
      | "mime"
      | "name"
      | "optionId"
      | "sha256"
      | "size"
    >[];
    sendAt?: string | null;
  },
  act: RequestVersionAction = {}
): string {
  const askAgainAt = act.askAgainAt ?? d.askAgainAt;
  const reviewFiles = act.reviewFiles ?? d.reviewFiles;
  const ofDraft = {
    ...(act.blockedBy ? { blockedBy: act.blockedBy } : {}),
    draft: d.draft ? draftVersionPayloadOf(d.draft) : null,
    group: d.group,
    ref: d.ref,
    ...(reviewFiles && reviewFiles.length > 0
      ? {
          reviewFiles: reviewFiles.map((f) => ({
            ...(f.changed === undefined ? {} : { changed: f.changed }),
            id: f.id,
            ...(f.label === undefined ? {} : { label: f.label }),
            mime: f.mime,
            name: f.name,
            ...(f.optionId === undefined ? {} : { optionId: f.optionId }),
            sha256: f.sha256,
            size: f.size,
          })),
        }
      : {}),
    ...(d.sendAt !== undefined && d.sendAt !== null && d.sendAt !== ""
      ? { sendAt: d.sendAt }
      : {}),
  };
  const options = d.options.map((o) => ({
    ...(o.adds ? { adds: true } : {}),
    ...(o.ends ? { ends: o.ends } : {}),
    id: o.id,
    ...(o.looks ? { looks: true } : {}),
    ...(o.outgoing ? { outgoing: true } : {}),
    ...(o.pays ? { pays: true } : {}),
    ...(o.purchaseReport
      ? { purchaseReport: canonicalOf(o.purchaseReport) }
      : {}),
    ...(o.runsAdmin ? { runsAdmin: true } : {}),
    ...(o.showsComputer ? { showsComputer: true } : {}),
    ...(o.computerFocus ? { computerFocus: o.computerFocus } : {}),
    ...(o.signsIn ? { signsIn: true } : {}),
    ...(o.discards === true ? { discards: true } : {}),
    ...(o.unlocksHost ? { unlocksHost: true } : {}),
    ...(o.verifiesOwner ? { verifiesOwner: true } : {}),
  }));
  const whole = digest(
    "sha256",
    JSON.stringify({
      ...ofDraft,
      about: d.about,
      ...(act.purchase ? { purchase: canonicalOf(act.purchase) } : {}),
      ...(askAgainAt !== null && askAgainAt !== undefined && askAgainAt !== ""
        ? { askAgainAt }
        : {}),
      ...(act.budgetMonthly === undefined
        ? {}
        : { budgetMonthly: act.budgetMonthly }),
      ...(act.closures === undefined
        ? {}
        : { closures: canonicalClosuresOf(act.closures) }),
      ...(act.doneSeen ? { doneSeen: act.doneSeen } : {}),
      ...(act.eventTarget === undefined
        ? {}
        : { eventTarget: act.eventTarget }),
      ...(act.endingBasis === undefined
        ? {}
        : { endingBasis: act.endingBasis }),
      goal: d.goal,
      options,
      subject: d.subject,
    }),
    16
  );
  if (!d.draft) {
    return whole;
  }
  const draftHalf = digest(
    "sha256",
    JSON.stringify({
      ...ofDraft,
      options: options.filter(
        (o) => o.outgoing === true || o.discards === true
      ),
    }),
    DRAFT_HALF
  );
  return `${draftHalf}${whole.slice(DRAFT_HALF)}`;
}
