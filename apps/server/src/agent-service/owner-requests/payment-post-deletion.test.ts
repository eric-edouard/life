import { describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY, MIN, SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { readSettings, setSettings } from "../../core/settings";
import { openReadOnly } from "../../core/sqlite";
import { matterRowsNowOf } from "../../host/matters/matter-rows";
import {
  readOpenRequestForOwner,
  readOpenRequests,
  readOpenRequestsAndKey,
  readPendingOwnerRequests,
  requestsForReaderOf,
} from "../../host/owner-requests/inbox";
import { readLifeConversation } from "../../host/owner-requests/life-thread";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import {
  readPaymentEvidenceProblem,
  withoutUnsafePaymentDetails,
} from "../../memory/reads/payment-evidence";
import { reindex } from "../../memory/search/index-writer";
import {
  FILES,
  INDEX,
  OBSERVATIONS,
  UNITS,
} from "../../memory/store/memory-paths";
import { localDate } from "../../memory/time/zone-store";
import { Observation } from "../../records/observation";
import { Unit } from "../../records/unit";
import { openWhatsapp } from "../../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { unit as unitFixture } from "../../test-data/record-fixtures";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { checkPendingOwnerRequests } from "./gate";

const turnReads: typeof import("../../agent-service-reads/agent-service-turn-reads") =
  await import("../../agent-service-reads/agent-service-turn-reads");
const requestAssignments: typeof import("../../agent-service-reads/owner-request-assignment-reads") =
  await import("../../agent-service-reads/owner-request-assignment-reads");
const ownerState: typeof import("../../host/owner-requests/owner-state") =
  await import("../../host/owner-requests/owner-state");
const requestModel: typeof import("../../memory/owner-requests/owner-request-model") =
  await import("../../memory/owner-requests/owner-request-model");

// Post-submission deletion safety (#3072): once a cited payment source is deleted after submission or delivery,
// gate sends back pending cards, inbox withholds delivered cards and invalidates ifNot, Life thread never leaks
// them via closedCardOf, and withPayeeAccountsOf drops deleted IBANs.

const CHAT = "1550002@s.whatsapp.net";
const LIVE_ACCOUNT = "444-5-66666-7";
const LIVE_IBAN: string = ["DE89", "3704", "0044", "0532", "0130", "00"].join(
  " "
);
const LIVE_IBAN_HYPHEN: string = [
  "DE89",
  "3704",
  "0044",
  "0532",
  "0130",
  "00",
].join("-");
const LIVE_ACCOUNT_SPACED: string = ["444", "5", "66666", "7"].join(" - ");
const LIVE_QR: string = [
  "000201",
  "010212",
  "29370016",
  "A000000677",
  "010111",
  "0113",
  "0066",
  "8123",
  "45678",
  "530376454",
  "07",
  "4500.00",
  "5802TH",
].join("");
const UNIT_HASH: string = ["0123", "4567", "89ab", "cdef"].join("");
const WA_TYPE_TEXT = 0;
const WA_TYPE_DELETED = 14;
const AMOUNT_THB = 4500;
const DEADLINE_DAYS = 2;
const LIVE_MIN = 10;
const POST_DEL_SEC = 5;
const PAGE_LIMIT = 20;
const SHORT_LIMIT = 10;
const MONTH_LEN = 7;
const OBS_CONFIDENCE = 0.9;
const OBS_IMPORTANCE = 2;

const msgRef = (id: string): string => `msg:whatsapp|whatsapp:${CHAT}/${id}`;

interface WaRow {
  at: string;
  id: string;
  seenAt: string;
  text: string;
  type: number;
}

const insertWaRow = (row: WaRow): void => {
  const db = openWhatsapp(ARCHIVE);
  try {
    db.run(
      `insert into messages
        (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
        values (?, ?, 'Coral Supplier', ?, 'Coral Supplier', 0, ?, ?, ?, '', ?)`,
      [row.id, CHAT, CHAT, row.at, row.type, row.text, row.seenAt]
    );
  } finally {
    db.close();
  }
};

const readWaAt = (id: string): string => {
  const db = openReadOnly(archiveDb("whatsapp"));
  try {
    const row = db
      .query<{ at: string }, [string]>("select at from messages where id = ?")
      .get(id);
    if (row === null) {
      throw new Error(`missing synthetic message ${id}`);
    }
    return row.at;
  } finally {
    db.close();
  }
};

const deleteMsg = (id: string): void => {
  const at = readWaAt(id);
  insertWaRow({
    at,
    id: `${id}_T14`,
    seenAt: new Date(Date.parse(at) + POST_DEL_SEC * SECOND).toISOString(),
    text: "",
    type: WA_TYPE_DELETED,
  });
};

const cleanState = async (): Promise<void> => {
  const dbFiles = [archiveDb("whatsapp"), INDEX].flatMap((base) =>
    ["", "-wal", "-shm"].map((suffix) => `${base}${suffix}`)
  );
  await Promise.all([
    rm(OWNER_REQUESTS, { force: true }),
    rm(FILES, { force: true }),
    rm(OBSERVATIONS, { force: true, recursive: true }),
    rm(UNITS, { force: true, recursive: true }),
    ...dbFiles.map((file) => rm(file, { force: true })),
  ]);
};

const resetEnv = async (
  spies: ReturnType<typeof spyOn>[],
  prevSources: ReturnType<typeof readSettings>["sources"]
): Promise<void> => {
  for (const spy of spies.toReversed()) {
    spy.mockRestore();
  }
  setSettings({ sources: prevSources });
  await cleanState();
};

const withEnv = async (
  body: (spies: ReturnType<typeof spyOn>[]) => Promise<void>
): Promise<void> => {
  await cleanState();
  const prevSources = readSettings().sources;
  setSettings({ sources: ["whatsapp"] });
  const liveAt = new Date(clock().getTime() - LIVE_MIN * MIN).toISOString();
  insertWaRow({
    at: liveAt,
    id: "M_LIVE",
    seenAt: new Date(Date.parse(liveAt) + SECOND).toISOString(),
    text: `Coral Test Co. account ${LIVE_ACCOUNT}\nIBAN ${LIVE_IBAN}\n${LIVE_QR}`,
    type: WA_TYPE_TEXT,
  });
  const spies: ReturnType<typeof spyOn>[] = [];
  try {
    await body(spies);
  } finally {
    await resetEnv(spies, prevSources);
  }
};

const requireFull = <T extends object>(
  res: T | { unchanged: true; version: string }
): T => {
  if ("unchanged" in res) {
    throw new Error("expected full response, received unchanged");
  }
  return res;
};

const submitLivePaymentCard = (): Promise<{ id: string }> =>
  submitOwnerRequest("planner", {
    agent: "agt_000000000001",
    ask: "Pay supplier deposit",
    context: `From [live message](life:${msgRef("M_LIVE")}).`,
    deadline: new Date(clock().getTime() + DEADLINE_DAYS * DAY).toISOString(),
    doneSeenBy: "payment",
    needs: [
      {
        bank: "Kasikornbank",
        holder: "Coral Test Co.",
        kind: "account",
        number: LIVE_ACCOUNT,
        scheme: "th_account",
      },
      { currency: "THB", kind: "amount", value: AMOUNT_THB },
      {
        kind: "qr",
        payload: LIVE_QR,
        ref: msgRef("M_LIVE"),
        source: "Coral WhatsApp",
      },
    ],
    options: [
      { id: "paid", label: "I've paid", looks: true },
      { id: "drop", label: "Drop it" },
    ],
    question: "Pay the deposit?",
    recommended: "paid",
    title: "Pay supplier deposit",
  });

const readCardPresence = async (
  cardId: string,
  ifNot?: string
): Promise<{
  inInbox: boolean;
  inOpening: boolean;
  inThread: boolean;
  version: string;
}> => {
  const inbox = requireFull(
    await readPendingOwnerRequests(PAGE_LIMIT, { his: true, ifNot })
  );
  const thread = requireFull(await readLifeConversation());
  return {
    inInbox: inbox.requestsForOwner.some((c) => c.ref === cardId),
    inOpening:
      thread.opening?.asks.some((a) => a.kind === "ask" && a.ref === cardId) ??
      false,
    inThread: thread.items.some((i) => i.kind === "ask" && i.ref === cardId),
    version: inbox.version,
  };
};

const gateDeletedPendingCard = async (
  spies: ReturnType<typeof spyOn>[]
): Promise<string> => {
  const { id } = await submitLivePaymentCard();
  deleteMsg("M_LIVE");
  const gateDir = await mkdtemp(join(tmpdir(), "life-pay-gate-"));
  const agentService: AgentService = {
    db: openAgentServiceStore(join(gateDir, "d.sqlite")),
    runtimes: {},
  };
  try {
    spies.push(
      spyOn(turnReads, "lastTurnsOf").mockReturnValue(new Map()),
      spyOn(requestAssignments, "requestAssignmentsOf").mockReturnValue(
        new Map([[id, "asg_000000000001"]])
      ),
      spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
        line: "available",
      })
    );
    await checkPendingOwnerRequests(agentService, clock());
    return id;
  } finally {
    agentService.db.close();
    await rm(gateDir, { force: true, recursive: true });
  }
};

