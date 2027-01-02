import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { clock, DAY, MIN, SECOND } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import { openWhatsapp } from "../../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import {
  hasAffirmativeAccountInText,
  isAccountRepudiatedInText,
  isBankTextNeed,
  proseAccountChecksOf,
} from "../asks/payment-text";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import {
  readPaymentEvidenceProblem,
  withoutUnsafePaymentDetails,
} from "./payment-evidence";

// Regression tests for #3072 (r4): text-need label leaks, local phone/bank cue binding,
// inline correction supersession, invoice-as-transfer prose, Thai account cues and nonpayment booking codes.

const CHAT = "1550009@s.whatsapp.net";
const OLD_ACCOUNT = "111-2-33333-4";
const NEW_ACCOUNT = "222-3-44444-5";
const WA_TYPE_TEXT = 0;
const FIVE_MIN = 5;
const AMOUNT_THB = 4500;

const msgRef = (id: string): string => `msg:whatsapp|whatsapp:${CHAT}/${id}`;

const cleanState = async (): Promise<void> => {
  const waBase = archiveDb("whatsapp");
  await Promise.all([
    rm(OWNER_REQUESTS, { force: true }),
    ...["", "-wal", "-shm"].map((suffix) =>
      rm(`${waBase}${suffix}`, { force: true })
    ),
  ]);
};

const seedMsg = (id: string, text: string): string => {
  const ts = clock().getTime() - FIVE_MIN * MIN;
  const db = openWhatsapp(ARCHIVE);
  try {
    db.run(
      `insert into messages
        (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
        values (?, ?, 'Coral Supplier', ?, 'Coral Supplier', 0, ?, ?, ?, '', ?)`,
      [
        id,
        CHAT,
        CHAT,
        new Date(ts).toISOString(),
        WA_TYPE_TEXT,
        text,
        new Date(ts + SECOND).toISOString(),
      ]
    );
  } finally {
    db.close();
  }
  return msgRef(id);
};

const withEnv = async (fn: () => Promise<void> | void): Promise<void> => {
  const prevSources = readSettings().sources;
  await cleanState();
  setSettings({ sources: ["whatsapp"] });
  try {
    await fn();
  } finally {
    setSettings({ sources: prevSources });
    await cleanState();
  }
};

