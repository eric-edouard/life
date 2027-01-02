import type { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { sizeWords } from "../../core/size-words";
import {
  previewDraftLine,
  syntaxOfChannel,
} from "../../sources/shared/format-message";
import { optionRoleOf } from "../../wire/answer-icon";
import type { StoredDraft } from "../asks/draft";
import { bubblesOf, isSendable, quotedWordsOf } from "../asks/draft";
import { needsShownOf } from "../asks/needs";
import type { StoredReviewFile } from "../asks/review-files";
import { sourceByName } from "../units/sources";
import type { HisMail } from "./draft-ask";
import type { Ask, DONE_SEEN_BY, Option } from "./request-submission";
import { doneSeenByOf } from "./submitted-request-events";

// The request rendering: a request as his phone shows it, in text, returned as `shown` when a card is submitted.
// It mirrors the iOS app in its order and words (the push, `OwnerRequestNotification.swift`; the card,
// `CardFullScreenView.swift`, `DraftBlock.swift` and its body, `RequestCard.swift` over `CardWords.swift` and
// `Payment.swift`) without clipping, so the asker reads every word and knows which buttons are hidden or replaced on
// his phone. `scripts/gates/owner-request-preview-parity.test.ts` keeps this aligned with Swift.

/** Targeted warning returned before publishing a mail draft when the owner already emailed the recipients recently. */
export class RecentOwnerMailWarning extends Error {
  readonly recentOwnerMail: readonly HisMail[];
  readonly warning: string;
  constructor(hisMail: readonly HisMail[]) {
    const warning = [
      ...hisMailLinesOf(hisMail),
      "If this draft is still needed, call `submit_request_for_owner` again with `acknowledgeRecentMail: true`.",
    ].join("\n");
    super(`Not asked yet: ${warning}`);
    this.recentOwnerMail = hisMail;
    this.warning = warning;
  }
}

/** An agent's card submission result, converting a recent-owner-mail warning into a structured non-error response. */
export const askedOrRecentMailWarningOf = <T>(asking: Promise<T>) =>
  asking.catch((e: unknown) => {
    if (e instanceof RecentOwnerMailWarning) {
      return {
        asked: false as const,
        recentOwnerMail: e.recentOwnerMail.map((m) => ({
          at: m.at,
          ref: `msg:${m.source}|${m.id}`,
          subject: m.subject,
        })),
        warning: e.warning,
      };
    }
    throw e;
  });

/** Put-off option labels hidden on the phone in favor of its built-in Later button (`RequestForOwner.swift:isPutOff`). */
const HIDDEN_PUTOFF_LABELS = new Set(["Later", "Not now", "Not yet"]);
/** Put-off option ids hidden on the phone in favor of its built-in Later button (`RequestForOwner.swift:isPutOff`). */
const HIDDEN_PUTOFF_IDS = new Set(["wait", "not-now"]);

/** Why the phone hides `option` when the card opens, or undefined if it is drawn (`AskLook.shows`, `AskFullScreenView.answers`). */
const hiddenReasonOf = (option: z.infer<typeof Option>): string | undefined =>
  option.icon === "later" ||
  HIDDEN_PUTOFF_IDS.has(option.id) ||
  HIDDEN_PUTOFF_LABELS.has(option.label)
    ? "his phone shows its own Later button"
    : undefined;

/** A start option leads a plan on the phone, hiding the bank link (Payment.swift). */
const bankAppLineOf = (ask: z.infer<typeof Ask>): string | undefined => {
  if (
    (ask.plan?.length ?? 0) > 0 &&
    ask.options.some((o) => optionRoleOf(ask, o) === "start")
  ) {
    return undefined;
  }
  const scheme = ask.needs?.find((n) => n.kind === "account")?.scheme;
  if (scheme === "th_account" || scheme === "promptpay") {
    return "Bank app: K PLUS (Pay here, then come back)";
  }
  return scheme === "iban" || scheme === "swift"
    ? "Bank app: Revolut (Pay here, then come back)"
    : undefined;
};

/** Muted footer line the phone draws under the card body (`AskLook.swift:foot`). */
const footerLineOf = (
  ask: z.infer<typeof Ask>,
  isPaymentLookedFor: boolean
): string | undefined => {
  if (ask.options.some((o) => o.adds)) {
    return "Footer: Add blocks busy time with popup reminders. No guests or email.";
  }
  return isPaymentLookedFor
    ? "Footer: I watch your bank and close this when the transfer shows."
    : undefined;
};

/** The draft as its block shows it: the chat, its last messages, the message replied to, then the draft (`DraftBlock.swift`). */
const draftLinesOf = (d: StoredDraft) => [
  `Draft to ${d.to}${typeof d.people === "number" && d.people > 0 ? ` (${d.people === 1 ? "Group" : `${d.people} people`})` : ""} on ${d.channel}:`,
  ...(d.recent ?? []).map(
    (m) =>
      `  ${m.sender.name}, ${m.at.slice(0, 16)}: ${m.text ?? m.file?.name ?? ""}`
  ),
  ...(d.quoted
    ? [
        `  ${d.replacesMessage !== undefined ? "editing original by" : "replying to"} ${d.quoted.sender}: ${quotedWordsOf(d.quoted)}`,
      ]
    : []),
  ...(typeof d.from === "string" && d.from !== "" ? [`  From: ${d.from}`] : []),
  ...(typeof d.cc === "string" && d.cc !== "" ? [`  Cc: ${d.cc}`] : []),
  ...(typeof d.subject === "string" && d.subject !== ""
    ? [`  Subject: ${d.subject}`]
    : []),
  ...(d.files ?? []).map((f) => `  File: ${f.name} (${sizeWords(f.size)})`),
  ...(typeof d.reaction === "string" && d.reaction !== ""
    ? [`  > ${d.reaction}`]
    : bubblesOf(d).map(
        (b) =>
          `  > ${previewDraftLine(b, d.formatting, syntaxOfChannel(d.channel))}`
      )),
  ...[d.translation ?? [], d.translations ?? []]
    .flat()
    .map((t) => `  Translation (shown to him, never sent): ${t}`),
  ...(typeof d.sendBlocked === "string" && d.sendBlocked !== ""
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

/** Answer pills and any phone-hidden options with reasons (`AskLook.swift`, `CardFullScreenView.swift`, `AskComponents.swift`). */
function answerLinesOf(ask: z.infer<typeof Ask>) {
  const shown: z.infer<typeof Option>[] = [];
  const hidden: string[] = [];
  for (const o of ask.options) {
    const why = hiddenReasonOf(o);
    if (typeof why === "string" && why !== "") {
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
    `Answers${ask.multiSelect ? " (he ticks any, then Done)" : ""}: ${pills.join(" ")}`,
    ...(hidden.length > 0 ? [`Hidden on phone: ${hidden.join("; ")}`] : []),
  ];
}

/** A chat's network as his phone names it (`Channel.name`), derived from `SOURCES`. */
const channelNameOf = (channel: string) => {
  const s = sourceByName(channel);
  if (s) {
    return s.kind === "mail" ? "Mail" : s.label;
  }
  return channel.charAt(0).toUpperCase() + channel.slice(1);
};

/** The push's limit for a question, cut at a word with "…" (`OwnerRequestNotification.bodyLimit`, `clipped`). */
const PUSH_BODY_MAX = 110;
const NEWLINES = /\r?\n/;
const clippedOf = (text: string, max: number) => {
  const line = text.split(NEWLINES).join(" ");
  if (line.length <= max) {
    return line;
  }
  const head = sliceWellFormedOf(line, max - 1);
  const cut = head.lastIndexOf(" ");
  return `${(cut > 0 ? sliceWellFormedOf(head, cut) : head).trim()}…`;
};

/** The push's words under its title: a draft's recipient, network and words, its files and reaction; else the question, clipped (`OwnerRequestNotification.drafted`). */
const pushBodyOf = (ask: z.infer<typeof Ask>, d: StoredDraft | undefined) =>
  d
    ? [
        ...(d.replacesMessage !== undefined
          ? [`Edit of "${d.quoted?.text}"`]
          : []),
        `To ${d.to}${typeof d.channel === "string" && d.channel !== "" ? ` on ${channelNameOf(d.channel)}` : ""}${(bubblesOf(d)[0] ?? "") !== "" ? `: "${bubblesOf(d)[0]}"` : ""}`,
        ...(d.files ?? []).map((f) => `File ${f.name} (${sizeWords(f.size)})`),
        ...(typeof d.reaction === "string" && d.reaction !== ""
          ? [`Reaction ${d.reaction}`]
          : []),
      ].join(" / ")
    : clippedOf(ask.question, PUSH_BODY_MAX);

/** The plan as one sentence (`PlanSentence`): Life's steps in the first person, his named as his. */
const planSentenceOf = (plan: NonNullable<z.infer<typeof Ask>["plan"]>) =>
  plan
    .map((p) => {
      const text = `${p.text.charAt(0).toLowerCase()}${p.text.slice(1)}${typeof p.when === "string" && p.when !== "" ? `, ${p.when}` : ""}`;
      return p.by === "owner" ? `Your part: ${text}.` : `I ${text}.`;
    })
    .join(" ");

/**
 * The needs in the order the card draws them (`needParts`): the drawn QR (the first with its text) with what it asks and,
 * when that is another amount, what its invoice says, then the needs it doesn't show; else links, events and
 * calls (each with its role and where its number was found), then amounts, then the rest.
 */
function needLinesOf(ask: z.infer<typeof Ask>) {
  const needs = needsShownOf(ask.needs);
  const qr = needs.find(
    (n) => n.kind === "qr" && typeof n.payload === "string" && n.payload !== ""
  );
  if (qr?.kind === "qr") {
    const account = needs.find((n) => n.kind === "account");
    const amount = needs.find((n) => n.kind === "amount");
    const asks = "asks" in qr ? qr.asks : amount?.line;
    const invoice =
      "asksOther" in qr && amount ? `; its invoice says ${amount.line}` : "";
    const payee = account?.kind === "account" ? account.holder : undefined;
    return [
      `QR code from ${qr.source}${typeof asks === "string" && asks !== "" ? `, asking ${asks}` : ""}${typeof payee === "string" && payee !== "" ? `, to ${payee}` : ""}${invoice}`,
      ...needs
        .filter((n) => n !== qr && n !== account && n !== amount)
        .map((n) => n.line),
    ];
  }
  const isSpecial = (n: (typeof needs)[number]) =>
    n.kind === "link" || n.kind === "event" || n.kind === "call";
  return [
    ...needs.filter(isSpecial),
    ...needs.filter((n) => n.kind === "amount"),
    ...needs.filter((n) => !isSpecial(n) && n.kind !== "amount"),
  ].map((n) =>
    n.kind === "call"
      ? `${[n.line, n.role, n.source].filter(Boolean).join(" · ")} (one button calls it)`
      : n.line
  );
}

/** `context`'s paragraphs beyond what the card already says (`RequestForOwner.contextBeyond`). */
const contextBeyondOf = (context: string, shown: string[]) => {
  const plain = (t: string) => t.trim().toLowerCase();
  const said = new Set(shown.map(plain));
  return context
    .trim()
    .split("\n\n")
    .filter((p) => plain(p) !== "" && !said.has(plain(p)))
    .join("\n\n");
};

/** Review files shown beside the question, leading with changed items while keeping unchanged ones within reach. */
const reviewFileLinesOf = (
  files: readonly StoredReviewFile[] | undefined,
  options: readonly z.infer<typeof Option>[]
) => {
  if (files === undefined || files.length === 0) {
    return [];
  }
  const ordered = [
    ...files.filter((f) => f.changed === true),
    ...files.filter((f) => f.changed !== true),
  ];
  const labelByOption = new Map(options.map((o) => [o.id, o.label]));
  return ordered.map((f) => {
    const tags = [
      f.changed === true ? "Updated" : undefined,
      f.label,
      f.optionId !== undefined
        ? `for ${labelByOption.get(f.optionId) ?? f.optionId}`
        : undefined,
    ].filter((tag): tag is string => tag !== undefined && tag !== "");
    return `Review file: ${f.name}${tags.length > 0 ? ` (${tags.join(" · ")})` : ""} — ${f.mime}, ${sizeWords(f.size)}`;
  });
};

/** The card as his phone renders it, in text, in its order (pure when `doneSeenBy` is supplied). */
export function requestShownOf(
  ask: z.infer<typeof Ask>,
  draft: StoredDraft | undefined,
  doneSeenBy: (typeof DONE_SEEN_BY)[number] = doneSeenByOf(ask),
  reviewFiles?: readonly StoredReviewFile[]
) {
  const question = ask.question.trim();
  // A draft's reason comes before its chat; else the question under the title (`leadQuestion`), then the context.
  const lead = !draft && question !== "" && question !== ask.title.trim();
  const context = draft
    ? ask.context.trim()
    : contextBeyondOf(ask.context, [ask.title, question]);
  const bankApp = bankAppLineOf(ask);
  const footer = footerLineOf(ask, doneSeenBy === "payment");
  return [
    `Push: ${ask.title} / ${pushBodyOf(ask, draft)}`,
    `Card: ${ask.title}`,
    ...(lead ? [question] : []),
    ...(context ? [context] : []),
    ...reviewFileLinesOf(reviewFiles, ask.options),
    ...(draft ? draftLinesOf(draft) : []),
    ...(ask.sendAt !== undefined && isSendable(draft)
      ? [`Goes by itself at ${ask.sendAt}, once approved`]
      : []),
    ...((ask.edits?.length ?? 0) > 0 && ask.edits !== undefined
      ? [
          `Quick edits (iPhone: not on the card until a tap on the sparkle under the draft; Android: on the card, under "Ask Life to change it"): ${ask.edits.map((e) => `[${e}]`).join(" ")}`,
        ]
      : []),
    ...needLinesOf(ask),
    ...(typeof bankApp === "string" && bankApp !== "" ? [bankApp] : []),
    ...(typeof footer === "string" && footer !== "" ? [footer] : []),
    ...((ask.plan?.length ?? 0) > 0 && ask.plan !== undefined
      ? [`Plan: ${planSentenceOf(ask.plan)}`]
      : []),
    ...answerLinesOf(ask),
  ].join("\n");
}