const seedIndexedIbanObs = async (
  obsId: string,
  unitId: string
): Promise<void> => {
  const liveAt = readWaAt("M_LIVE");
  const day = localDate(liveAt);
  appendJsonl(join(UNITS, `${day}.jsonl`), Unit, [
    unitFixture({
      date: day,
      end: new Date(Date.parse(liveAt) + MIN).toISOString(),
      id: unitId,
      key: CHAT,
      refs: [`whatsapp:${CHAT}/M_LIVE`],
      source: "whatsapp",
      start: new Date(Date.parse(liveAt) - MIN).toISOString(),
      title: "Coral Supplier",
    }),
  ]);
  const obsRow = Observation.parse(
    JSON.parse(
      JSON.stringify({
        about: "person:coral",
        at: liveAt,
        confidence: OBS_CONFIDENCE,
        date: day,
        id: obsId,
        importance: OBS_IMPORTANCE,
        madeBy: {
          engine: "claude",
          model: "test",
          prompt: "test.v1",
          run: "2026-10-14T10-00-00",
          unitHash: UNIT_HASH,
        },
        quote: "Please wire 4500 EUR",
        schemaVersion: 1,
        source: { channel: "whatsapp", ref: `whatsapp:${CHAT}/M_LIVE` },
        speaker: "person:coral",
        subjects: ["person:coral"],
        text: "Pay Coral 4500 EUR",
        type: "to_do",
        tz: "UTC",
        unit: unitId,
        validFrom: day,
      }).replace(
        `"validFrom":"${day}"`,
        `"area":null,"validFrom":"${day}","validTo":null,"when":null`
      )
    )
  );
  appendJsonl(
    join(OBSERVATIONS, `${day.slice(0, MONTH_LEN)}.jsonl`),
    Observation,
    [obsRow]
  );
  await reindex();
};

