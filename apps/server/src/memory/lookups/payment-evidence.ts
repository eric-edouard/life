import { daysBefore } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type {
  PaymentCardNeed,
  PaymentEvidenceCard,
  PaymentQrNeed,
  PaymentTextNeed,
} from "../asks/payment-card-prose";
import {
  isAccountNeed,
  isPaymentCard,
  isQrNeed,
  isTextNeed,
  needExtraProseOf,
  ownerProseFieldsOf,
  sanitizeDraft,
  sanitizeField,
  sanitizeOptions,
  sanitizePlanAndEdits,
} from "../asks/payment-card-prose";
import type { AccountCheck } from "../asks/payment-text";
import {
  bankDetailsInTextOf,
  hasAffirmativeAccountInText,
  hasExplicitBankCue,
  isAccountRepudiatedInText,
  isPureReferenceTextNeed,
  parseIbanCandidate,
  proseAccountChecksOf,
} from "../asks/payment-text";
import { deletionsNow } from "../corrections/corrections";
import { isDeleted } from "../corrections/deletions";
import { lifeRefsOf, parseRef } from "../refs/refs";
import { readIndex } from "../store/read-index";
import { dayNow } from "../time/zone-store";
import { readUnitEventsOf } from "../units/build-units";
import { readMessageById } from "../units/message-by-id";
import { readFiles, showFiles } from "../units/read-files";
import { readUnitsFor } from "../units/read-units";
import { hasReader, sourceOf } from "../units/sources";

// Strict positive provenance for payment details (`account`, `qr` needs) on submitted owner-request cards:
// every account number and QR code must be backed by a cited, readable, non-deleted Life message, attachment,
// unit or observation (fail closed on missing, deleted or unreadable sources). Synchronous so the open requests and matter
// readers preserve their synchronous contracts.

type LiveSource =
  | { ok: true; text: string }
  | { deleted?: true; ok: false; why: string };

interface ParentMessageRef {
  message: string;
  source: string;
}

interface IndexedObsSource {
  channel: string | null;
  id: string;
  ref: string | null;
  unit: string | null;
}

const RECENT_UNIT_DAYS = 7;

/** Account checks extracted from a `kind: "text"` need (both `label` and `text`, scoped to payment cards or explicit bank cues). */
const textNeedChecksOf = (
  need: PaymentTextNeed,
  isPayment: boolean
): AccountCheck[] => {
  const shouldIncludeNumbers = isPayment || hasExplicitBankCue(need);
  const labelChecks =
    need.label !== undefined && need.label.length > 0
      ? bankDetailsInTextOf(need.label, shouldIncludeNumbers).map(
          (number): AccountCheck => ({ number, requiresAccountCue: true })
        )
      : [];
  const isPureRef = isPureReferenceTextNeed(need);
  const textChecks = bankDetailsInTextOf(need.text, shouldIncludeNumbers).map(
    (number): AccountCheck => ({
      number,
      requiresAccountCue:
        !isPureRef || parseIbanCandidate(number) !== undefined,
    })
  );
  return [...labelChecks, ...textChecks];
};

/** Unstructured bank/account checks embedded in `text` needs (label + text) or owner-visible prose fields. */
const unstructuredChecksOf = (card: PaymentEvidenceCard): AccountCheck[] => {
  const payment = isPaymentCard(card);
  const textChecks = (card.needs ?? [])
    .filter(isTextNeed)
    .flatMap((n) => textNeedChecksOf(n, payment));
  const proseChecks = ownerProseFieldsOf(card).flatMap((text) =>
    proseAccountChecksOf(text, payment)
  );
  return [...textChecks, ...proseChecks];
};

/** Whether `card` carries any structured or unstructured payment details requiring live provenance. */
const hasPaymentEvidenceNeeds = (card: PaymentEvidenceCard): boolean =>
  card.needs?.some((n) => n.kind === "account" || n.kind === "qr") === true ||
  unstructuredChecksOf(card).length > 0;

