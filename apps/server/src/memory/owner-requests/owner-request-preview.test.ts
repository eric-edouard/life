import { beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import type { StoredDraft } from "../asks/draft";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its reader
import * as draftAsk from "./draft-ask";
import { readHisMailTo } from "./draft-ask";
import type { OwnerRequestPreview } from "./owner-request-preview";
import { requestShownOf } from "./owner-request-preview";
import type { Ask } from "./request-submission";
import { submitOwnerRequest } from "./submit-owner-request";
import { DECISIONS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const card = {
  context: "Kit's quote came in at 400 euros.",
  deadline: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
  draft: {
    channel: "whatsapp",
    styleDigest: "none",
    text: "Can you come Friday?",
    to: "Kit",
  },
  onSilence: "wait",
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "wait", label: "Wait" },
  ],
  question: "Ask Kit to come Friday?",
  title: "Fix the boiler",
};
/** Life's reading of the draft's chat, made up: Kit's one WhatsApp chat, its last message `text`. */
const chatWith = (text: string) => () =>
  Promise.resolve({
    ...card.draft,
    chat: "155@s.whatsapp.net",
    recent: [
      {
        at: NOW.toISOString(),
        sender: {
          kind: "person" as const,
          name: "Kit Moreau",
          ref: "person:kit",
        },
        text,
      },
    ],
    to: "Kit Moreau",
  });
/** The preview the card comes back as, given the digest the asker saw; none once it is asked. */
const previewOf = (text: string, seen: string | null) =>
  submitOwnerRequest("planner", card, NOW, chatWith(text), { seen }).then(
    () => undefined,
    (e: OwnerRequestPreview) => e
  );

beforeEach(() => rmSync(DECISIONS, { force: true }));

// His load (22 Nov 2026): a card the agent tool server previews shows its draft with the chat's last messages, and a new message
// in that chat previews it again, nothing asked meanwhile.
test("a previewed draft card shows its chat and draft; a new message in the chat previews it again", async () => {
  const first = await previewOf("Friday works?", null);
  expect(first?.preview).toContain("Draft to Kit Moreau on whatsapp:");
  expect(first?.preview).toContain(
    "Kit Moreau, 2026-11-18T09:00: Friday works?"
  );
  expect(first?.preview).toContain("> Can you come Friday?");
  const again = await previewOf("Or Monday?", first?.digest ?? "");
  expect(again?.digest).not.toBe(first?.digest);
  expect(agentQuestionsNow(NOW)).toHaveLength(0);
  expect(await previewOf("Or Monday?", again?.digest ?? "")).toBeUndefined();
  expect(agentQuestionsNow(NOW)).toHaveLength(1);
});

// Regression (3 Dec 2026): a draft to the accountant was asked a day after he had mailed them himself from another
// inbox. His own mail to a draft's recipients, from every inbox Life reads, comes before the card on its preview.
test("a mail draft's preview lists his own mail to its recipients first, and changes the digest", async () => {
  const mail = {
    at: "2026-11-17T16:00:00.000Z",
    id: "mail:m1@example.test",
    source: "mail",
    subject: "Sales figures",
  };
  const read = spyOn(draftAsk, "readHisMailTo").mockReturnValue([mail]);
  try {
    const shown = await previewOf("Friday works?", null);
    expect(shown?.preview.split("\n")[0]).toContain(
      "He already wrote to them himself"
    );
    expect(shown?.preview).toContain(
      '2026-11-17T16:00: "Sales figures" (msg:mail|mail:m1@example.test)'
    );
    read.mockReturnValue([]);
    const without = await previewOf("Friday works?", null);
    expect(without?.digest).not.toBe(shown?.digest);
  } finally {
    read.mockRestore();
  }
});

