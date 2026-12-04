import { createHash } from "node:crypto";
import type { z } from "zod";
import { planRoleOf } from "./card-problems";
import {
  type Ask,
  CARD_SELF_CHECK,
  type DONE_SEEN_BY,
  type Option,
} from "./card-request";
import { doneSeenByOf } from "./decision-lines";
import { draftsOf, onlyDraftOf, type StoredDraft, sizeWords } from "./draft";
import { type HisMail, readHisMailTo } from "./draft-send";
import { needLineOf } from "./needs";

// The card preview: a card as his phone shows it, in text, handed to the asking agent before it is asked (the door's
// `request_decision`, his word of 22 Nov 2026: put yourself in his shoes, then ask whether that is the lightest way to
// put it) and returned as `shown` on connector `request_decision` calls. It mirrors the iOS app (`AskLook.swift`,
// `AskFullScreenView.swift`, `AskComponents.swift`, `DraftBlock.swift`, `Payment.swift`) without clipping, so the asker
// reads every word and knows which buttons are hidden or replaced on his phone. `scripts/card-preview-parity.test.ts`
// keeps this aligned with Swift.

/** The card's preview, refused in place of its ask until the asker repeats it with `digest` (`askCard`). */
export class CardPreview extends Error {
  readonly preview: string;
  readonly digest: string;
  constructor(preview: string, digest: string) {
    super(`Not asked yet: ${preview}`);
    this.preview = preview;
    this.digest = digest;
  }
}

/** The digest of a checked card and its drafts as Life resolved them (their chats' last messages included), with his own mail to them (`readHisMailTo`). */
export const cardDigestOf = (
  ask: z.infer<typeof Ask>,
  drafts: StoredDraft[],
  hisMail: readonly HisMail[] = []
) =>
  createHash("sha256")
    .update(JSON.stringify([ask, drafts, ...(hisMail.length ? [hisMail] : [])]))
    .digest("hex")
    .slice(0, 12);

/** Put-off option labels hidden on the phone in favor of its built-in Later button (`AskLook.swift`). */
const HIDDEN_PUTOFF_LABELS = new Set(["Not now", "Not yet"]);
/** Put-off option ids hidden on the phone in favor of its built-in Later button (`AskLook.swift`, `AskFullScreenView.swift`). */
const HIDDEN_PUTOFF_IDS = new Set(["wait", "not-now"]);

/** Why the phone hides `option` when the card opens, or undefined if it is drawn (`AskLook.shows`, `AskFullScreenView.answers`). */
const hiddenReasonOf = (
  option: z.infer<typeof Option>,
  isPaymentLookedFor: boolean
): string | undefined => {
  if (option.looks && isPaymentLookedFor) {
    return "Life watches his bank automatically and closes this when seen";
  }
  if (
    option.icon === "later" ||
    HIDDEN_PUTOFF_IDS.has(option.id) ||
    HIDDEN_PUTOFF_LABELS.has(option.label)
  ) {
    return "his phone shows its own Later button";
  }
};

/** Bank app card inferred on iOS from the first `account` need's `scheme` (`Payment.swift:bankApp`), suppressed only on legacy `start` plan cards (`filled?.role == .start`). */
const bankAppLineOf = (ask: z.infer<typeof Ask>): string | undefined => {
  if (
    ask.plan?.length &&
    ask.options.some((o) => planRoleOf(o.id) === "start")
  ) {
    return;
  }
  const scheme = ask.needs?.find((n) => n.kind === "account")?.scheme;
  if (scheme === "th_account" || scheme === "promptpay") {
    return "Bank app: K PLUS (Pay here, then come back)";
  }
  if (scheme === "iban" || scheme === "swift") {
    return "Bank app: Revolut (Pay here, then come back)";
  }
};

/** Muted footer line the phone draws under the card body (`AskLook.swift:foot`). */
const footerLineOf = (
  ask: z.infer<typeof Ask>,
  isPaymentLookedFor: boolean
): string | undefined => {
  if (ask.options.some((o) => o.adds)) {
    return "Footer: Add: it goes in your calendar with these reminders.";
  }
  if (ask.options.some((o) => o.runs)) {
    return "Footer: I search once and stop at the limit.";
  }
  if (isPaymentLookedFor) {
    return "Footer: Pay it your way. I see it in your bank and close this.";
  }
};

/** The draft as its block shows it: the chat, its last messages, the message replied to, then the draft (`DraftBlock.swift`). */
const draftLinesOf = (d: StoredDraft) => [
  `Draft to ${d.to}${d.people ? ` (${d.people} people)` : ""} on ${d.channel}:`,
  ...(d.recent ?? []).map(
    (m) =>
      `  ${m.sender.name}, ${m.at.slice(0, 16)}: ${m.text ?? m.file?.name ?? ""}`
  ),
  ...(d.quoted ? [`  replying to ${d.quoted.sender}: ${d.quoted.text}`] : []),
  ...(d.from ? [`  From: ${d.from}`] : []),
  ...(d.cc ? [`  Cc: ${d.cc}`] : []),
  ...(d.subject ? [`  Subject: ${d.subject}`] : []),
  ...(d.file ? [`  File: ${d.file.name} (${sizeWords(d.file.size)})`] : []),
  ...(d.reaction || d.text ? [`  > ${d.reaction ?? d.text}`] : []),
  ...(d.translation
    ? [`  Translation (shown to him, never sent): ${d.translation}`]
    : []),
  ...(d.sendBlocked
    ? [`  Life can't send it (${d.sendBlocked}): his to copy and send himself.`]
    : []),
];