/** Parent message ref(s) for a file ref whose backing message can be verified; empty when unverifiable (fail closed). */
const parentMessageRefsOfFile = (fileRef: string): ParentMessageRef[] => {
  if (fileRef.startsWith("whatsapp:")) {
    return [{ message: fileRef, source: "whatsapp" }];
  }
  if (!fileRef.startsWith("gmail:")) {
    return [];
  }
  const hash = fileRef.indexOf("#");
  const base = hash === -1 ? fileRef : fileRef.slice(0, hash);
  const id = base.slice("gmail:".length);
  if (id.length === 0) {
    return [];
  }
  return id.startsWith("export:")
    ? [{ message: base, source: "gmail" }]
    : [
        { message: base, source: "gmail" },
        { message: `gmail:export:${id}`, source: "gmail" },
      ];
};

/** Reads a unit synchronously from its indexed day or the latest 7 stored local days. */
const readUnitNow = (id: string): Unit | undefined => {
  const today = dayNow();
  const recentDays = Array.from({ length: RECENT_UNIT_DAYS }, (_, i) =>
    daysBefore(today, i)
  );
  const [unit] = readUnitsFor([id], recentDays);
  return unit;
};

/** Extracts live non-deleted text from a unit's events, reporting deletion when all events were deleted. */
const liveTextOfUnitEvents = (id: string, all: SourceEvent[]): LiveSource => {
  const live = all.filter((e) => e.deleted !== true);
  if (live.length === 0) {
    const isDeletedUnit = all.some((e) => e.deleted === true);
    return {
      ...(isDeletedUnit ? { deleted: true as const } : {}),
      ok: false,
      why: isDeletedUnit
        ? `messages in unit ${id} were deleted`
        : `unit ${id} has no readable live messages`,
    };
  }
  const text = showFiles(live, readFiles())
    .map((e) => e.text)
    .join("\n");
  return { ok: true, text };
};

/** Live non-deleted text of a unit from its source, failing closed if the source is missing or throws. */
const readLiveUnitText = (id: string): LiveSource => {
  const unit = readUnitNow(id);
  if (unit === undefined) {
    return { ok: false, why: `no unit ${id}` };
  }
  const source = sourceOf(unit.source);
  if (source.kind === "voice" || !hasReader(source)) {
    return { ok: false, why: `unit ${id} has no readable live message source` };
  }
  try {
    return liveTextOfUnitEvents(id, readUnitEventsOf(unit, source));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, why: `unit ${id} could not be read: ${message}` };
  }
};

/** Live non-deleted text of one message ref via `readMessageById`. */
const readLiveMessageText = (
  ref: ParentMessageRef,
  label: string
): LiveSource => {
  const found = readMessageById(ref);
  if (!found.found) {
    return { ok: false, why: found.why };
  }
  if (found.event.deleted === true) {
    return { deleted: true, ok: false, why: `${label} was deleted` };
  }
  const [shown] = showFiles([found.event], readFiles());
  return { ok: true, text: shown?.text ?? found.event.text };
};

/** Checks one candidate parent message for a `file:` ref. */
const verifyFileParent = (
  parent: ParentMessageRef,
  fileRef: string,
  fileText: string
): LiveSource | undefined => {
  const found = readMessageById(parent);
  if (!found.found) {
    return undefined;
  }
  if (found.event.deleted === true) {
    return {
      deleted: true,
      ok: false,
      why: `file ${fileRef}'s message was deleted`,
    };
  }
  if (found.event.files?.some((f) => f.ref === fileRef) !== true) {
    return {
      ok: false,
      why: `file ${fileRef} is no longer attached to its message`,
    };
  }
  return { ok: true, text: fileText };
};

/** Fallback miss reason when none of a file's candidate parent messages opened. */
const missingFileParentOf = (
  parents: readonly ParentMessageRef[],
  fileRef: string
): LiveSource => {
  const [firstParent] = parents;
  const fallback =
    firstParent === undefined ? undefined : readMessageById(firstParent);
  return {
    ok: false,
    why:
      fallback === undefined || fallback.found
        ? `no message for file ${fileRef}`
        : fallback.why,
  };
};

