import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  ASK_DETAIL_PAGES,
  readAskPage,
  readRequestRules,
} from "../../apps/server/src/memory/owner-requests/owner-request-pages";
import { requestShownOf } from "../../apps/server/src/memory/owner-requests/owner-request-preview";

// Keeps owner request docs (`request-submission.ts`) and phone preview (`owner-request-preview.ts`)
// aligned with the iOS UI (`AskLook.swift`, the card's body `RequestCard.swift` over `CardWords.swift`,
// `Payment.swift`), so agents never tell the owner to tap a hidden button or miss a card capability.

const askLook = readFileSync("apps/ios/Life/Items/AskLook.swift", "utf8");
const requestForOwnerSwift = readFileSync(
  "apps/ios/LifeWire/Sources/LifeWire/Models/RequestForOwner.swift",
  "utf8"
);
const ios = "apps/ios";
const cardBody = readFileSync(`${ios}/LifeUI/Cards/RequestCard.swift`, "utf8");
const callBox = readFileSync(`${ios}/LifeUI/Cards/CallBox.swift`, "utf8");
const cardBlocks = readFileSync(
  `${ios}/LifeUI/Cards/PlanSentence.swift`,
  "utf8"
);
const cardWords = readFileSync(
  `${ios}/LifeWire/Sources/LifeWire/Models/CardWords.swift`,
  "utf8"
);
const notification = readFileSync(
  `${ios}/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift`,
  "utf8"
);
const paymentSwift = readFileSync(
  "apps/ios/LifeWire/Sources/LifeWire/Models/Payment.swift",
  "utf8"
);

test("ask/owner_request resolves with CARD and every detail page resolves", () => {
  const cardPage = readAskPage("ask/owner_request");
  expect(cardPage).toBeDefined();
  expect(cardPage).toContain(readRequestRules());
  for (const page of ASK_DETAIL_PAGES) {
    expect(readAskPage(page)).toBeDefined();
    expect(cardPage).toContain(page);
  }
  expect(cardPage).not.toContain("Pages: ask/owner_request");
});

test("requestShownOf stays aligned with iOS option hiding, footers, and bank apps", () => {
  // Swift consumes canonical roles. Wave 2B annotates the legacy producer cases below with those roles.
  expect(requestForOwnerSwift).toContain("role == .later || role == .putOff");
  // The iOS rule has one source: `showsInMainRow` in LifeWire, which `AskLook.shows` delegates to.
  expect(askLook).toContain("requestForOwner.showsInMainRow(option)");
  expect(askLook).not.toContain("if option.looks == true");
  const showsInMainRow = requestForOwnerSwift.slice(
    requestForOwnerSwift.indexOf("func showsInMainRow(")
  );
  expect(showsInMainRow).toContain("if option.isPutOff { return false }");
  expect(showsInMainRow).toContain(
    "if option.role == .notYet, (option.askAgainAt ?? askAgainAt) == nil { return false }"
  );

  const base = {
    context: "Details.",
    deadline: "2026-12-10T09:00:00.000Z",
    links: [],
    onSilence: null,
    question: "Proceed?",
    title: "Decision",
  };

  for (const opt of [
    { id: "a", label: "Not now" },
    { id: "b", label: "Not yet" },
    { id: "d", label: "Later" },
    { id: "wait", label: "Hold" },
    { id: "not-now", label: "Skip" },
    { icon: "later" as const, id: "c", label: "Soon" },
  ]) {
    const shown = requestShownOf(
      { ...base, options: [{ id: "go", label: "Go" }, opt] },
      undefined,
      "tap"
    );
    expect(shown).toContain(`Hidden on phone: [${opt.label}]`);
  }

  // Footers in `AskLook.swift` match `requestShownOf`.
  const footers: [
    string,
    Parameters<typeof requestShownOf>[0],
    Parameters<typeof requestShownOf>[2],
  ][] = [
    [
      "Add blocks busy time with popup reminders. No guests or email.",
      { ...base, options: [{ adds: true, id: "add", label: "Add" }] },
      "tap",
    ],
    [
      "I watch your bank and close this when the transfer shows.",
      {
        ...base,
        doneSeenBy: "payment",
        options: [
          { id: "paid", label: "I've paid", looks: true },
          { id: "drop", label: "Drop it" },
        ],
      },
      "payment",
    ],
  ];
  expect(cardBody).toContain("requestForOwner.needsFoot");
  for (const [line, ask, doneSeenBy] of footers) {
    expect(requestForOwnerSwift).toContain(line);
    expect(requestShownOf(ask, undefined, doneSeenBy)).toContain(
      `Footer: ${line}`
    );
  }

  // Bank app scheme mapping and gating guard in `Payment.swift` match `requestShownOf`.
  expect(paymentSwift).toContain(
    "guard filled?.role != .start else { return nil }"
  );
  expect(paymentSwift).toContain("case .thAccount, .promptpay: .kplus");
  expect(paymentSwift).toContain("case .iban, .swift: .revolut");
  for (const [scheme, app] of [
    ["th_account", "K PLUS"],
    ["promptpay", "K PLUS"],
    ["iban", "Revolut"],
    ["swift", "Revolut"],
  ] as const) {
    const shown = requestShownOf(
      {
        ...base,
        needs: [{ kind: "account", number: "123", scheme }],
        options: [{ id: "go", label: "Go" }],
      },
      undefined,
      "tap"
    );
    expect(shown).toContain(`Bank app: ${app}`);
  }
});

test("the preview's order and words are the phone's: its body, its needs, its plan, its push", () => {
  // The body's order (`RequestCard`): people, words, needs, bank app, footer, plan.
  const order = [
    "people",
    "requestForOwner.cardWords",
    "requestForOwner.needParts",
    "requestForOwner.bankApp",
    "requestForOwner.needsFoot",
    "PlanSentence(",
  ].map((part) => cardBody.indexOf(part));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  // The needs' order (`needParts`): the pay code, else links, events and calls, then amounts, then the rest.
  expect(cardWords).toContain(
    "if let code = payCode { return [.payCode(code, rows: shownNeedRows)] }"
  );
  expect(cardWords).toContain(
    "return specials + amounts + (others.isEmpty ? [] : [.rows(others)])"
  );
  expect(cardWords).toContain("case .call: $0.call.map(NeedPart.call)");
  expect(callBox).toContain("[call.role, call.source]");
  // Only the app dials: the notification's box has no button.
  expect(cardBody).toContain("canCall = false");
  // The plan's sentence and the push's clip.
  expect(cardBlocks).toContain(
    'step.by == .owner ? "Your part: \\(text)\\(when)." : "I \\(text)\\(when)."'
  );
  expect(notification).toContain("static let bodyLimit = 110");
  // The code's amount is the server's reading: the phone parses no EMV code.
  expect(paymentSwift).toContain("qr.asks");
  expect(paymentSwift).not.toContain("emvFields");
  const shown = requestShownOf(
    {
      context: "Details.",
      deadline: "2026-12-10T09:00:00.000Z",
      links: [],
      onSilence: null,
      options: [{ id: "go", label: "Go" }],
      plan: [{ by: "owner", text: "Pay it", when: "today" }],
      question: "Proceed?",
      title: "Decision",
    },
    undefined,
    "tap"
  );
  expect(shown).toContain("Plan: Your part: pay it, today.");
});