const setupYourMoveIbanCard = async (
  obsId: string,
  spies: ReturnType<typeof spyOn>[]
): Promise<InboxRequestForOwner> => {
  await seedIndexedIbanObs(obsId, "unit_0000000000aa");
  const card: InboxRequestForOwner = JSON.parse(
    JSON.stringify({
      about: [],
      asker: "life",
      cardVersion: "0000000000000000",
      clips: [],
      context: "Pay Coral 4500 EUR",
      group: "your move",
      kind: "your move",
      likelyPeople: [],
      links: [],
      needs: [
        {
          currency: "EUR",
          kind: "amount",
          line: "4,500 EUR",
          value: AMOUNT_THB,
        },
      ],
      onMatters: [],
      openingPart: "now",
      options: [{ id: "done", label: "Done" }],
      pushId: "0000000000000001",
      question: "Done?",
      ref: obsId,
      ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
      subject: obsId,
      title: "Pay Coral 4500 EUR",
    }).replace(
      `"title":"Pay Coral 4500 EUR"`,
      `"at":null,"contactsCard":null,"deadline":null,"draft":null,"goal":null,"matter":null,"notSent":null,"onSilence":null,"said":null,"since":null,"title":"Pay Coral 4500 EUR"`
    )
  );
  spies.push(
    spyOn(requestModel, "ownerRequestsAndKeyNow").mockResolvedValue({
      generation: 0,
      key: "k1",
      requestsForOwner: [card],
    })
  );
  return card;
};

