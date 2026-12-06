import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cardShownOf } from "../apps/server/src/memory/card-preview";
import {
  ASK_DETAIL_PAGES,
  askPageOf,
  CARD,
} from "../apps/server/src/memory/card-request";

// Keeps decision-card docs (`card-request.ts`, `tools/t3-life-poc/briefs/`) and phone preview (`card-preview.ts`)
// aligned with the iOS UI (`AskLook.swift`, `Payment.swift`), so agents never tell the
// owner to tap a hidden button or miss a card capability.

const askLook = readFileSync(
  "apps/voice/apps/ios/Life/Items/AskLook.swift",
  "utf8"
);
const checkSwift = readFileSync(
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Check.swift",
  "utf8"
);
const paymentSwift = readFileSync(
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Payment.swift",
  "utf8"
);

test("ask/card resolves with CARD and every detail page resolves", () => {
  const cardPage = askPageOf("ask/card");
  expect(cardPage).toBeDefined();
  expect(cardPage).toContain(CARD);
  for (const page of ASK_DETAIL_PAGES) {
    expect(askPageOf(page)).toBeDefined();
    expect(cardPage).toContain(page);
  }
  expect(cardPage).not.toContain("Pages: ask/card");
});

test('t3-life-poc briefs point agents to fetch("ask/card")', () => {
  for (const path of [
    "tools/t3-life-poc/briefs/outcome.md",
    "tools/t3-life-poc/briefs/main.md",
  ]) {
    expect(readFileSync(path, "utf8")).toContain('fetch("ask/card")');
  }
});

test("cardShownOf stays aligned with iOS option hiding, footers, and bank apps", () => {
  // Put-off option rules in Swift (`Check.swift:isPutOff`, used by `AskLook.swift`).
  expect(checkSwift).toContain(
    'icon == .later || ["not-now", "wait"].contains(id) || ["Later", "Not now", "Not yet"].contains(label)'
  );
  expect(askLook).toContain("if option.isPutOff { return false }");
  expect(askLook).not.toContain("if option.looks == true");

  const base = {
    context: "Details.",
    deadline: "2026-12-10T09:00:00.000Z",
    links: [],
    onSilence: null,
    question: "Proceed?",
    title: "Check",
  };

  for (const opt of [
    { id: "a", label: "Not now" },
    { id: "b", label: "Not yet" },
    { id: "d", label: "Later" },
    { id: "wait", label: "Hold" },
    { id: "not-now", label: "Skip" },
    { icon: "later" as const, id: "c", label: "Soon" },
  ]) {
    const shown = cardShownOf(
      { ...base, options: [{ id: "go", label: "Go" }, opt] },
      undefined,
      "tap"
    );
    expect(shown).toContain(`Hidden on phone: [${opt.label}]`);
  }

  // Footers in `AskLook.swift` match `cardShownOf`.
  const footers: [
    string,
    Parameters<typeof cardShownOf>[0],
    Parameters<typeof cardShownOf>[2],
  ][] = [
    [
      "Add: it goes in your calendar with these reminders.",
      { ...base, options: [{ adds: true, id: "add", label: "Add" }] },
      "tap",
    ],
    [
      "I search once and stop at the limit.",
      { ...base, options: [{ id: "run", label: "Run", runs: true }] },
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
  expect(askLook).toContain("check.needsFoot");
  for (const [line, ask, doneSeenBy] of footers) {
    expect(checkSwift).toContain(line);
    expect(cardShownOf(ask, undefined, doneSeenBy)).toContain(
      `Footer: ${line}`
    );
  }

  // Bank app scheme mapping and gating guard in `Payment.swift` match `cardShownOf`.
  expect(paymentSwift).toContain(
    "guard filled?.role != .start else { return nil }"
  );
  expect(paymentSwift).toContain("case .thAccount?, .promptpay?: .kplus");
  expect(paymentSwift).toContain("case .iban?, .swift?: .revolut");
  for (const [scheme, app] of [
    ["th_account", "K PLUS"],
    ["promptpay", "K PLUS"],
    ["iban", "Revolut"],
    ["swift", "Revolut"],
  ] as const) {
    const shown = cardShownOf(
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