/** Live non-deleted text of a single `file:` ref, verifying both `files.jsonl` and its backing parent message. */
const readLiveFileText = (fileRef: string): LiveSource => {
  const entry = readFiles().get(fileRef);
  if (entry === undefined) {
    return { ok: false, why: `no readable file ${fileRef}` };
  }
  const parents = parentMessageRefsOfFile(fileRef);
  if (parents.length === 0) {
    return {
      ok: false,
      why: `file ${fileRef} cannot be verified against a live message; cite its message (life:msg:...) instead`,
    };
  }
  const fileText = [entry.description, entry.text]
    .filter((s): s is string => s !== undefined && s.length > 0)
    .join("\n");
  const verified = parents
    .map((parent) => verifyFileParent(parent, fileRef, fileText))
    .find((res): res is LiveSource => res !== undefined);
  return verified ?? missingFileParentOf(parents, fileRef);
};

/** Live non-deleted text of an `obs_` ref via its indexed source message or unit (never trusting deleted sources). */
const readLiveObservationText = (id: string): LiveSource => {
  const obs =
    readIndex((db) =>
      db
        .query<IndexedObsSource, [string]>(
          "select id, channel, ref, unit from observations where id = ?"
        )
        .get(id)
    ) ?? undefined;
  const channel = obs?.channel ?? undefined;
  const ref = obs?.ref ?? undefined;
  const unit = obs?.unit ?? undefined;
  if (
    obs === undefined ||
    isDeleted({ channel, id: obs.id, ref: ref ?? "", unit }, deletionsNow())
  ) {
    return { ok: false, why: `observation ${id} is missing or deleted` };
  }
  if (
    channel !== undefined &&
    channel.length > 0 &&
    ref !== undefined &&
    ref.length > 0
  ) {
    return readLiveMessageText(
      { message: ref, source: channel },
      `observation ${id}'s source message`
    );
  }
  return unit !== undefined && unit.length > 0
    ? readLiveUnitText(unit)
    : { ok: false, why: `observation ${id} has no verifiable live source` };
};

/** Resolves a cited `life:` ref to its live, readable, non-deleted text; fails closed on deleted, unreadable or non-evidence refs. */
const readLiveSourceText = (rawRef: string): LiveSource => {
  const parsed = parseRef(rawRef);
  if ("error" in parsed) {
    return { ok: false, why: parsed.error };
  }
  switch (parsed.kind) {
    case "message":
      return readLiveMessageText(parsed, `message ${rawRef}`);
    case "file":
      return readLiveFileText(parsed.file);
    case "observation":
      return readLiveObservationText(parsed.id);
    case "unit":
      return readLiveUnitText(parsed.id);
    case "appointment":
    case "ask":
    case "chat":
    case "conversation":
    case "episode":
    case "instruction":
    case "matter":
    case "payments":
    case "person":
    case "question":
    case "requestForOwner":
    case "slip":
    case "turn":
    case "visual":
      break;
  }
  return {
    ok: false,
    why: `${rawRef} is not a message, file, unit or observation ref`,
  };
};

/** Verifies one QR need against its cited live non-deleted message/file ref (and verbatim payload when set). */
const qrNeedProblemOf = (
  qr: PaymentQrNeed,
  resolve: (ref: string) => LiveSource
): string | undefined => {
  if (qr.ref === undefined || qr.ref.length === 0) {
    return 'every `qr` need must cite its source message or file in `ref` (fetch("ask/qr"))';
  }
  const src = resolve(qr.ref);
  if (!src.ok) {
    return `the qr need's \`ref\` ${qr.ref} cannot be verified (${src.why}): read the live chat with \`read_chat_history\` and cite a non-deleted message or attachment`;
  }
  const payload = qr.payload?.trim();
  const isMismatched =
    qr.payload !== undefined &&
    (payload === undefined ||
      payload.length === 0 ||
      !src.text.includes(payload));
  return isMismatched
    ? `the qr need's \`payload\` does not match the live text of ${qr.ref}: copy the exact QR payload from a non-deleted message or attachment, or omit \`payload\``
    : undefined;
};