/** His own mail to a draft's recipients, before the card: the agent reads it before asking him to send the same. */
const hisMailLinesOf = (hisMail: readonly HisMail[]) =>
  hisMail.length === 0
    ? []
    : [
        "He already wrote to them himself, from one of his inboxes: read it (`fetch`) first; if it already does what this draft does, ask nothing: finish, or wait on their reply.",
        ...hisMail.map(
          (m) =>
            `  ${m.at.slice(0, 16)}: "${m.subject}" (msg:${m.source}|${m.id})`
        ),
      ];

/** Answer pills and any phone-hidden options with reasons (`AskLook.swift`, `AskFullScreenView.swift`, `AskComponents.swift`). */
function answerLinesOf(ask: z.infer<typeof Ask>, isPaymentLookedFor: boolean) {
  const shown: z.infer<typeof Option>[] = [];
  const hidden: string[] = [];
  for (const o of ask.options) {
    const why = hiddenReasonOf(o, isPaymentLookedFor);
    if (why) {
      hidden.push(`[${o.label}] (${why})`);
    } else {
      shown.push(o);
    }
  }
  const pick = ask.recommended ?? (shown.length > 1 ? shown[0]?.id : undefined);
  const recommended = shown.find((o) => o.id === pick);
  const rest = shown.filter((o) => o !== recommended);
  const pills = [
    ...(recommended ? [`[${recommended.label}]`] : []),
    "[Later]",
    ...rest.map((o) => `[${o.label}]`),
    "[Tell the agent…]",
  ];
  return [
    `Answers: ${pills.join(" ")}`,
    ...(hidden.length > 0 ? [`Hidden on phone: ${hidden.join("; ")}`] : []),
  ];
}

/** Body tile lines in phone order: plan, drafts, quick edits, needs, bank app, and footer. */
function tileLinesOf(
  ask: z.infer<typeof Ask>,
  drafts: StoredDraft[],
  isPaymentLookedFor: boolean
) {
  const bankApp = bankAppLineOf(ask);
  const footer = footerLineOf(ask, isPaymentLookedFor);
  return [
    ...(ask.plan ?? []).map(
      (p, i) =>
        `${i + 1}. ${p.text} (${p.by === "owner" ? "you" : "Life"})${p.when ? `, ${p.when}` : ""}`
    ),
    ...drafts.flatMap(draftLinesOf),
    ...(ask.edits?.length
      ? [`Quick edits: ${ask.edits.map((e) => `[${e}]`).join(" ")}`]
      : []),
    ...(ask.needs ?? []).map(needLineOf),
    ...(bankApp ? [bankApp] : []),
    ...(footer ? [footer] : []),
  ];
}

/** The card as his phone actually renders it, in text (pure when `doneSeenBy` is supplied). */
export function cardShownOf(
  ask: z.infer<typeof Ask>,
  drafts: StoredDraft[],
  doneSeenBy: (typeof DONE_SEEN_BY)[number] = doneSeenByOf(ask)
) {
  const draft = onlyDraftOf({ drafts });
  const isPaymentLookedFor = doneSeenBy === "payment";
  const tile = tileLinesOf(ask, drafts, isPaymentLookedFor);
  const pushBody = draft
    ? (draft.reaction ?? draft.text ?? draft.file?.name ?? ask.question)
    : ask.question;
  return [
    `Push: ${ask.title} / ${pushBody}`,
    `Card: ${ask.question}`,
    ...(tile.length > 0
      ? [...tile, `"Why?" opens: ${ask.context}`]
      : [ask.context]),
    ...answerLinesOf(ask, isPaymentLookedFor),
  ].join("\n");
}

/**
 * When `seen` is given (desk door), throws the card's preview unless `seen` matches its digest, returning `{}` once
 * matched; when omitted (connector / main session), returns `{ shown }` so the caller sees what his phone renders.
 */
export function previewOrShown(
  ask: z.infer<typeof Ask>,
  drafts: StoredDraft[],
  seen: string | null | undefined,
  now: Date
) {
  if (seen === undefined) {
    return { shown: cardShownOf(ask, drafts) };
  }
  const hisMail = readHisMailTo(draftsOf(ask), now);
  const digest = cardDigestOf(ask, drafts, hisMail);
  if (digest !== seen) {
    throw new CardPreview(cardPreviewOf(ask, drafts, digest, hisMail), digest);
  }
  return {};
}

/** The card in text, in his app's order, then the self-check and how to ask it. */
export function cardPreviewOf(
  ask: z.infer<typeof Ask>,
  drafts: StoredDraft[],
  digest: string,
  hisMail: readonly HisMail[] = [],
  doneSeenBy?: (typeof DONE_SEEN_BY)[number]
) {
  return [
    ...hisMailLinesOf(hisMail),
    "Here is the card as he will see it. Nothing is asked yet.",
    cardShownOf(ask, drafts, doneSeenBy),
    CARD_SELF_CHECK,
    `Ask it as it is: call \`request_decision\` again with the same card and \`previewed: "${digest}"\`. Better put another way: change it and call again, and you see it again.`,
  ].join("\n");
}