describe("payment-post-deletion: delivered card withholding", () => {
  it("withholds delivered payment cards after source deletion across inbox, ifNot and Life thread without leaking closedCardOf", async () => {
    await withEnv(async () => {
      const { id } = await submitLivePaymentCard();
      recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
      const before = await readCardPresence(id);
      expect({
        inInbox: before.inInbox,
        inThread: before.inThread,
      }).toStrictEqual({ inInbox: true, inThread: true });
      expect(
        await readPendingOwnerRequests(PAGE_LIMIT, {
          his: true,
          ifNot: before.version,
        })
      ).toStrictEqual({ unchanged: true, version: before.version });
      deleteMsg("M_LIVE");
      const after = await readCardPresence(id, before.version);
      expect(after.version).not.toBe(before.version);
      expect({
        inInbox: after.inInbox,
        inOpening: after.inOpening,
        inThread: after.inThread,
      }).toStrictEqual({ inInbox: false, inOpening: false, inThread: false });
    });
  });

  it("gate sends back pending payment card when cited message is deleted before gating", async () => {
    await withEnv(async (spies) => {
      const id = await gateDeletedPendingCard(spies);
      const gated = agentQuestionsNow().find((d) => d.id === id);
      expect(gated?.state).toBe("sent_back");
      expect(gated?.delivered?.verdict).toBe("send_back");
      expect(gated?.delivered?.rules).toStrictEqual(["payment evidence"]);
    });
  });
});

describe("payment-post-deletion: IBAN cache", () => {
  it("withPayeeAccountsOf drops deleted IBANs and invalidates ifNot", async () => {
    await withEnv(async (spies) => {
      const card = await setupYourMoveIbanCard("obs_0000000000aa", spies);
      const before = requireFull(
        await readPendingOwnerRequests(SHORT_LIMIT, { his: true })
      );
      expect(
        before.requestsForOwner[0]?.needs?.some(
          (n) => n.kind === "account" && n.number === LIVE_IBAN
        )
      ).toBe(true);
      deleteMsg("M_LIVE");
      const after = requireFull(
        await readPendingOwnerRequests(SHORT_LIMIT, {
          his: true,
          ifNot: before.version,
        })
      );
      expect(after.version).not.toBe(before.version);
      expect(
        after.requestsForOwner[0]?.needs?.some((n) => n.kind === "account")
      ).toBe(false);
      expect(
        requestsForReaderOf([card], true)[0]?.needs?.some(
          (n) => n.kind === "account"
        )
      ).toBe(false);
    });
  });
});

describe("payment-post-deletion: obs/unit provenance", () => {
  it("obs_ and unit_ provenance pass while live and fail after message deletion", async () => {
    await withEnv(async () => {
      const obsId = "obs_0000000000aa";
      const unitId = "unit_0000000000aa";
      await seedIndexedIbanObs(obsId, unitId);
      const need = [{ kind: "account", number: LIVE_ACCOUNT }];
      expect(
        readPaymentEvidenceProblem({
          context: `[f](life:${obsId})`,
          needs: need,
        })
      ).toBeUndefined();
      expect(
        readPaymentEvidenceProblem({
          context: `[u](life:${unitId})`,
          needs: need,
        })
      ).toBeUndefined();
      deleteMsg("M_LIVE");
      expect(
        readPaymentEvidenceProblem({
          context: `[f](life:${obsId})`,
          needs: need,
        })
      ).toContain("cites a deleted source");
      expect(
        readPaymentEvidenceProblem({
          context: `[u](life:${unitId})`,
          needs: need,
        })
      ).toContain("cites a deleted source");
    });
  });
});

const submitDeliveredPaymentWithContext = async (
  context: string
): Promise<string> => {
  const { id } = await submitOwnerRequest("planner", {
    ask: "Transfer the dive deposit?",
    context,
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    doneSeenBy: "payment",
    needs: [
      {
        bank: "Kasikornbank",
        holder: "Coral Test Co.",
        kind: "account",
        number: LIVE_ACCOUNT,
        scheme: "th_account",
      },
      { currency: "THB", kind: "amount", value: AMOUNT_THB },
      { kind: "text", label: "Reference", text: "INV-2041" },
      {
        kind: "qr",
        payload: LIVE_QR,
        ref: msgRef("M_LIVE"),
        source: "Coral WhatsApp",
      },
    ],
    onSilence: undefined,
    options: [
      { id: "paid", label: `Paid to ${LIVE_ACCOUNT}`, looks: true },
      { id: "no", label: "Not now" },
    ],
    question: `Transfer deposit to ${LIVE_ACCOUNT_SPACED} or ${LIVE_IBAN_HYPHEN}?`,
    recommended: "paid",
    title: `Pay Coral ${LIVE_ACCOUNT}`,
  });
  recordDelivered(id, { verdict: "deliver" }, clock());
  return id;
};