/** Formats why none of the resolved cited refs authenticated `account`. */
const missingAccountReasonOf = (
  account: AccountCheck,
  resolved: readonly LiveSource[],
  hasLive: boolean
): string => {
  if (!hasLive) {
    const firstFail = resolved.find(
      (r): r is Extract<LiveSource, { ok: false }> => !r.ok
    );
    return `payment account ${account.number} cannot be verified (${firstFail?.why ?? "source unreadable"}): cite a readable, non-deleted message or attachment`;
  }
  return `payment account ${account.number} was not found in the live non-deleted text of the cited source(s): cite the exact message or attachment that states it`;
};

/** Verifies one account check against live non-deleted affirmative, unrepudiated text of the card's cited refs. */
const accountNeedProblemOf = (
  account: AccountCheck,
  citedRefs: readonly string[],
  resolve: (ref: string) => LiveSource
): string | undefined => {
  if (citedRefs.length === 0) {
    return `payment account ${account.number} has no cited live source: link the non-deleted message, file, unit or observation in \`context\` as \`[words](life:msg:...)\``;
  }
  const resolved = citedRefs.map((ref) => resolve(ref));
  const deleted = resolved.find(
    (r): r is Extract<LiveSource, { ok: false }> => !r.ok && r.deleted === true
  );
  if (deleted !== undefined) {
    return `payment account ${account.number} cites a deleted source (${deleted.why}): cite only current non-deleted bank details`;
  }
  const live = resolved.filter(
    (r): r is Extract<LiveSource, { ok: true }> => r.ok
  );
  if (live.some((r) => isAccountRepudiatedInText(r.text, account.number))) {
    return `payment account ${account.number} is repudiated by a cited source: use only current unrepudiated bank details`;
  }
  return live.some((r) =>
    hasAffirmativeAccountInText(
      r.text,
      account.number,
      account.requiresAccountCue
    )
  )
    ? undefined
    : missingAccountReasonOf(account, resolved, live.length > 0);
};

/** Memoized source resolver for a single card provenance check. */
const sourceResolverOf = (): ((ref: string) => LiveSource) => {
  const cache = new Map<string, LiveSource>();
  return (ref: string): LiveSource => {
    const hit = cache.get(ref);
    if (hit !== undefined) {
      return hit;
    }
    const got = readLiveSourceText(ref);
    cache.set(ref, got);
    return got;
  };
};

/** Collects all deduplicated `life:` refs cited in `card.context` and `qr` needs. */
const citedRefsOf = (
  card: PaymentEvidenceCard,
  qrNeeds: readonly PaymentQrNeed[]
): string[] => [
  ...new Set([
    ...lifeRefsOf(card.context ?? ""),
    ...qrNeeds.flatMap((q) => (q.ref === undefined ? [] : [q.ref])),
  ]),
];

/** Whether a candidate bank detail string is affirmatively verified and unrepudiated across live resolved sources. */
const isVerifiedInLive = (
  detail: string,
  live: readonly Extract<LiveSource, { ok: true }>[],
  requiresAccountCue: boolean
): boolean =>
  live.every((r) => !isAccountRepudiatedInText(r.text, detail)) &&
  live.some((r) =>
    hasAffirmativeAccountInText(r.text, detail, requiresAccountCue)
  );

/** All structured and unstructured account numbers that must be backed by cited live evidence. */
const accountsToCheckOf = (card: PaymentEvidenceCard): AccountCheck[] => [
  ...(card.needs ?? []).filter(isAccountNeed).map((account): AccountCheck => ({
    number: account.number,
    requiresAccountCue: true,
  })),
  ...unstructuredChecksOf(card),
];

/**
 * Why a card's `account`, `qr` or unstructured payment details cannot be trusted from live Life evidence; undefined
 * when every payment detail is backed by a cited, readable, non-deleted source.
 */
const readPaymentEvidenceProblem = (
  card: PaymentEvidenceCard
): string | undefined => {
  if (card.origin === "typed" || !hasPaymentEvidenceNeeds(card)) {
    return undefined;
  }
  const qrNeeds = (card.needs ?? []).filter(isQrNeed);
  const resolve = sourceResolverOf();
  const qrProblem = qrNeeds
    .map((qr) => qrNeedProblemOf(qr, resolve))
    .find((p): p is string => p !== undefined);
  if (qrProblem !== undefined) {
    return qrProblem;
  }
  const citedRefs = citedRefsOf(card, qrNeeds);
  return accountsToCheckOf(card)
    .map((account) => accountNeedProblemOf(account, citedRefs, resolve))
    .find((p): p is string => p !== undefined);
};