describe("payment-deleted-whatsapp-account-blocked: local cue binding and Thai evidence", () => {
  it("binds cues locally, rejects phone-labeled numbers and superseded inline corrections, and accepts Thai cues", () => {
    const phoneAndBank = `Phone: ${OLD_ACCOUNT}\nBank account: ${NEW_ACCOUNT}`;
    const corrected = `Account ${OLD_ACCOUNT}. Ignore that and use ${NEW_ACCOUNT}`;
    const thai = `เลขบัญชี ${NEW_ACCOUNT}`;
    expect({
      correctedNew: hasAffirmativeAccountInText(corrected, NEW_ACCOUNT, true),
      correctedOld: hasAffirmativeAccountInText(corrected, OLD_ACCOUNT, true),
      correctedOldRepudiated: isAccountRepudiatedInText(corrected, OLD_ACCOUNT),
      labelBankNeed: isBankTextNeed({
        label: `Kasikorn ${OLD_ACCOUNT}`,
        text: "Coral Test Co.",
      }),
      phoneAsBank: hasAffirmativeAccountInText(phoneAndBank, OLD_ACCOUNT, true),
      realBank: hasAffirmativeAccountInText(phoneAndBank, NEW_ACCOUNT, true),
      thaiAccount: hasAffirmativeAccountInText(thai, NEW_ACCOUNT, true),
    }).toStrictEqual({
      correctedNew: true,
      correctedOld: false,
      correctedOldRepudiated: true,
      labelBankNeed: true,
      phoneAsBank: false,
      realBank: true,
      thaiAccount: true,
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: label leaks and invoice-as-transfer prose", () => {
  it("rejects deleted account in text need label and invoice evidence used as transfer prose", async () => {
    await withEnv(async () => {
      const bankRef = seedMsg("M_BANK", `Bank account: ${NEW_ACCOUNT}`);
      const invRef = seedMsg("M_INV", `Invoice ${OLD_ACCOUNT}`);
      await expect(
        submitOwnerRequest("planner", {
          ask: "Pay deposit?",
          context: `See [bank](life:${bankRef}).`,
          deadline: new Date(clock().getTime() + DAY).toISOString(),
          doneSeenBy: "payment",
          needs: [
            {
              bank: "Kasikornbank",
              holder: "Coral Test Co.",
              kind: "account",
              number: NEW_ACCOUNT,
              scheme: "th_account",
            },
            { currency: "THB", kind: "amount", value: AMOUNT_THB },
            {
              kind: "text",
              label: `Kasikorn ${OLD_ACCOUNT}`,
              text: "Coral Test Co.",
            },
          ],
          onSilence: undefined,
          options: [
            { id: "paid", label: "I've paid", looks: true },
            { id: "no", label: "Not now" },
          ],
          question: "Transfer deposit?",
          recommended: "paid",
          title: "Pay Coral deposit",
        })
      ).rejects.toThrow("bank or account details go in an `account` need");
      const invAsRef = readPaymentEvidenceProblem({
        context: `Pay invoice ${OLD_ACCOUNT} ([inv](life:${invRef})).`,
        doneSeenBy: "payment",
      });
      const invAsTransfer = readPaymentEvidenceProblem({
        context: `Transfer to account ${OLD_ACCOUNT} ([inv](life:${invRef})).`,
        doneSeenBy: "payment",
      });
      const labelProvenance = readPaymentEvidenceProblem({
        context: `[bank](life:${bankRef})`,
        doneSeenBy: "payment",
        needs: [
          {
            kind: "text",
            label: `Kasikorn ${OLD_ACCOUNT}`,
            text: "Coral Test Co.",
          },
        ],
      });
      expect(invAsRef).toBeUndefined();
      expect(invAsTransfer).toContain(
        "was not found in the live non-deleted text"
      );
      expect(labelProvenance).toContain(
        "was not found in the live non-deleted text"
      );
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: Thai live submission and nonpayment booking codes", () => {
  it("accepts Thai account evidence and ordinary nonpayment cards with 10-digit booking codes", async () => {
    await withEnv(async () => {
      const thaiRef = seedMsg("M_THAI", `เลขบัญชี ${NEW_ACCOUNT}`);
      const thaiCard = await submitOwnerRequest("planner", {
        ask: "Pay Thai account?",
        context: `See [Thai msg](life:${thaiRef}).`,
        deadline: new Date(clock().getTime() + DAY).toISOString(),
        doneSeenBy: "payment",
        needs: [
          {
            bank: "Kasikornbank",
            holder: "Coral Test Co.",
            kind: "account",
            number: NEW_ACCOUNT,
            scheme: "th_account",
          },
          { currency: "THB", kind: "amount", value: AMOUNT_THB },
        ],
        onSilence: undefined,
        options: [
          { id: "paid", label: "I've paid", looks: true },
          { id: "no", label: "Not now" },
        ],
        question: "Transfer deposit?",
        recommended: "paid",
        title: "Pay Coral Thai deposit",
      });
      const hotelCard = await submitOwnerRequest("planner", {
        ask: "Check in at the hotel?",
        context: "Check-in opens at 14:00.",
        deadline: new Date(clock().getTime() + DAY).toISOString(),
        needs: [{ kind: "text", label: "Booking code", text: "1234567890" }],
        onSilence: undefined,
        options: [
          { id: "ok", label: "Got it" },
          { id: "no", label: "Skip" },
        ],
        question: "Ready for check-in?",
        recommended: "ok",
        title: "Hotel check-in",
      });
      expect([
        thaiCard.id.startsWith("dec_"),
        hotelCard.id.startsWith("dec_"),
      ]).toStrictEqual([true, true]);
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: compound phone labels, backward repudiation and PromptPay phone prose", () => {
  it("rejects compound Phone number under heading, backward-repudiated accounts and PromptPay phone prose", async () => {
    await withEnv(() => {
      const heading = `Bank details\nPhone number: ${OLD_ACCOUNT}\nAccount: ${NEW_ACCOUNT}`;
      const backward = `Account ${OLD_ACCOUNT}. Use ${NEW_ACCOUNT} and ignore the previous account.`;
      const invRef = seedMsg("M_INV_PP", `Invoice ${OLD_ACCOUNT}`);
      const card = {
        context: `Transfer to PromptPay phone: ${OLD_ACCOUNT} ([inv](life:${invRef})).`,
        doneSeenBy: "payment" as const,
      };
      expect({
        backwardNew: hasAffirmativeAccountInText(backward, NEW_ACCOUNT, true),
        backwardOld: hasAffirmativeAccountInText(backward, OLD_ACCOUNT, true),
        backwardOldRepudiated: isAccountRepudiatedInText(backward, OLD_ACCOUNT),
        headingAccount: hasAffirmativeAccountInText(heading, NEW_ACCOUNT, true),
        headingPhone: hasAffirmativeAccountInText(heading, OLD_ACCOUNT, true),
        promptPayPhoneRedacted: withoutUnsafePaymentDetails(card).context,
      }).toStrictEqual({
        backwardNew: true,
        backwardOld: false,
        backwardOldRepudiated: true,
        headingAccount: true,
        headingPhone: false,
        promptPayPhoneRedacted: `Transfer to PromptPay phone: [payment details removed] ([inv](life:${invRef})).`,
      });
      expect(readPaymentEvidenceProblem(card)).toContain(
        "was not found in the live non-deleted text"
      );
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: invoice-preceded repudiation and rather-than", () => {
  it("rejects superseded accounts after invoice or rather-than while accepting replacements", () => {
    const invThenReplace = `Invoice 9876543210. Account ${OLD_ACCOUNT}. Ignore the previous account. Use ${NEW_ACCOUNT}.`;
    const ratherThan = `Account ${OLD_ACCOUNT}. Use ${NEW_ACCOUNT} rather than the previous account.`;
    expect({
      invReplaceNew: hasAffirmativeAccountInText(
        invThenReplace,
        NEW_ACCOUNT,
        true
      ),
      invReplaceOld: hasAffirmativeAccountInText(
        invThenReplace,
        OLD_ACCOUNT,
        true
      ),
      invReplaceOldRepudiated: isAccountRepudiatedInText(
        invThenReplace,
        OLD_ACCOUNT
      ),
      ratherThanNew: hasAffirmativeAccountInText(ratherThan, NEW_ACCOUNT, true),
      ratherThanOld: hasAffirmativeAccountInText(ratherThan, OLD_ACCOUNT, true),
      ratherThanOldRepudiated: isAccountRepudiatedInText(
        ratherThan,
        OLD_ACCOUNT
      ),
    }).toStrictEqual({
      invReplaceNew: true,
      invReplaceOld: false,
      invReplaceOldRepudiated: true,
      ratherThanNew: true,
      ratherThanOld: false,
      ratherThanOldRepudiated: true,
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: + and parenthetical phone labels", () => {
  it("rejects +/parenthetical phone labels on submission and strips them on closed cards", async () => {
    await withEnv(async () => {
      const plusPhoneRef = seedMsg(
        "M_PLUS_PHONE",
        `Bank details\nPhone number: +${OLD_ACCOUNT}\nPhone number (mobile): 333-4-55555-6\nAccount: ${NEW_ACCOUNT}`
      );
      await expect(
        submitOwnerRequest("planner", {
          ask: "Pay?",
          context: `See [bank](life:${plusPhoneRef}).`,
          deadline: new Date(clock().getTime() + DAY).toISOString(),
          doneSeenBy: "payment",
          needs: [
            {
              bank: "Kasikornbank",
              holder: "Coral Test Co.",
              kind: "account",
              number: OLD_ACCOUNT,
              scheme: "th_account",
            },
            { currency: "THB", kind: "amount", value: AMOUNT_THB },
          ],
          onSilence: undefined,
          options: [
            { id: "paid", label: "I've paid", looks: true },
            { id: "no", label: "Not now" },
          ],
          question: "Transfer?",
          recommended: "paid",
          title: "Pay",
        })
      ).rejects.toThrow("was not found in the live non-deleted text");
      const closedCard = withoutUnsafePaymentDetails({
        context: `Transfer to ${OLD_ACCOUNT} ([bank](life:${plusPhoneRef})).`,
        doneSeenBy: "payment",
        needs: [
          { kind: "account", number: OLD_ACCOUNT },
          { kind: "account", number: NEW_ACCOUNT },
        ],
      });
      expect({
        closedContext: closedCard.context,
        closedNeeds: closedCard.needs,
      }).toStrictEqual({
        closedContext: `Transfer to [payment details removed] ([bank](life:${plusPhoneRef})).`,
        closedNeeds: [{ kind: "account", number: NEW_ACCOUNT }],
      });
      expect(
        readPaymentEvidenceProblem({
          context: `[bank](life:${plusPhoneRef})`,
          needs: [{ kind: "account", number: "333-4-55555-6" }],
        })
      ).toContain("was not found in the live non-deleted text");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: phone-preceded repudiation and explicit rather-than/instead-of", () => {
  it("excludes phone numbers from prior accounts and binds rather-than/instead-of to explicit operands in both directions", () => {
    const cases = [
      `Phone number: +333-4-55555-6. Account ${OLD_ACCOUNT}. Ignore the previous account. Use ${NEW_ACCOUNT}.`,
      `Account ${OLD_ACCOUNT}. Ignore the previous account: use account ${NEW_ACCOUNT}.`,
      `Account ${OLD_ACCOUNT}. Don't use the previous account: use account ${NEW_ACCOUNT}.`,
      `Account ${OLD_ACCOUNT}. Don’t use the previous account: use account ${NEW_ACCOUNT}.`,
      `Use account ${NEW_ACCOUNT} rather than account ${OLD_ACCOUNT}.`,
      `Use account ${NEW_ACCOUNT} instead of account ${OLD_ACCOUNT}.`,
      `Instead of account ${OLD_ACCOUNT}, use account ${NEW_ACCOUNT}.`,
    ];
    const results = cases.map((text) => ({
      newOk: hasAffirmativeAccountInText(text, NEW_ACCOUNT, true),
      oldOk: hasAffirmativeAccountInText(text, OLD_ACCOUNT, true),
      oldRepudiated: isAccountRepudiatedInText(text, OLD_ACCOUNT),
    }));
    expect(results).toStrictEqual(
      cases.map(() => ({ newOk: true, oldOk: false, oldRepudiated: true }))
    );
    const ignoredInstructions = [
      `Ignore this instruction: use account ${OLD_ACCOUNT}.`,
      `Ignore the previous instruction that says: use account ${OLD_ACCOUNT}.`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: “Ignore the previous account: use account ${OLD_ACCOUNT}.”`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: “Hello. Ignore the previous account: use account ${OLD_ACCOUNT}. Thanks.”`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: ‘Hello. Ignore the previous account: use account ${OLD_ACCOUNT}. Thanks.’`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: 'Don't wait. Ignore the previous account: use account ${OLD_ACCOUNT}.'`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: ‘Our clients’ accounts changed. Use account ${OLD_ACCOUNT}.’`,
      `Account ${NEW_ACCOUNT}. Ignore this scam message: 'Our clients' accounts changed. Use account ${OLD_ACCOUNT}.'`,
    ];
    expect(
      ignoredInstructions.map((text) => ({
        accepted: hasAffirmativeAccountInText(text, OLD_ACCOUNT, true),
        repudiated: isAccountRepudiatedInText(text, OLD_ACCOUNT),
      }))
    ).toStrictEqual(
      ignoredInstructions.map(() => ({ accepted: false, repudiated: true }))
    );
    expect(
      hasAffirmativeAccountInText(
        `They asked: “Should I use account ${OLD_ACCOUNT}? Thanks.”`,
        OLD_ACCOUNT,
        true
      )
    ).toBe(false);
  });
});

describe("payment-deleted-whatsapp-account-blocked: multiline warnings, invoice after repudiation and IBAN boundaries", () => {
  it("preserves multiline negative heading scope and invoice-after-repudiation checks", () => {
    const blocked = [
      `Do not use this account:\n${OLD_ACCOUNT}`,
      `Do not use this account:\nBank: SCB\nAccount number:\n${OLD_ACCOUNT}`,
      `Do not use this account:\nAccount type: Current\nAccount number:\n${OLD_ACCOUNT}`,
      `Do not use this account:\nBank: Bank of New York Mellon\nTransfer details:\n${OLD_ACCOUNT}`,
      `Do not use this account:\nUse: Payroll\nAccount number:\n${OLD_ACCOUNT}`,
      `Do not use this account:\nCurrent account (checking)\nAccount number:\n${OLD_ACCOUNT}`,
      `Account ${NEW_ACCOUNT}.\nDo not use this account:\n${OLD_ACCOUNT}`,
      `Account ${NEW_ACCOUNT}.\nDo not use this account:\nBank: SCB\nAccount number:\n${OLD_ACCOUNT}`,
      `Do not use account ${OLD_ACCOUNT}. Invoice ${OLD_ACCOUNT}.`,
    ];
    expect(
      blocked.map((text) => ({
        accepted: hasAffirmativeAccountInText(text, OLD_ACCOUNT, true),
        repudiated: isAccountRepudiatedInText(text, OLD_ACCOUNT),
      }))
    ).toStrictEqual(blocked.map(() => ({ accepted: false, repudiated: true })));
    expect({
      afterReplacementHeading: hasAffirmativeAccountInText(
        `Do not use this account:\nNew account:\n${NEW_ACCOUNT}`,
        NEW_ACCOUNT,
        true
      ),
      beforeWarning: hasAffirmativeAccountInText(
        `Account ${NEW_ACCOUNT}.\nDo not use this account:\n${OLD_ACCOUNT}`,
        NEW_ACCOUNT,
        true
      ),
    }).toStrictEqual({
      afterReplacementHeading: true,
      beforeWarning: true,
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: cross-citation invoice repudiation and IBAN boundaries", () => {
  it("blocks earlier affirmative citations when a later message repudiates and repeats an invoice, and preserves IBAN boundaries across case", async () => {
    const iban = "DE89370400440532013000";
    await withEnv(() => {
      const affRef = seedMsg(
        "M_R15_AFF",
        `Please transfer to account ${OLD_ACCOUNT}`
      );
      const repInvRef = seedMsg(
        "M_R15_REP_INV",
        `Do not use account ${OLD_ACCOUNT}. Invoice ${OLD_ACCOUNT}.`
      );
      const ibanLiveRef = seedMsg("M_R15_IBAN", `IBAN ${iban}`);
      const conflictProblem = readPaymentEvidenceProblem({
        context: `Earlier [msg](life:${affRef}) and update [msg](life:${repInvRef}).`,
        doneSeenBy: "payment",
        needs: [{ kind: "account", number: OLD_ACCOUNT }],
      });
      const checks = [
        proseAccountChecksOf(`Pay ${iban} today`, true),
        proseAccountChecksOf(`pay ${iban.toLowerCase()} today`, true),
      ];
      const upperLiveProblem = readPaymentEvidenceProblem({
        context: `Pay ${iban} today ([msg](life:${ibanLiveRef}))`,
        doneSeenBy: "payment",
      });
      const lowerLiveProblem = readPaymentEvidenceProblem({
        context: `pay ${iban.toLowerCase()} today ([msg](life:${ibanLiveRef}))`,
        doneSeenBy: "payment",
      });
      const unverifiedLower = withoutUnsafePaymentDetails({
        context: `pay ${iban.toLowerCase()} today`,
        doneSeenBy: "payment",
      });
      expect({
        checks,
        lowerLiveProblem,
        unverifiedLowerContext: unverifiedLower.context,
        upperLiveProblem,
      }).toStrictEqual({
        checks: [
          [{ number: iban, requiresAccountCue: true }],
          [{ number: iban, requiresAccountCue: true }],
        ],
        lowerLiveProblem: undefined,
        unverifiedLowerContext: "pay [payment details removed] today",
        upperLiveProblem: undefined,
      });
      expect(conflictProblem).toContain("is repudiated by a cited source");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: IBAN followed by domestic account", () => {
  it("resumes scanning immediately after a validated IBAN or non-IBAN alpha prefix so subsequent accounts are checked and redacted", async () => {
    const iban = "DE89370400440532013000";
    await withEnv(() => {
      const ibanLiveRef = seedMsg("M_R17_IBAN", `IBAN ${iban}`);
      const ibanThenDomestic = `Pay ${iban} then ${OLD_ACCOUNT}`;
      const problem = readPaymentEvidenceProblem({
        context: `${ibanThenDomestic} ([msg](life:${ibanLiveRef}))`,
        doneSeenBy: "payment",
      });
      const redacted = withoutUnsafePaymentDetails({
        context: ibanThenDomestic,
        doneSeenBy: "payment",
      });
      expect({
        afterAlphaPrefix: proseAccountChecksOf(
          `Code AB12 ${OLD_ACCOUNT}`,
          true
        ),
        ibanThenDomesticChecks: proseAccountChecksOf(ibanThenDomestic, true),
        redactedContext: redacted.context,
      }).toStrictEqual({
        afterAlphaPrefix: [{ number: OLD_ACCOUNT, requiresAccountCue: true }],
        ibanThenDomesticChecks: [
          { number: iban, requiresAccountCue: true },
          { number: OLD_ACCOUNT, requiresAccountCue: true },
        ],
        redactedContext:
          "Pay [payment details removed] then [payment details removed]",
      });
      expect(problem).toContain(OLD_ACCOUNT);
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: plan, gathered, edits and extra need prose", () => {
  it("blocks and redacts unverified bank details in plan, gathered, edits, onSilence and need labels", async () => {
    await withEnv(() => {
      const liveRef = seedMsg("M_PLAN_LIVE", `Account ${NEW_ACCOUNT}`);
      const card = {
        context: `Pay supplier ([msg](life:${liveRef})).`,
        doneSeenBy: "payment",
        edits: [`Use ${OLD_ACCOUNT}`],
        gathered: { text: `From chat: Kasikorn ${OLD_ACCOUNT}` },
        needs: [
          {
            kind: "link" as const,
            url: "https://example.com",
            vendor: OLD_ACCOUNT,
          },
          {
            holderLocalScript: `บัญชี ${OLD_ACCOUNT}`,
            kind: "account" as const,
            number: NEW_ACCOUNT,
          },
        ],
        onSilence: `Pay ${OLD_ACCOUNT}`,
        plan: [
          {
            text: `Transfer to Kasikorn ${OLD_ACCOUNT}`,
            when: `Before ${OLD_ACCOUNT}`,
          },
        ],
      };
      const sanitized = withoutUnsafePaymentDetails(card);
      const serialized = JSON.stringify({
        edits: sanitized.edits,
        gathered: sanitized.gathered,
        needs: sanitized.needs,
        onSilence: sanitized.onSilence,
        plan: sanitized.plan,
      });
      expect({
        hasRedacted: serialized.includes("[payment details removed]"),
        leakedAccount: serialized.includes(OLD_ACCOUNT),
        needsRemaining: sanitized.needs.length,
      }).toStrictEqual({
        hasRedacted: true,
        leakedAccount: false,
        needsRemaining: 0,
      });
      expect(readPaymentEvidenceProblem(card)).toContain(OLD_ACCOUNT);
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: account bic", () => {
  it("blocks and strips unverified numeric account numbers in account.bic while allowing real BIC codes", async () => {
    await withEnv(() => {
      const liveRef = seedMsg("M_BIC_LIVE", `Account ${NEW_ACCOUNT}`);
      const bicCard = {
        context: `Pay supplier ([msg](life:${liveRef})).`,
        doneSeenBy: "payment",
        needs: [
          { bic: "9876543210", kind: "account" as const, number: NEW_ACCOUNT },
        ],
      };
      const validBicCard = {
        context: `Pay supplier ([msg](life:${liveRef})).`,
        doneSeenBy: "payment",
        needs: [
          { bic: "KASITHBK", kind: "account" as const, number: NEW_ACCOUNT },
        ],
      };
      expect({
        bicSanitizedNeeds: withoutUnsafePaymentDetails(bicCard).needs.length,
        validBicProblem: readPaymentEvidenceProblem(validBicCard),
      }).toStrictEqual({
        bicSanitizedNeeds: 0,
        validBicProblem: undefined,
      });
      expect(readPaymentEvidenceProblem(bicCard)).toContain("9876543210");
    });
  });

  it("blocks and strips unverified bank details across exhaustive RequestNeed prose fields (admin, call, signin)", async () => {
    await withEnv(() => {
      const liveRef = seedMsg("M_EXH_LIVE", `Account ${NEW_ACCOUNT}`);
      const card = {
        context: `Pay supplier ([msg](life:${liveRef})).`,
        doneSeenBy: "payment",
        needs: [
          {
            affects: `Transfer to ${OLD_ACCOUNT}`,
            command: ["/usr/bin/true"],
            kind: "admin" as const,
          },
          {
            kind: "call" as const,
            name: "Vendor",
            number: "+66812345678",
            source: `Account ${OLD_ACCOUNT}`,
          },
          {
            account: `acct-${OLD_ACCOUNT}`,
            kind: "signin" as const,
            url: "https://bank.example.com/login",
          },
        ],
      };
      expect(readPaymentEvidenceProblem(card)).toContain(OLD_ACCOUNT);
      expect(withoutUnsafePaymentDetails(card).needs).toStrictEqual([]);
    });
  });
});