const closedCardSummaryOf = (
  items: readonly { kind: string; ref?: string }[],
  id: string,
  expectedOutcome: string
): {
  hasAccount: boolean;
  hasHyphenIban: boolean;
  hasOutcome: boolean;
  hasQr: boolean;
  hasRedacted: boolean;
  hasRef: boolean;
  hasSpacedAccount: boolean;
  kind: string | undefined;
} => {
  const item = items.find((i) => i.kind === "ask" && i.ref === id);
  const raw = JSON.stringify(item);
  return {
    hasAccount: raw.includes(LIVE_ACCOUNT),
    hasHyphenIban: raw.includes(LIVE_IBAN_HYPHEN),
    hasOutcome: raw.includes(expectedOutcome),
    hasQr: raw.includes(LIVE_QR),
    hasRedacted: raw.includes("[payment details removed]"),
    hasRef: raw.includes("INV-2041"),
    hasSpacedAccount: raw.includes(LIVE_ACCOUNT_SPACED),
    kind: item?.kind,
  };
};

describe("payment-post-deletion: closed cards withhold deleted details", () => {
  it("preserves historical answer while stripping deleted account, QR and context details", async () => {
    await withEnv(async () => {
      const id = await submitDeliveredPaymentWithContext(
        `Pay ${LIVE_ACCOUNT} from [live message](life:${msgRef("M_LIVE")}).`
      );
      await answerSubmittedRequest(id, ["paid"]);
      const before = requireFull(await readLifeConversation());
      deleteMsg("M_LIVE");
      const after = requireFull(
        await readLifeConversation({ ifNot: before.version })
      );
      expect(
        closedCardSummaryOf(after.items, id, '"options":["paid"]')
      ).toStrictEqual({
        hasAccount: false,
        hasHyphenIban: false,
        hasOutcome: true,
        hasQr: false,
        hasRedacted: true,
        hasRef: true,
        hasSpacedAccount: false,
        kind: "ask",
      });
    });
  });

  it("preserves withdrawal outcome while stripping deleted payment details", async () => {
    await withEnv(async () => {
      const id = await submitDeliveredPaymentWithContext(
        `Pay ${LIVE_ACCOUNT} from [live message](life:${msgRef("M_LIVE")}).`
      );
      await submitOwnerRequest("planner", {
        why: "Paid in person instead",
        withdraw: id,
      });
      deleteMsg("M_LIVE");
      const after = requireFull(await readLifeConversation());
      expect(
        closedCardSummaryOf(after.items, id, "Paid in person instead")
      ).toStrictEqual({
        hasAccount: false,
        hasHyphenIban: false,
        hasOutcome: true,
        hasQr: false,
        hasRedacted: true,
        hasRef: true,
        hasSpacedAccount: false,
        kind: "ask",
      });
    });
  });
});

describe("payment-post-deletion: closed text need labels", () => {
  it("strips legacy text needs carrying deleted bank numbers in their label", async () => {
    await withEnv(() => {
      deleteMsg("M_LIVE");
      const sanitizedLegacy = withoutUnsafePaymentDetails({
        context: `[deleted](life:${msgRef("M_LIVE")})`,
        doneSeenBy: "payment",
        needs: [
          { kind: "text", label: `Kasikorn ${LIVE_ACCOUNT}`, text: "Coral" },
          { kind: "text", label: "Reference", text: "INV-2041" },
        ],
      });
      expect(sanitizedLegacy.needs).toStrictEqual([
        { kind: "text", label: "Reference", text: "INV-2041" },
      ]);
      return Promise.resolve();
    });
  });
});

const readOpenAndMatterSnapshot = async (
  id: string
): Promise<{
  inKey: boolean;
  inOpen: boolean;
  key: string;
  needsYou: boolean | undefined;
  pendingCount: number | undefined;
}> => {
  const open = await readOpenRequests();
  const keyed = await readOpenRequestsAndKey();
  const [row] = matterRowsNowOf(
    [{ id: "matter_000000003072", status: "moving" }],
    open.map((c) => ({
      ...c,
      matter: { id: "matter_000000003072", name: "Coral invoice" },
    }))
  );
  return {
    inKey: keyed.requestsForOwner.some((c) => c.ref === id),
    inOpen: open.some((c) => c.ref === id),
    key: keyed.key,
    needsYou: row?.needsYou,
    pendingCount: row?.pendingOwnerRequestCount,
  };
};