test("his own mail to a draft: mail drafts only, from every mail source whichever inbox the draft goes from, one mail read by two sources once, newest first, three at most; a source that fails says nothing", () => {
  const sent = (at: string, id: string) => ({ at, id, subject: id });
  const sources = [
    {
      kind: "mail",
      name: "mail",
      readSentTo: (to: readonly string[]) =>
        to.includes("ana@example.test")
          ? [
              sent("2026-11-10T09:00:00.000Z", "mail:a@x.test"),
              sent("2026-11-12T09:00:00.000Z", "mail:b@x.test"),
            ]
          : [],
    },
    {
      kind: "mail",
      name: "gmail",
      readSentTo: () => [
        sent("2026-11-11T09:00:00.000Z", "gmail:t1/c@x.test"),
        sent("2026-11-13T09:00:00.000Z", "gmail:t2/d@x.test"),
        sent("2026-11-12T09:00:00.000Z", "gmail:t3/b@x.test"),
      ],
    },
    {
      kind: "mail",
      name: "broken",
      readSentTo: () => {
        throw new Error("test: no access");
      },
    },
    { kind: "chat", name: "whatsapp" },
  ] as never;
  const ids = (d: object) =>
    readHisMailTo(d as never, NOW, sources).map((m) => m.id);
  const newest = [
    "gmail:t2/d@x.test",
    "gmail:t3/b@x.test",
    "gmail:t1/c@x.test",
  ];
  const mail = { subject: "Report", to: "ana@example.test" };
  expect(ids({ ...mail, cc: "bo@example.test", channel: "mail" })).toEqual(
    newest
  );
  // A draft from an inbox Life doesn't read still sees his mail from every other one (the shop report, 3 Dec 2026).
  expect(ids({ ...mail, channel: "work-mail" })).toEqual(newest);
  expect(
    ids({ channel: "whatsapp", styleDigest: "none", to: "ana@example.test" })
  ).toEqual([]);
  expect(
    ids({ channel: "mail", styleDigest: "none", subject: "Report", to: "Ana" })
  ).toEqual([]);
  // Only to its recipients, never its cc alone: his mail to his father, copied on a notary's draft, is no reply (8 Dec 2026).
  const asked: string[][] = [];
  const cc = [
    {
      kind: "mail",
      name: "gmail",
      readSentTo: (a: string[]) => {
        asked.push(a);
        return [];
      },
    },
  ] as never;
  readHisMailTo({ ...mail, cc: "bo@example.test" } as never, NOW, cc);
  expect(asked).toEqual([["ana@example.test"]]);
});

const baseAsk = (
  over: Partial<import("zod").z.infer<typeof Ask>> = {}
): import("zod").z.infer<typeof Ask> => ({
  context: "Details here.",
  deadline: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
  links: [],
  onSilence: null,
  options: [
    { id: "yes", label: "Send it" },
    { id: "drop", label: "Drop it" },
  ],
  question: "Proceed?",
  title: "Test card",
  ...over,
});

// Payment card preview shows "I've paid" alongside the auto-watch footer and bank app (`AskLook.swift:109-118, 210`).
test("payment card preview shows looks option, auto-watch footer, and bank app when watched; omits footer on tap", () => {
  const payment = baseAsk({
    doneSeenBy: "payment",
    needs: [
      {
        bank: "Kasikornbank",
        holder: "Blue Reef Co",
        kind: "account",
        number: "012-3-45678-9",
        scheme: "th_account",
      },
      { currency: "THB", kind: "amount", value: 4500 },
    ],
    options: [
      { id: "paid", label: "I've paid", looks: true },
      { icon: "drop", id: "drop", label: "Drop it" },
    ],
    recommended: "paid",
  });
  const watched = requestShownOf(payment, undefined, "payment");
  expect(watched).toContain(
    "Footer: I watch your bank and close this when the transfer shows."
  );
  expect(watched).toContain("Bank app: K PLUS (Pay here, then come back)");
  expect(watched).toContain(
    "Answers: [I've paid] [Later] [Drop it] [Tell the agent…]"
  );
  expect(watched).not.toContain("Hidden on phone:");

  // When payments are off (`doneSeenBy === "tap"`), no auto-watch footer is shown.
  const unwatched = requestShownOf(payment, undefined, "tap");
  expect(unwatched).toContain(
    "Answers: [I've paid] [Later] [Drop it] [Tell the agent…]"
  );
  expect(unwatched).not.toContain("Footer:");
});