/** Whether a single need on a closed card stays safe to display after provenance checking. */
const isSafeClosedNeed = (
  need: PaymentCardNeed,
  ctx: {
    citedRefs: readonly string[];
    isPayment: boolean;
    live: readonly Extract<LiveSource, { ok: true }>[];
    resolve: (ref: string) => LiveSource;
  }
): boolean => {
  if (isQrNeed(need)) {
    const sourceChecks =
      need.source === undefined
        ? []
        : proseAccountChecksOf(need.source, ctx.isPayment);
    return (
      qrNeedProblemOf(need, ctx.resolve) === undefined &&
      sourceChecks.every((c) =>
        isVerifiedInLive(c.number, ctx.live, c.requiresAccountCue)
      )
    );
  }
  if (isAccountNeed(need)) {
    const extraChecks = needExtraProseOf(need).flatMap((s) =>
      proseAccountChecksOf(s, ctx.isPayment)
    );
    return (
      accountNeedProblemOf(
        { number: need.number, requiresAccountCue: true },
        ctx.citedRefs,
        ctx.resolve
      ) === undefined &&
      extraChecks.every((c) =>
        isVerifiedInLive(c.number, ctx.live, c.requiresAccountCue)
      )
    );
  }
  if (isTextNeed(need)) {
    return textNeedChecksOf(need, ctx.isPayment).every((c) =>
      isVerifiedInLive(c.number, ctx.live, c.requiresAccountCue)
    );
  }
  return needExtraProseOf(need)
    .flatMap((s) => proseAccountChecksOf(s, ctx.isPayment))
    .every((c) => isVerifiedInLive(c.number, ctx.live, c.requiresAccountCue));
};

/**
 * Strips unverified payment details (`account`, `qr`, bank `text` needs and unverified prose account numbers across
 * `context`, `question`, `title`, `ask`, `plan`, `gathered`, `edits`, `onSilence`, `draft` and `options[].label`)
 * from a closed card whose source was deleted or cannot be verified, preserving the card and its historical outcome.
 */
const withoutUnsafePaymentDetails = <T extends PaymentEvidenceCard>(
  card: T
): T => {
  if (readPaymentEvidenceProblem(card) === undefined) {
    return card;
  }
  const qrNeeds = (card.needs ?? []).filter(isQrNeed);
  const resolve = sourceResolverOf();
  const citedRefs = citedRefsOf(card, qrNeeds);
  const live = citedRefs
    .map((ref) => resolve(ref))
    .filter((r): r is Extract<LiveSource, { ok: true }> => r.ok);
  const isPayment = isPaymentCard(card);
  const isVerified = (number: string, requiresAccountCue: boolean): boolean =>
    isVerifiedInLive(number, live, requiresAccountCue);
  const needCtx = { citedRefs, isPayment, live, resolve };
  return {
    ...card,
    ...sanitizePlanAndEdits(card, isPayment, isVerified),
    ...(card.ask === undefined
      ? {}
      : { ask: sanitizeField(card.ask, isPayment, isVerified) }),
    ...(card.context === undefined
      ? {}
      : { context: sanitizeField(card.context, isPayment, isVerified) }),
    ...(card.draft === undefined
      ? {}
      : { draft: sanitizeDraft(card.draft, isPayment, isVerified) }),
    ...(card.needs === undefined
      ? {}
      : {
          needs: card.needs.filter((n) => isSafeClosedNeed(n, needCtx)),
        }),
    ...(card.options === undefined
      ? {}
      : { options: sanitizeOptions(card.options, isPayment, isVerified) }),
    ...(card.question === undefined
      ? {}
      : { question: sanitizeField(card.question, isPayment, isVerified) }),
    ...(card.title === undefined
      ? {}
      : { title: sanitizeField(card.title, isPayment, isVerified) }),
  };
};

export type { PaymentEvidenceCard } from "../asks/payment-card-prose";
export { readPaymentEvidenceProblem, withoutUnsafePaymentDetails };