describe("payment-post-deletion: open request readers and matter counts", () => {
  it("withholds deleted-source payment cards from readOpenRequests, readOpenRequestForOwner, readOpenRequestsAndKey and matter counts", async () => {
    await withEnv(async () => {
      const id = await submitDeliveredPaymentWithContext(
        `Pay ${LIVE_ACCOUNT} from [live message](life:${msgRef("M_LIVE")}).`
      );
      const before = await readOpenAndMatterSnapshot(id);
      deleteMsg("M_LIVE");
      const after = await readOpenAndMatterSnapshot(id);
      expect({
        afterInKey: after.inKey,
        afterInOpen: after.inOpen,
        afterNeedsYou: after.needsYou,
        afterPendingCount: after.pendingCount,
        beforeInOpen: before.inOpen,
        beforeNeedsYou: before.needsYou,
        beforePendingCount: before.pendingCount,
        keyChanged: after.key !== before.key,
      }).toStrictEqual({
        afterInKey: false,
        afterInOpen: false,
        afterNeedsYou: false,
        afterPendingCount: 0,
        beforeInOpen: true,
        beforeNeedsYou: true,
        beforePendingCount: 1,
        keyChanged: true,
      });
      await expect(readOpenRequestForOwner(id)).rejects.toThrow(
        "no longer open"
      );
    });
  });
});

describe("payment-post-deletion: draft bank details", () => {
  it("blocks and redacts unverified bank details in payment card drafts while leaving owner-typed cards intact", async () => {
    await withEnv(() => {
      deleteMsg("M_LIVE");
      const card = {
        context: `[deleted](life:${msgRef("M_LIVE")})`,
        doneSeenBy: "payment",
        draft: {
          bubbles: [`Transfer to ${LIVE_ACCOUNT}`],
          quoted: {
            subject: `Account ${LIVE_ACCOUNT}`,
            text: `Use Kasikorn ${LIVE_ACCOUNT}`,
          },
          recent: [{ text: `Bank account ${LIVE_ACCOUNT}` }],
          subject: `Pay ${LIVE_ACCOUNT}`,
          text: `Paid to Kasikorn ${LIVE_ACCOUNT}`,
          translation: `Transferring to ${LIVE_ACCOUNT}`,
          translations: [`Sending to ${LIVE_ACCOUNT}`],
        },
      };
      const sanitizedDraft = JSON.stringify(
        withoutUnsafePaymentDetails(card).draft
      );
      const typed = { ...card, origin: "typed" as const };
      expect({
        hasRedacted: sanitizedDraft.includes("[payment details removed]"),
        leakedAccount: sanitizedDraft.includes(LIVE_ACCOUNT),
        problem: readPaymentEvidenceProblem(card)?.includes(
          "cites a deleted source"
        ),
        typedProblem: readPaymentEvidenceProblem(typed),
        typedUnchanged: withoutUnsafePaymentDetails(typed),
      }).toStrictEqual({
        hasRedacted: true,
        leakedAccount: false,
        problem: true,
        typedProblem: undefined,
        typedUnchanged: typed,
      });
      return Promise.resolve();
    });
  });
});

describe("payment-post-deletion: draft quoted and recent previews", () => {
  it("blocks and redacts deleted bank details appearing only in stored draft quoted/recent previews after resolution", async () => {
    await withEnv(() => {
      const card = {
        context: `Confirm reply ([live](life:${msgRef("M_LIVE")})).`,
        doneSeenBy: "payment",
        draft: {
          quoted: {
            subject: `Invoice ref ${LIVE_ACCOUNT}`,
            text: `Please pay Kasikorn ${LIVE_ACCOUNT}`,
          },
          recent: [{ text: `Account ${LIVE_ACCOUNT}` }],
          text: "Confirming transfer now.",
        },
      };
      const beforeProblem = readPaymentEvidenceProblem(card);
      deleteMsg("M_LIVE");
      const afterProblem = readPaymentEvidenceProblem(card);
      const sanitized = withoutUnsafePaymentDetails(card);
      expect({
        afterProblem: afterProblem?.includes("cites a deleted source"),
        beforeProblem,
        quotedHasAccount: JSON.stringify(sanitized.draft.quoted).includes(
          LIVE_ACCOUNT
        ),
        recentHasAccount: JSON.stringify(sanitized.draft.recent).includes(
          LIVE_ACCOUNT
        ),
        textPreserved: sanitized.draft.text,
      }).toStrictEqual({
        afterProblem: true,
        beforeProblem: undefined,
        quotedHasAccount: false,
        recentHasAccount: false,
        textPreserved: "Confirming transfer now.",
      });
      return Promise.resolve();
    });
  });
});