test("requestShownOf mirrors phone hiding of put-off options, recommended ordering, draft files/translations/edits, and footers", () => {
  const putOff = baseAsk({
    options: [
      { id: "drop", label: "Drop it" },
      { id: "send", label: "Send now" },
      { id: "wait", label: "Not now" },
    ],
    recommended: "send",
  });
  const rendered = requestShownOf(putOff, undefined, "tap");
  expect(rendered).toContain(
    "Answers: [Send now] [Later] [Drop it] [Tell the agent…]"
  );
  expect(rendered).toContain(
    "Hidden on phone: [Not now] (his phone shows its own Later button)"
  );

  // Draft with file, size, translation, edits, and mail headers.
  const fileDraft: StoredDraft = {
    cc: "ops@example.test",
    channel: "mail",
    files: [
      {
        mime: "application/pdf",
        name: "contract.pdf",
        path: "/tmp/contract.pdf",
        sha256: "0".repeat(64),
        size: 142_000,
      },
    ],
    from: "me@example.test",
    styleDigest: "none",
    subject: "Signed contract",
    text: "สวัสดีครับ",
    to: "kit@example.test",
    translation: "Hello",
  };
  const withDraft = requestShownOf(
    baseAsk({ edits: ["Shorter", "Warmer"] }),
    fileDraft,
    "tap"
  );
  expect(withDraft).toContain("From: me@example.test");
  expect(withDraft).toContain("Cc: ops@example.test");
  expect(withDraft).toContain("Subject: Signed contract");
  expect(withDraft).toContain("File: contract.pdf (142 kB)");
  expect(withDraft).toContain("Translation (shown to him, never sent): Hello");
  expect(withDraft).toContain("Quick edits: [Shorter] [Warmer]");

  // File-only draft uses file name in push and prints no blank quote line.
  const fileOnly: StoredDraft = {
    channel: "whatsapp",
    files: [
      {
        mime: "application/pdf",
        name: "lease.pdf",
        path: "/tmp/lease.pdf",
        sha256: "1".repeat(64),
        size: 2_500_000,
      },
    ],
    styleDigest: "none",
    to: "Kit",
  };
  const shownFileOnly = requestShownOf(baseAsk(), fileOnly, "tap");
  expect(shownFileOnly).toContain(
    "Push: Test card / To Kit on WhatsApp / File lease.pdf (2.5 MB)"
  );
  expect(shownFileOnly).toContain("File: lease.pdf (2.5 MB)");
  expect(shownFileOnly).not.toContain("  > ");

  // Plan suppresses Bank app only when it has a `start` option (`Payment.swift:56`, `filled?.role == .start`).
  const planWithAccount = baseAsk({
    needs: [{ kind: "account", number: "FR76...", scheme: "iban" }],
    options: [
      { id: "start", label: "Start" },
      { id: "drop", label: "Drop it" },
    ],
    plan: [{ by: "agent", text: "Send the transfer details" }],
  });
  expect(requestShownOf(planWithAccount, undefined, "tap")).not.toContain(
    "Bank app:"
  );
  const planWithoutStart = baseAsk({
    needs: [{ kind: "account", number: "FR76...", scheme: "iban" }],
    plan: [{ by: "agent", text: "Send the transfer details" }],
  });
  expect(requestShownOf(planWithoutStart, undefined, "tap")).toContain(
    "Bank app: Revolut"
  );

  // `adds` and `runs` footers.
  expect(
    requestShownOf(
      baseAsk({ options: [{ adds: true, id: "add", label: "Add" }] }),
      undefined,
      "tap"
    )
  ).toContain("Footer: Add: it goes in your calendar with these reminders.");
  expect(
    requestShownOf(
      baseAsk({ options: [{ id: "run", label: "Run", runs: true }] }),
      undefined,
      "tap"
    )
  ).toContain("Footer: I search once and stop at the limit.");
});

test("submitOwnerRequest without previewed returns shown matching requestShownOf", async () => {
  const asked = await submitOwnerRequest(
    "planner",
    card,
    NOW,
    chatWith("Friday works?")
  );
  expect(asked.shown).toContain("Draft to Kit Moreau on whatsapp:");
  expect(asked.shown).toContain(
    "Hidden on phone: [Wait] (his phone shows its own Later button)"
  );
});

test("qr-other-amount-not-watched: the preview reads in the phone's order and words: title, question, context, needs as drawn, plan last", () => {
  const shown = requestShownOf(
    baseAsk({
      context: "Proceed?\n\nBlue Reef sent the code on Tuesday.",
      needs: [
        { copy: true, kind: "text", label: "Reference", text: "DEP-12" },
        {
          holder: "Blue Reef Co",
          kind: "account",
          number: "012-3-45678-9",
          scheme: "th_account",
        },
        { currency: "THB", kind: "amount", value: 4500 },
        {
          kind: "qr",
          payload:
            "00020101021229370016A00000067701011101130066812345678530376454074800.505802TH",
          source: "their WhatsApp of Tue",
        },
      ],
      plan: [
        { by: "agent", text: "Book the boat" },
        { by: "owner", text: "Pay the deposit", when: "by Friday" },
      ],
    }),
    undefined,
    "tap"
  );
  expect(shown.split("\n").slice(0, 7)).toEqual([
    "Push: Test card / Proceed?",
    "Card: Test card",
    "Proceed?",
    "Blue Reef sent the code on Tuesday.",
    "QR code from their WhatsApp of Tue, asking 4,800.50 THB, to Blue Reef Co; its invoice says 4,500 THB",
    "Reference: DEP-12",
    "Bank app: K PLUS (Pay here, then come back)",
  ]);
  expect(shown).toContain(
    "Plan: I book the boat. Your part: pay the deposit, by Friday."
  );
  expect(shown).not.toContain("Why?");
  // Without a code: links, events and paid runs, then amounts, then the rest.
  const plain = requestShownOf(
    baseAsk({
      needs: [
        { copy: true, kind: "text", label: "Reference", text: "DEP-12" },
        { currency: "THB", kind: "amount", value: 4500 },
        { kind: "link", url: "https://pay.example.com/i/1" },
      ],
    }),
    undefined,
    "tap"
  );
  expect(plain).toContain("pay.example.com\n4,500 THB\nReference: DEP-12");
});
