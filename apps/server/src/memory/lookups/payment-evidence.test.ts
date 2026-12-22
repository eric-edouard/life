import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { clock, DAY, HOUR, MIN, SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { readSettings, setSettings } from "../../core/settings";
import { openReadOnly } from "../../core/sqlite";
import { FileEntry } from "../../records/file-entry";
import { openWhatsapp } from "../../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { readWhatsapp } from "../../sources/whatsapp/whatsapp";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { openById } from "../reads/open-by-id";
import { FILES } from "../store/memory-paths";
import { readMessageById } from "../units/message-by-id";
import { tables } from "../units/sources";
import { readPaymentEvidenceProblem } from "./payment-evidence";
import { readChatsPage } from "./words";

// Regression suite for #3072: synthetic WhatsApp deleted-account reproduction, positive payment provenance,
// unstructured bank-detail text guard, and verbatim QR payload verification.

const CHAT = "1550001@s.whatsapp.net";
const OLD_DELETED_ACCOUNT = "999-8-77777-6";
const DELETED_ACCOUNT = "111-2-33333-4";
const DELETED_ATTACH_ACCOUNT = "333-4-55555-6";
const LIVE_ACCOUNT = "222-3-44444-5";
const LIVE_TEXT_ACCOUNT = "444-5-66666-7";
const LIVE_IBAN: string = ["DE89", "3704", "0044", "0532", "0130", "00"].join(
  " "
);
const LIVE_IBAN_COMPACT: string = LIVE_IBAN.replaceAll(" ", "");
const QR_LEN_PAD = 2;
const buildQr = (phone: string, amount: string): string =>
  [
    "000201",
    "010212",
    "29370016",
    "A000000677",
    "010111",
    "0113",
    phone,
    "530376454",
    String(amount.length).padStart(QR_LEN_PAD, "0"),
    amount,
    "5802TH",
  ].join("");
const LIVE_PHONE: string = ["0066", "8123", "45678"].join("");
const DEL_PHONE: string = ["0066", "8999", "99999"].join("");
const LIVE_QR: string = buildQr(LIVE_PHONE, "4500.00");
const FORGED_QR_SAME_ID: string = buildQr(LIVE_PHONE, "9900.00");
const DELETED_QR: string = buildQr(DEL_PHONE, "1200.00");

const WA_TYPE_TEXT = 0;
const WA_TYPE_IMAGE = 1;
const WA_TYPE_DELETED = 14;
const AMOUNT_THB = 4500;
const DEADLINE_DAYS = 2;
const OLD_MSG_DAYS = 60;
const DEL_DELAY_SEC = 17;
const OLD_DEL_DELAY_SEC = 12;
const ATTACH_DEL_DELAY_SEC = 8;
const LIVE_IMG_MIN = 30;
const LIVE_PHONE_MIN = 25;
const DEL_ATTACH_MIN = 20;
const LIVE_TEXT_MIN = 10;
const BOUNDARY_MIN = 5;
const LOOKBACK_HOURS = 3;
const TWO_HOURS = 2;
const HASH_HEX_LEN = 16;

const msgRef = (id: string): string => `msg:whatsapp|whatsapp:${CHAT}/${id}`;
const fileRef = (id: string): string => `file:whatsapp:${CHAT}/${id}`;
const BASE_OPTIONS: readonly { id: string; label: string; looks?: true }[] = [
  { id: "paid", label: "I've paid", looks: true },
  { id: "drop", label: "Drop it" },
];
const accountNeed = (number: string): Record<string, string> => ({
  bank: "Kasikornbank",
  holder: "Coral Test Co.",
  kind: "account",
  number,
});
const amountNeed = (): Record<string, number | string> => ({
  currency: "THB",
  kind: "amount",
  value: AMOUNT_THB,
});
const paymentAsk = (
  over: Record<string, unknown> = {}
): Record<string, unknown> => ({
  ask: "Pay the supplier deposit",
  context: `Live details in [supplier photo](life:${msgRef("M_LIVE_IMG")}).`,
  deadline: new Date(clock().getTime() + DEADLINE_DAYS * DAY).toISOString(),
  doneSeenBy: "payment",
  needs: [{ ...accountNeed(LIVE_ACCOUNT), scheme: "th_account" }, amountNeed()],
  options: BASE_OPTIONS,
  question: "Pay the deposit?",
  recommended: "paid",
  title: "Pay supplier deposit",
  ...over,
});

interface WaRowInput {
  at: string;
  id: string;
  media?: string;
  seenAt?: string;
  text: string;
  type: number;
}

const insertWaRow = (row: WaRowInput): void => {
  const db = openWhatsapp(ARCHIVE);
  try {
    db.run(
      `insert into messages
        (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
        values (?, ?, 'Coral Supplier', ?, 'Coral Supplier', 0, ?, ?, ?, ?, ?)`,
      [
        row.id,
        CHAT,
        CHAT,
        row.at,
        row.type,
        row.text,
        row.media ?? "",
        row.seenAt ?? row.at,
      ]
    );
  } finally {
    db.close();
  }
};

const writeFileEntry = (
  id: string,
  description: string,
  text: string
): void => {
  const hex = Buffer.from(id)
    .toString("hex")
    .padEnd(HASH_HEX_LEN, "0")
    .slice(0, HASH_HEX_LEN);
  appendJsonl(FILES, FileEntry, [
    {
      description,
      hash: hex,
      madeBy: {
        engine: "claude",
        model: "test",
        prompt: "test.v1",
        run: "2026-10-14T10-00-00",
      },
      ref: `whatsapp:${CHAT}/${id}`,
      schemaVersion: 1,
      text,
    },
  ]);
};

const cleanState = async (): Promise<void> => {
  const waBase = archiveDb("whatsapp");
  await Promise.all([
    rm(OWNER_REQUESTS, { force: true }),
    rm(FILES, { force: true }),
    ...["", "-wal", "-shm"].map((suffix) =>
      rm(`${waBase}${suffix}`, { force: true })
    ),
  ]);
};

const seedDeletedRows = (at: (offsetMs: number) => string): void => {
  const rows: WaRowInput[] = [
    {
      at: at(-TWO_HOURS * HOUR),
      id: "M_DEL",
      seenAt: at(-TWO_HOURS * HOUR + SECOND),
      text: `Transfer to Kasikorn ${DELETED_ACCOUNT}`,
      type: WA_TYPE_TEXT,
    },
    {
      at: at(-TWO_HOURS * HOUR),
      id: "M_DEL_T14",
      seenAt: at(-TWO_HOURS * HOUR + DEL_DELAY_SEC * SECOND),
      text: "",
      type: WA_TYPE_DELETED,
    },
    {
      at: at(-OLD_MSG_DAYS * DAY),
      id: "M_OLD_DEL",
      seenAt: at(-OLD_MSG_DAYS * DAY + SECOND),
      text: `Old account ${OLD_DELETED_ACCOUNT}`,
      type: WA_TYPE_TEXT,
    },
    {
      at: at(-OLD_MSG_DAYS * DAY),
      id: "M_OLD_DEL_T14",
      seenAt: at(-OLD_MSG_DAYS * DAY + OLD_DEL_DELAY_SEC * SECOND),
      text: "",
      type: WA_TYPE_DELETED,
    },
    {
      at: at(-HOUR),
      id: "M_UNREL",
      seenAt: at(-HOUR + SECOND),
      text: `Did you mean ${DELETED_ACCOUNT} from earlier? No, ignore that one.`,
      type: WA_TYPE_TEXT,
    },
  ];
  for (const row of rows) {
    insertWaRow(row);
  }
};

const seedLiveAndAttachRows = (at: (offsetMs: number) => string): void => {
  const rows: WaRowInput[] = [
    {
      at: at(-LIVE_IMG_MIN * MIN),
      id: "M_LIVE_IMG",
      media: "qr-live.jpg",
      seenAt: at(-LIVE_IMG_MIN * MIN + SECOND),
      text: "",
      type: WA_TYPE_IMAGE,
    },
    {
      at: at(-LIVE_PHONE_MIN * MIN),
      id: "M_LIVE_PHONE_ATTACH",
      media: "invoice.jpg",
      seenAt: at(-LIVE_PHONE_MIN * MIN + SECOND),
      text: "Payee phone 081-234-5678, invoice attached",
      type: WA_TYPE_IMAGE,
    },
    {
      at: at(-DEL_ATTACH_MIN * MIN),
      id: "M_DEL_ATTACH",
      media: "qr-deleted.jpg",
      seenAt: at(-DEL_ATTACH_MIN * MIN + SECOND),
      text: "",
      type: WA_TYPE_IMAGE,
    },
    {
      at: at(-DEL_ATTACH_MIN * MIN),
      id: "M_DEL_ATTACH_T14",
      seenAt: at(-DEL_ATTACH_MIN * MIN + ATTACH_DEL_DELAY_SEC * SECOND),
      text: "",
      type: WA_TYPE_DELETED,
    },
    {
      at: at(-LIVE_TEXT_MIN * MIN),
      id: "M_LIVE_TEXT",
      seenAt: at(-LIVE_TEXT_MIN * MIN + SECOND),
      text: `Coral Test Co. account ${LIVE_TEXT_ACCOUNT}\nIBAN ${LIVE_IBAN}\n${LIVE_QR}`,
      type: WA_TYPE_TEXT,
    },
  ];
  for (const row of rows) {
    insertWaRow(row);
  }
  writeFileEntry(
    "M_LIVE_IMG",
    "Bank transfer card with PromptPay QR",
    `Coral Test Co.\nInvoice 2026-12-001234567\nAccount: ${LIVE_ACCOUNT}\nPromptPay: ${LIVE_QR}`
  );
  writeFileEntry(
    "M_LIVE_PHONE_ATTACH",
    "Invoice photo",
    "Invoice #INV-2041 for 4,500 THB, phone 081-234-5678"
  );
  writeFileEntry(
    "M_DEL_ATTACH",
    "Deleted bank QR",
    `Account ${DELETED_ATTACH_ACCOUNT}\n${DELETED_QR}`
  );
};

const seedAllWhatsappRows = (): void => {
  const now = clock().getTime();
  const at = (offsetMs: number): string =>
    new Date(now + offsetMs).toISOString();
  seedDeletedRows(at);
  seedLiveAndAttachRows(at);
};

const withWhatsappEnv = async (
  body: () => Promise<void> | void
): Promise<void> => {
  await cleanState();
  const prevSources = readSettings().sources;
  setSettings({ sources: ["whatsapp"] });
  seedAllWhatsappRows();
  try {
    await body();
  } finally {
    setSettings({ sources: prevSources });
    await cleanState();
  }
};

const inspectRawSqlite = (): {
  cols: string[];
  row: { text: string; type: number } | undefined;
} => {
  const rawDb = openReadOnly(archiveDb("whatsapp"));
  try {
    const cols = rawDb
      .query<{ name: string }, []>("pragma table_info(messages)")
      .all()
      .map((c) => c.name);
    const row =
      rawDb
        .query<{ text: string; type: number }, []>(
          "select text, type from messages where id = 'M_DEL'"
        )
        .get() ?? undefined;
    return { cols, row };
  } finally {
    rawDb.close();
  }
};

const readNormalReadersForDeleted = async (): Promise<{
  byIdDeleted: boolean;
  chatText: string;
  fetchedText: string;
  isWaDeleted: boolean;
}> => {
  const since = new Date(clock().getTime() - LOOKBACK_HOURS * HOUR);
  const isWaDeleted =
    readWhatsapp(since, undefined, { archive: ARCHIVE }).find(
      (e) => e.id === `whatsapp:${CHAT}/M_DEL`
    )?.deleted === true;
  const byId = readMessageById({
    message: `whatsapp:${CHAT}/M_DEL`,
    source: "whatsapp",
  });
  const chatText =
    (await readChatsPage(
      { chat: CHAT, from: since.toISOString() },
      { whatsapp: tables().CHATS.whatsapp }
    )) ?? "";
  const fetched = await openById(msgRef("M_DEL"), undefined, undefined, () =>
    Promise.resolve("")
  );
  return {
    byIdDeleted: byId.found && byId.event.deleted === true,
    chatText,
    fetchedText: typeof fetched === "string" ? fetched : "",
    isWaDeleted,
  };
};

const askWithNeeds = (extraNeed: Record<string, unknown>): Promise<unknown> =>
  submitOwnerRequest(
    "planner",
    paymentAsk({
      needs: [accountNeed(LIVE_ACCOUNT), amountNeed(), extraNeed],
    })
  );

describe("payment-deleted-whatsapp-account-blocked: reproduction", () => {
  it("reproduces #3072: direct SQLite query sees deleted account unmarked while normal API and fetch mark it (deleted)", async () => {
    await withWhatsappEnv(async () => {
      const raw = inspectRawSqlite();
      expect(raw.cols).not.toContain("deleted");
      expect(raw.row).toStrictEqual({
        text: `Transfer to Kasikorn ${DELETED_ACCOUNT}`,
        type: WA_TYPE_TEXT,
      });
      const normal = await readNormalReadersForDeleted();
      expect(normal.isWaDeleted && normal.byIdDeleted).toBe(true);
      expect(normal.chatText).toContain(
        `Kasikorn ${DELETED_ACCOUNT} (deleted)`
      );
      expect(normal.fetchedText).toContain("(deleted)");
    });
  });

  it("matches formatted/unformatted accounts and rejects substrings inside longer numbers", async () => {
    await withWhatsappEnv(() => {
      const boundaryText = [
        ["Ref 99", "2223444445", "00"].join(""),
        "Wrong 222-3-44444-5-0",
        "Other 0-222-3-44444-5",
      ].join("\n");
      insertWaRow({
        at: new Date(clock().getTime() - BOUNDARY_MIN * MIN).toISOString(),
        id: "M_BOUNDARY",
        seenAt: new Date(
          clock().getTime() - BOUNDARY_MIN * MIN + SECOND
        ).toISOString(),
        text: boundaryText,
        type: WA_TYPE_TEXT,
      });
      expect(
        readPaymentEvidenceProblem({
          context: `See [photo](life:${msgRef("M_LIVE_IMG")}).`,
          needs: [{ kind: "account", number: "2223444445" }],
        })
      ).toBeUndefined();
      expect(
        readPaymentEvidenceProblem({
          context: `See [msg](life:${msgRef("M_LIVE_TEXT")}).`,
          needs: [{ kind: "account", number: LIVE_IBAN_COMPACT }],
        })
      ).toBeUndefined();
      expect(
        readPaymentEvidenceProblem({
          context: `See [boundary](life:${msgRef("M_BOUNDARY")}).`,
          needs: [{ kind: "account", number: LIVE_ACCOUNT }],
        })
      ).toContain("was not found in the live non-deleted text");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: source guards", () => {
  it("refuses missing evidence, deleted messages/attachments, bare chats and unreadable sources", async () => {
    await withWhatsappEnv(async () => {
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: "Copied directly from WhatsApp.",
            needs: [accountNeed(OLD_DELETED_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("has no cited live source");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Account from [their message](life:${msgRef("M_DEL")}).`,
            needs: [accountNeed(DELETED_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("cites a deleted source");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `From [deleted attachment](life:${fileRef("M_DEL_ATTACH")}).`,
            needs: [accountNeed(DELETED_ATTACH_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("cites a deleted source");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `In [Coral chat](life:chat:whatsapp|${CHAT}).`,
          })
        )
      ).rejects.toThrow("not a message, file, unit or observation ref");
      setSettings({ sources: [] });
      await expect(submitOwnerRequest("planner", paymentAsk())).rejects.toThrow(
        "whatsapp is off"
      );
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: qr guards", () => {
  it("refuses deleted QR attachment, omitted QR ref, and forged same-ID QR payload", async () => {
    await withWhatsappEnv(async () => {
      await expect(
        askWithNeeds({
          kind: "qr",
          payload: DELETED_QR,
          ref: fileRef("M_DEL_ATTACH"),
          source: "Coral WhatsApp",
        })
      ).rejects.toThrow("cannot be verified");
      await expect(
        askWithNeeds({
          kind: "qr",
          payload: LIVE_QR,
          source: "Coral WhatsApp",
        })
      ).rejects.toThrow("must cite its source message or file in `ref`");
      await expect(
        askWithNeeds({
          kind: "qr",
          payload: FORGED_QR_SAME_ID,
          ref: msgRef("M_LIVE_PHONE_ATTACH"),
          source: "Coral WhatsApp",
        })
      ).rejects.toThrow("does not match the live text");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: text guards and live pass", () => {
  it("refuses bank text needs and accepts verified live replacement with Reference/Invoice text", async () => {
    await withWhatsappEnv(async () => {
      await expect(
        askWithNeeds({
          kind: "text",
          label: "Bank account",
          text: DELETED_ACCOUNT,
        })
      ).rejects.toThrow("bank or account details go in an `account` need");
      await expect(
        askWithNeeds({ kind: "text", label: "Note", text: LIVE_IBAN })
      ).rejects.toThrow("bank or account details go in an `account` need");
      const ok = await submitOwnerRequest(
        "planner",
        paymentAsk({
          context: `Replacement in [live photo](life:${fileRef("M_LIVE_IMG")}).`,
          needs: [
            { ...accountNeed(LIVE_ACCOUNT), scheme: "th_account" },
            amountNeed(),
            { kind: "text", label: "Reference", text: "INV-2041" },
            { kind: "text", label: "Invoice", text: "2026-12-001234567" },
            {
              kind: "qr",
              payload: LIVE_QR,
              ref: fileRef("M_LIVE_IMG"),
              source: "Coral WhatsApp photo",
            },
          ],
        })
      );
      expect(ok.id).toStartWith("dec_");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: unstructured bank details", () => {
  it("rejects unstructured deleted bank details in text needs and context while keeping genuine invoice refs", async () => {
    await withWhatsappEnv(async () => {
      await expect(
        askWithNeeds({
          kind: "text",
          label: "Kasikorn",
          text: DELETED_ACCOUNT,
        })
      ).rejects.toThrow("bank or account details go in an `account` need");
      expect(
        readPaymentEvidenceProblem({
          context: `Pay [live photo](life:${fileRef("M_LIVE_IMG")}).`,
          doneSeenBy: "payment",
          needs: [{ kind: "text", label: "Kasikorn", text: DELETED_ACCOUNT }],
        })
      ).toContain("was not found in the live non-deleted text");
      await expect(
        askWithNeeds({
          kind: "text",
          label: "Reference",
          text: DELETED_ACCOUNT,
        })
      ).rejects.toThrow("was not found in the live non-deleted text");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Pay Kasikorn ${DELETED_ACCOUNT} from [live photo](life:${fileRef("M_LIVE_IMG")}).`,
            needs: [
              { ...accountNeed(LIVE_ACCOUNT), scheme: "th_account" },
              amountNeed(),
            ],
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
    });
  });
});

const seedBoundaryRow = (id: string, text: string): string => {
  const ts = clock().getTime() - LIVE_TEXT_MIN * MIN;
  insertWaRow({
    at: new Date(ts).toISOString(),
    id,
    seenAt: new Date(ts + SECOND).toISOString(),
    text,
    type: WA_TYPE_TEXT,
  });
  return msgRef(id);
};

const partialProblemsForSep = (
  sep: string,
  index: number
): [string | undefined, string | undefined] => {
  const joined = ["222", "3", "44444", "5"].join(sep);
  const preRef = seedBoundaryRow(`M_PRE_${index}`, `Account 0${sep}${joined}`);
  const postRef = seedBoundaryRow(
    `M_POST_${index}`,
    `Account ${joined}${sep}9`
  );
  return [
    readPaymentEvidenceProblem({
      context: `[pre](life:${preRef})`,
      needs: [{ kind: "account", number: LIVE_ACCOUNT }],
    }),
    readPaymentEvidenceProblem({
      context: `[post](life:${postRef})`,
      needs: [{ kind: "account", number: LIVE_ACCOUNT }],
    }),
  ];
};

describe("payment-deleted-whatsapp-account-blocked: separator boundaries", () => {
  it("rejects partial account matches across every supported separator", async () => {
    await withWhatsappEnv(() => {
      const seps = [" ", "\t", "\u00A0", "-", "."];
      const problems = seps.flatMap((sep, index) =>
        partialProblemsForSep(sep, index)
      );
      expect(
        problems.every(
          (p) =>
            p?.includes("was not found in the live non-deleted text") === true
        )
      ).toBe(true);
      const listRef = seedBoundaryRow(
        "M_LIST_ITEM",
        `Pay account:\n1. ${LIVE_ACCOUNT}`
      );
      expect(
        readPaymentEvidenceProblem({
          context: `[item](life:${listRef})`,
          needs: [{ kind: "account", number: LIVE_ACCOUNT }],
        })
      ).toBeUndefined();
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: repudiated evidence and prose", () => {
  it("rejects repudiated or conflicting deleted+live citations while accepting affirmative replacements", async () => {
    await withWhatsappEnv(async () => {
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `See [old](life:${msgRef("M_DEL")}) and [follow-up](life:${msgRef("M_UNREL")}).`,
            needs: [accountNeed(DELETED_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("cites a deleted source");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `See [follow-up](life:${msgRef("M_UNREL")}).`,
            needs: [accountNeed(DELETED_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("is repudiated by a cited source");
      const replaceRef = seedBoundaryRow(
        "M_REPLACE",
        `Ignore old account ${DELETED_ACCOUNT}. Please transfer to ${LIVE_ACCOUNT}.`
      );
      expect(
        readPaymentEvidenceProblem({
          context: `[msg](life:${replaceRef})`,
          needs: [{ kind: "account", number: DELETED_ACCOUNT }],
        })
      ).toContain("is repudiated by a cited source");
      expect(
        readPaymentEvidenceProblem({
          context: `[msg](life:${replaceRef})`,
          needs: [{ kind: "account", number: LIVE_ACCOUNT }],
        })
      ).toBeUndefined();
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: prose and Unicode hyphens", () => {
  it("rejects deleted account numbers in question/title/ask and Unicode-hyphen bank text needs", async () => {
    await withWhatsappEnv(async () => {
      const nbHyphenAccount = ["111", "2", "33333", "4"].join("\u2011");
      await expect(
        askWithNeeds({
          kind: "text",
          label: "Kasikorn",
          text: nbHyphenAccount,
        })
      ).rejects.toThrow("bank or account details go in an `account` need");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Replacement in [live photo](life:${fileRef("M_LIVE_IMG")}).`,
            needs: [accountNeed(LIVE_ACCOUNT), amountNeed()],
            question: `Transfer to Kasikorn ${DELETED_ACCOUNT}?`,
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Replacement in [live photo](life:${fileRef("M_LIVE_IMG")}).`,
            needs: [accountNeed(LIVE_ACCOUNT), amountNeed()],
            title: `Pay ${nbHyphenAccount}`,
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: conflicts, invoice, option labels, spaced hyphens", () => {
  it("rejects conflicting live citations and bare invoice references as account needs", async () => {
    await withWhatsappEnv(async () => {
      const oldLiveRef = seedBoundaryRow(
        "M_OLD_LIVE",
        `Account ${DELETED_ACCOUNT}`
      );
      const rejectRef = seedBoundaryRow(
        "M_REJECT_OLD",
        `Do not use account ${DELETED_ACCOUNT}. Use ${LIVE_ACCOUNT}.`
      );
      const invOnlyRef = seedBoundaryRow(
        "M_INV_ONLY",
        "Invoice 2026-12-001234567"
      );
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `See [old](life:${oldLiveRef}) and [update](life:${rejectRef}).`,
            needs: [accountNeed(DELETED_ACCOUNT), amountNeed()],
          })
        )
      ).rejects.toThrow("repudiated by a cited source");
      expect(
        readPaymentEvidenceProblem({
          context: `See [old](life:${oldLiveRef}) and [update](life:${rejectRef}).`,
          needs: [{ kind: "account", number: LIVE_ACCOUNT }],
        })
      ).toBeUndefined();
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `See [invoice](life:${invOnlyRef}).`,
            needs: [accountNeed("2026-12-001234567"), amountNeed()],
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
    });
  });
});

describe("payment-deleted-whatsapp-account-blocked: option labels, spaced hyphens, hyphenated IBANs", () => {
  it("rejects option labels, spaced hyphens and hyphenated IBANs without live provenance", async () => {
    await withWhatsappEnv(async () => {
      const spacedHyphen = "111 - 2 - 33333 - 4";
      const hyphenIban = ["DE89", "3704", "0044", "0532", "0130", "00"].join(
        "-"
      );
      await expect(
        askWithNeeds({ kind: "text", label: "Kasikorn", text: spacedHyphen })
      ).rejects.toThrow("bank or account details go in an `account` need");
      await expect(
        askWithNeeds({ kind: "text", label: "Note", text: hyphenIban })
      ).rejects.toThrow("bank or account details go in an `account` need");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Replacement in [live photo](life:${fileRef("M_LIVE_IMG")}).`,
            needs: [accountNeed(LIVE_ACCOUNT), amountNeed()],
            question: `Transfer to ${spacedHyphen}?`,
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
      await expect(
        submitOwnerRequest(
          "planner",
          paymentAsk({
            context: `Replacement in [live photo](life:${fileRef("M_LIVE_IMG")}).`,
            needs: [accountNeed(LIVE_ACCOUNT), amountNeed()],
            options: [
              { id: "paid", label: `Paid to ${DELETED_ACCOUNT}`, looks: true },
              { id: "no", label: "Not now" },
            ],
          })
        )
      ).rejects.toThrow("was not found in the live non-deleted text");
    });
  });
});
