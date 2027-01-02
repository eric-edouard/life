import { beforeEach, describe, expect, it, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { StoredDraft } from "../asks/draft";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { shownCardOf } from "../refs/refs";
import * as draftAsk from "./draft-ask";
import { readHisMailTo } from "./draft-ask";
import {
  RecentOwnerMailWarning,
  requestShownOf,
} from "./owner-request-preview";
import type { Ask } from "./request-submission";
import { OWNER_REQUESTS } from "./submitted-request-events";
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
const OWNER_REQUEST_ID = /^dec_/;

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("an agent's draft card submits directly in one call and returns shown with its chat and draft", async () => {
  const res = await submitOwnerRequest(
    "planner",
    card,
    NOW,
    chatWith("Friday works?")
  );
  expect(res.id).toMatch(OWNER_REQUEST_ID);
  expect(res.shown).toContain("Draft to Kit Moreau on whatsapp:");
  expect(res.shown).toContain("Kit Moreau, 2026-11-18T09:00: Friday works?");
  expect(res.shown).toContain("> Can you come Friday?");
  expect(agentQuestionsNow(NOW)).toHaveLength(1);
});

test("a draft with a set time says when it goes", async () => {
  const sendAt = new Date(NOW.getTime() + 86_400_000).toISOString();
  const res = await submitOwnerRequest(
    "planner",
    { ...card, sendAt },
    NOW,
    chatWith("Friday works?")
  );
  expect(res.shown).toContain(`Goes by itself at ${sendAt}, once approved`);
});

test("a draft Life can't send never says it goes by itself", () => {
  const draft: StoredDraft = {
    channel: "whatsapp",
    chat: "155@s.whatsapp.net",
    sendBlocked: "its bridge isn't on this Mac",
    text: "Can you come Friday?",
    to: "Kit Moreau",
  };
  const shown = requestShownOf(
    baseAsk({ sendAt: new Date(NOW.getTime() + 86_400_000).toISOString() }),
    draft
  );
  expect(shown).toContain("Life can't send it");
  expect(shown).not.toContain("Goes by itself");
});

// Regression (3 Dec 2026): a draft to the accountant was asked a day after he had mailed them himself from another
// inbox. When recent owner mail exists, a targeted pre-submission warning fires; acknowledging it submits cleanly.
test("a mail draft warns before submission only when he recently mailed its recipients, and submits with acknowledgeRecentMail", async () => {
  const mail = {
    at: "2026-11-17T16:00:00.000Z",
    id: "mail:m1@example.test",
    source: "mail",
    subject: "Sales figures",
  };
  const read = spyOn(draftAsk, "readHisMailTo").mockReturnValue([mail]);
  try {
    const err = await submitOwnerRequest(
      "planner",
      card,
      NOW,
      chatWith("Friday works?")
    ).then(
      () => undefined,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(RecentOwnerMailWarning);
    if (!(err instanceof RecentOwnerMailWarning)) {
      throw new Error("expected RecentOwnerMailWarning");
    }
    const { warning } = err;
    expect(warning.split("\n")[0]).toContain(
      "He already wrote to them himself"
    );
    expect(warning).toContain(
      '2026-11-17T16:00: "Sales figures" (msg:mail|mail:m1@example.test)'
    );
    expect(agentQuestionsNow(NOW)).toHaveLength(0);
    // Resubmitting with acknowledgeRecentMail submits directly.
    const res = await submitOwnerRequest(
      "planner",
      card,
      NOW,
      chatWith("Friday works?"),
      { acknowledgeRecentMail: true }
    );
    expect(res.id).toMatch(OWNER_REQUEST_ID);
    expect(agentQuestionsNow(NOW)).toHaveLength(1);
  } finally {
    read.mockRestore();
  }
});

test("his own mail to a draft: mail drafts only, from every mail source whichever inbox the draft goes from, one mail read by two sources once, newest first, three at most; a source that fails says nothing", () => {
  const sent = (at: string, id: string) => ({ at, id, subject: id });
  const sources: Parameters<typeof readHisMailTo>[2] = [
    {
      kind: "mail",
      label: "Mail",
      name: "mail",
      onMap: false,
      read: () => [],
      readSentTo: (to: readonly string[]) =>
        to.includes("ana@example.test")
          ? [
              sent("2026-11-10T09:00:00.000Z", "mail:a@x.test"),
              sent("2026-11-12T09:00:00.000Z", "mail:b@x.test"),
            ]
          : [],
      silentAfter: 1,
    },
    {
      kind: "mail",
      label: "Gmail",
      name: "gmail",
      onMap: false,
      read: () => [],
      readSentTo: () => [
        sent("2026-11-11T09:00:00.000Z", "gmail:t1/c@x.test"),
        sent("2026-11-13T09:00:00.000Z", "gmail:t2/d@x.test"),
        sent("2026-11-12T09:00:00.000Z", "gmail:t3/b@x.test"),
      ],
      silentAfter: 1,
    },
    {
      kind: "mail",
      label: "Broken",
      name: "gmail",
      onMap: false,
      read: () => [],
      readSentTo: () => {
        throw new Error("test: no access");
      },
      silentAfter: 1,
    },
    {
      kind: "chat",
      label: "WhatsApp",
      name: "whatsapp",
      onMap: false,
      read: () => [],
      silentAfter: 1,
    },
  ];
  const ids = (d: {
    cc?: string;
    channel?: string;
    styleDigest?: string;
    subject?: string;
    to: string;
  }) => readHisMailTo(d, NOW, sources).map((m) => m.id);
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
  const cc: Parameters<typeof readHisMailTo>[2] = [
    {
      kind: "mail",
      label: "Gmail",
      name: "gmail",
      onMap: false,
      read: () => [],
      readSentTo: (a: readonly string[]) => {
        asked.push([...a]);
        return [];
      },
      silentAfter: 1,
    },
  ];
  const ccDraft = { ...mail, cc: "bo@example.test", channel: "mail" };
  readHisMailTo(ccDraft, NOW, cc);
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
  // Said where they are: told they were on the card, the main session sent him to a button he could not see.
  expect(withDraft).toContain(
    'Quick edits (iPhone: not on the card until a tap on the sparkle under the draft; Android: on the card, under "Ask Life to change it"): [Shorter] [Warmer]'
  );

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

  // The `adds` footer.
  expect(
    requestShownOf(
      baseAsk({ options: [{ adds: true, id: "add", label: "Add" }] }),
      undefined,
      "tap"
    )
  ).toContain(
    "Footer: Add blocks busy time with popup reminders. No guests or email."
  );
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
  // Without a code: links and events, then amounts, then the rest.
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
  // A call before the amounts, with its role and where its number was found, as its box shows them.
  const calls = requestShownOf(
    baseAsk({
      needs: [
        { currency: "THB", kind: "amount", value: 4500 },
        {
          kind: "call",
          name: "Kit Rowan",
          number: "+33199001234",
          role: "Notary",
          source: "Kit's mail of 20 Nov",
        },
      ],
    }),
    undefined,
    "tap"
  );
  expect(calls).toContain(
    "Call Kit Rowan, +33 1 99 00 12 34 · Notary · Kit's mail of 20 Nov (one button calls it)\n4,500 THB"
  );
});

describe("option-role-matches-kit: payment preview and wire", () => {
  const start = { id: "start", label: "Begin" };
  const decline = { id: "decline", label: "No" };
  const paid = { id: "paid", label: "Paid" };
  const steps = [{ by: "agent" as const, text: "Check payment" }];
  it.each(["iban", "swift", "promptpay", "th_account"] as const)(
    "shows the %s bank link unless a plan start leads",
    (scheme) => {
      for (const plan of [undefined, steps]) {
        for (const options of [
          [start, decline],
          [decline, start],
          [decline, paid],
          [paid],
        ]) {
          const ask = baseAsk({
            needs: [{ kind: "account", number: "1234", scheme }],
            options,
            plan,
          });
          const shown = shownCardOf({
            ...ask,
            context: "Details here.",
            group: "agent question" as const,
          });
          const hasStart = shown.options.some(
            (option) => "role" in option && option.role === "start"
          );
          expect(hasStart).toBe(Boolean(plan && options.includes(start)));
          expect(
            requestShownOf(ask, undefined, "tap").includes("Bank app:")
          ).toBe(!hasStart);
        }
      }
    }
  );

  it("renders unregistered lowercase draft channels cleanly without crashing", () => {
    const ask = baseAsk({
      options: [{ id: "send", label: "Send", outgoing: true }],
    });
    const draft = {
      body: "Checking in.",
      channel: "work-mail",
      styleDigest: "none",
      subject: "Update",
      to: "Ana",
    };
    expect(requestShownOf(ask, draft, "tap")).toContain("Work-mail");
  });

  it("renders a group whose size could not be read (people: 1) as (Group) rather than (1 people)", () => {
    const ask = baseAsk({
      options: [{ id: "send", label: "Send", outgoing: true }],
    });
    const baseDraft = {
      channel: "whatsapp",
      styleDigest: "none",
      text: "On my way.",
      to: "Kit",
    };
    expect(requestShownOf(ask, { ...baseDraft, people: 1 }, "tap")).toContain(
      "Draft to Kit (Group) on whatsapp:"
    );
    expect(requestShownOf(ask, { ...baseDraft, people: 4 }, "tap")).toContain(
      "Draft to Kit (4 people) on whatsapp:"
    );
    expect(requestShownOf(ask, baseDraft, "tap")).toContain(
      "Draft to Kit on whatsapp:"
    );
  });
});
