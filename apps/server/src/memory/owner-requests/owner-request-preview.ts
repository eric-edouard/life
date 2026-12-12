import type { z } from "zod";
import { sliceWellFormedOf } from "../../core/clip-words";
import { digest as hexHash } from "../../core/hash";
import { SourceName } from "../../core/source-name";
import type { StoredDraft } from "../asks/draft";
import { bubblesOf, quotedWordsOf, sizeWords } from "../asks/draft";
import { needsShownOf } from "../asks/needs";
import { sourceOf } from "../units/sources";
import type { HisMail } from "./draft-ask";
import { readHisMailTo } from "./draft-ask";
import { readRequestSelfCheck } from "./owner-request-pages";
import { planRoleOf } from "./owner-request-problems";
import type { Ask, DONE_SEEN_BY, Option } from "./request-submission";
import { doneSeenByOf } from "./submitted-request-events";

// The request preview: a request as his phone shows it, in text, handed to the asking agent before it is asked (any
// agent's `submit_request_for_owner`, through the agent tool server or the connector, his word of 22 Nov 2026: put yourself in his shoes, then ask
// whether that is the lightest way to put it) and returned as `shown` on his own card. It mirrors the iOS app in its order
// and words (the push, `OwnerRequestNotification.swift`; the card, `AskFullScreenView.swift`, `DraftBlock.swift` and its body,
// `CardBody.swift` over `CardWords.swift` and `Payment.swift`) without clipping, so the asker reads every word and knows
// which buttons are hidden or replaced on his phone. `scripts/gates/owner-request-preview-parity.test.ts` keeps this aligned with Swift.

/** The preview returned before submission. The caller must repeat the request with its digest. */
export class OwnerRequestPreview extends Error {
  readonly preview: string;
  readonly digest: string;
  constructor(preview: string, digest: string) {
    super(`Not asked yet: ${preview}`);
    this.preview = preview;
    this.digest = digest;
  }
}

/** An agent's card as its asker reads the answer: asked, or its preview (nothing asked) and the digest to repeat it with. */
export const askedOrPreviewOf = <T>(asking: Promise<T>) =>
  asking.catch((e) => {
    if (e instanceof OwnerRequestPreview) {
      return { asked: false as const, preview: e.preview, previewed: e.digest };
    }
    throw e;
  });

/** The digest of a checked card and its draft as Life resolved it (its chat's last messages included), with his own mail to them (`readHisMailTo`). */
export const requestDigestOf = (
  ask: z.infer<typeof Ask>,
  draft: StoredDraft | undefined,
  hisMail: readonly HisMail[] = []
) =>
  hexHash(
    "sha256",
    JSON.stringify([ask, draft, ...(hisMail.length ? [hisMail] : [])]),
    12
  );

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

/** Bank app card inferred on iOS from the first `account` need's `scheme` (`Payment.swift:bankApp`), suppressed only on legacy `start` plan cards (`filled?.role == .start`). */
const bankAppLineOf = (ask: z.infer<typeof Ask>): string | undefined => {
  if (
    ask.plan?.length &&
    ask.options.some((o) => planRoleOf(o.id) === "start")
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
    return "Footer: Add: it goes in your calendar with these reminders.";
  }
  if (ask.options.some((o) => o.runs)) {
    return "Footer: I search once and stop at the limit.";
  }
  return isPaymentLookedFor
    ? "Footer: I watch your bank and close this when the transfer shows."
    : undefined;
};

/** The draft as its block shows it: the chat, its last messages, the message replied to, then the draft (`DraftBlock.swift`). */
const draftLinesOf = (d: StoredDraft) => [
  `Draft to ${d.to}${d.people ? ` (${d.people} people)` : ""} on ${d.channel}:`,
  ...(d.recent ?? []).map(
    (m) =>
      `  ${m.sender.name}, ${m.at.slice(0, 16)}: ${m.text ?? m.file?.name ?? ""}`
  ),
  ...(d.quoted
    ? [`  replying to ${d.quoted.sender}: ${quotedWordsOf(d.quoted)}`]
    : []),
  ...(d.from ? [`  From: ${d.from}`] : []),
  ...(d.cc ? [`  Cc: ${d.cc}`] : []),
  ...(d.subject ? [`  Subject: ${d.subject}`] : []),
  ...(d.files ?? []).map((f) => `  File: ${f.name} (${sizeWords(f.size)})`),
  ...(d.reaction ? [`  > ${d.reaction}`] : bubblesOf(d).map((b) => `  > ${b}`)),
  ...[d.translation ?? [], d.translations ?? []]
    .flat()
    .map((t) => `  Translation (shown to him, never sent): ${t}`),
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
function answerLinesOf(ask: z.infer<typeof Ask>) {
  const shown: z.infer<typeof Option>[] = [];
  const hidden: string[] = [];
  for (const o of ask.options) {
    const why = hiddenReasonOf(o);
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
    `Answers${ask.multiSelect ? " (he ticks any, then Done)" : ""}: ${pills.join(" ")}`,
    ...(hidden.length > 0 ? [`Hidden on phone: ${hidden.join("; ")}`] : []),
  ];
}

/** A chat's network as his phone names it (`Channel.name`), derived from `SOURCES`. */
const channelNameOf = (channel: string) => {
  const parsed = SourceName.safeParse(channel);
  if (parsed.success) {
    const s = sourceOf(parsed.data);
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
        `To ${d.to}${d.channel ? ` on ${channelNameOf(d.channel)}` : ""}${bubblesOf(d)[0] ? `: "${bubblesOf(d)[0]}"` : ""}`,
        ...(d.files ?? []).map((f) => `File ${f.name} (${sizeWords(f.size)})`),
        ...(d.reaction ? [`Reaction ${d.reaction}`] : []),
      ].join(" / ")
    : clippedOf(ask.question, PUSH_BODY_MAX);

/** The plan as one sentence (`PlanSentence`): Life's steps in the first person, his named as his. */
const planSentenceOf = (plan: NonNullable<z.infer<typeof Ask>["plan"]>) =>
  plan
    .map((p) => {
      const text = `${p.text.charAt(0).toLowerCase()}${p.text.slice(1)}${p.when ? `, ${p.when}` : ""}`;
      return p.by === "owner" ? `Your part: ${text}.` : `I ${text}.`;
    })
    .join(" ");

/**
 * The needs in the order the card draws them (`needParts`): the drawn QR (the first with its text) with what it asks and,
 * when that is another amount, what its invoice says, then the needs it doesn't show; else links, events and paid runs,
 * then amounts, then the rest.
 */
function needLinesOf(ask: z.infer<typeof Ask>) {
  const needs = needsShownOf(ask.needs);
  const qr = needs.find((n) => n.kind === "qr" && n.payload);
  if (qr?.kind === "qr") {
    const account = needs.find((n) => n.kind === "account");
    const amount = needs.find((n) => n.kind === "amount");
    const asks = "asks" in qr ? qr.asks : amount?.line;
    const invoice =
      "asksOther" in qr && amount ? `; its invoice says ${amount.line}` : "";
    const payee = account?.kind === "account" && account.holder;
    return [
      `QR code from ${qr.source}${asks ? `, asking ${asks}` : ""}${payee ? `, to ${payee}` : ""}${invoice}`,
      ...needs
        .filter((n) => n !== qr && n !== account && n !== amount)
        .map((n) => n.line),
    ];
  }
  const isSpecial = (n: (typeof needs)[number]) =>
    n.kind === "link" || n.kind === "event" || n.kind === "apify";
  return [
    ...needs.filter(isSpecial),
    ...needs.filter((n) => n.kind === "amount"),
    ...needs.filter((n) => !isSpecial(n) && n.kind !== "amount"),
  ].map((n) => n.line);
}

/** `context`'s paragraphs beyond what the card already says (`RequestForOwner.contextBeyond`). */
const contextBeyondOf = (context: string, shown: string[]) => {
  const plain = (t: string) => t.trim().toLowerCase();
  const said = new Set(shown.map(plain));
  return context
    .trim()
    .split("\n\n")
    .filter((p) => plain(p) && !said.has(plain(p)))
    .join("\n\n");
};

/** The card as his phone renders it, in text, in its order (pure when `doneSeenBy` is supplied). */
export function requestShownOf(
  ask: z.infer<typeof Ask>,
  draft: StoredDraft | undefined,
  doneSeenBy: (typeof DONE_SEEN_BY)[number] = doneSeenByOf(ask)
) {
  const question = ask.question.trim();
  // A draft's reason comes before its chat; else the question under the title (`leadQuestion`), then the context.
  const lead = !draft && question && question !== ask.title.trim();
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
    ...(draft ? draftLinesOf(draft) : []),
    ...(ask.edits?.length
      ? [`Quick edits: ${ask.edits.map((e) => `[${e}]`).join(" ")}`]
      : []),
    ...needLinesOf(ask),
    ...(bankApp ? [bankApp] : []),
    ...(footer ? [footer] : []),
    ...(ask.plan?.length ? [`Plan: ${planSentenceOf(ask.plan)}`] : []),
    ...answerLinesOf(ask),
  ].join("\n");
}

/**
 * When `seen` is given (an agent's card), throws the card's preview unless `seen` matches its digest, returning `{}` once
 * matched; when omitted (his own card: his app's or the main session's), returns `{ shown }` so he sees what his phone renders.
 */
export function previewOrShown(
  ask: z.infer<typeof Ask>,
  draft: StoredDraft | undefined,
  seen: string | null | undefined,
  now: Date
) {
  if (seen === undefined) {
    return { shown: requestShownOf(ask, draft) };
  }
  const hisMail = readHisMailTo(ask.draft, now);
  const digest = requestDigestOf(ask, draft, hisMail);
  if (digest !== seen) {
    throw new OwnerRequestPreview(
      readOwnerRequestPreview(ask, draft, digest, hisMail),
      digest
    );
  }
  return {};
}

/** The card in text, in his app's order, then the self-check and how to ask it. */
export function readOwnerRequestPreview(
  ask: z.infer<typeof Ask>,
  draft: StoredDraft | undefined,
  digest: string,
  hisMail: readonly HisMail[] = [],
  doneSeenBy?: (typeof DONE_SEEN_BY)[number]
) {
  return [
    ...hisMailLinesOf(hisMail),
    "Here is the card as he will see it. Nothing is asked yet.",
    requestShownOf(ask, draft, doneSeenBy),
    readRequestSelfCheck(),
    `Ask it as it is: call \`submit_request_for_owner\` again with the same card and \`previewed: "${digest}"\`. Better put another way: change it and call again, and you see it again.`,
  ].join("\n");
}
