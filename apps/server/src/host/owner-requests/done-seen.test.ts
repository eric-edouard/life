import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";

import { clock, DAY, iso } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { EVENT_CHANNELS } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import {
  OWNER_REQUEST_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { needsShownOf } from "../../memory/asks/needs";
import {
  answerSubmittedRequest,
  recordDoneSeen,
} from "../../memory/needs-owner/answer-submitted-request";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { submittedRequestOf } from "../../memory/needs-owner/submitted-request-summary";
import {
  OWNER_REQUEST_SELF_CHECK,
  readRequestRules,
} from "../../memory/owner-requests/owner-request-pages";
import {
  doneSeenByOf,
  OWNER_REQUESTS,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { openById } from "../../memory/reads/open-by-id";
import { localDate } from "../../memory/time/zone-store";
import {
  registerPaymentsBackend,
  unregisterPaymentsBackend,
} from "../../payments/backend";
import type { Payment, PaymentsBackend } from "../../payments/contract";
import { openWhatsapp } from "../../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { storedCardVersionNow } from "../../test-data/card-version";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";
import { lookForDone, lookForPaymentsDone, readSeenDone } from "./done-seen";

// A payment card (the asks contract, step 1): Life looks in his accounts for the amount on his "I've paid", and while
// the card is open. Made-up payees, accounts and payments throughout.

const NEEDS = [
  {
    bank: "Test Bank",
    holder: "Blue Reef Test Co.",
    kind: "account",
    number: "012-3-45678-9",
    scheme: "th_account",
  },
  { currency: "THB", kind: "amount", value: 4500 },
  { copy: true, kind: "text", label: "Reference", text: "DEP-12" },
];
const OPTIONS = [
  { id: "paid", label: "I've paid", looks: true },
  { id: "drop", label: "Drop it" },
];
const WA_CHAT = "155@s.whatsapp.net";
const WA_REF = `msg:whatsapp|whatsapp:${WA_CHAT}/M1`;
const qrOf = (amount: string): string =>
  [
    "00020101021229370016A000000677",
    "01011101130066",
    `812345678530376454${String(amount.length).padStart(2, "0")}${amount}5802TH`,
  ].join("");
const QR_SAME: string = qrOf("4500.00");
const QR_OTHER: string = qrOf("4800.50");
const removeWhatsappArchive = async (): Promise<void> => {
  const base = archiveDb("whatsapp");
  await Promise.all(
    ["", "-wal", "-shm"].map((s) => rm(`${base}${s}`, { force: true }))
  );
};
const seedPaymentSource = async (): Promise<void> => {
  await removeWhatsappArchive();
  const db = openWhatsapp(ARCHIVE);
  try {
    db.run(
      "insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt) values ('M1', ?, 'Blue Reef', ?, 'Blue Reef', 0, '2026-10-14T08:00:00.000Z', 0, ?, '', '2026-10-14T08:00:01.000Z'), ('M2', ?, 'Blue Reef', ?, 'Blue Reef', 0, '2026-10-14T08:01:00.000Z', 0, ?, '', '2026-10-14T08:01:01.000Z')",
      [
        WA_CHAT,
        WA_CHAT,
        `Blue Reef Test Co. account 012-3-45678-9\n${QR_SAME}`,
        WA_CHAT,
        WA_CHAT,
        `Blue Reef Test Co. updated QR\n${QR_OTHER}`,
      ]
    );
  } finally {
    db.close();
  }
};

const transfer = (over = {}) =>
  submitOwnerRequest("planner", {
    context: `Deposit details from [Blue Reef's WhatsApp](life:${WA_REF}).`,
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    doneSeenBy: "payment",
    needs: NEEDS,
    onSilence: null,
    options: OPTIONS,
    question: "Pay the deposit by Monday?",
    title: "Pay the dive course deposit",
    ...over,
  });

/** A payment booked now, out unless `amount` is positive. */
const payment = (over: Partial<Payment> = {}): Payment => ({
  amount: -4500,
  category: "transfer",
  currency: "THB",
  date: localDate(iso(Date.now())),
  eur: -118.4,
  id: "p1",
  merchant: "Blue Reef Test Co.",
  note: null,
  paidAt: iso(Date.now()),
  spending: true,
  ...over,
});
let booked: Payment[] = [];
let reads: ReturnType<typeof spyOn<PaymentsBackend, "between">>;
let listed: { mockRestore: () => void };

const testMoneyBackend: PaymentsBackend = {
  between: () => Promise.resolve(booked),
  integration: {
    privacy: "Local.",
    requirements: [],
    value: { answer: "€84.", ask: "What did I spend?" },
  },
  readSync: () => Promise.resolve({ error: null, okAt: null }),
};

beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  await seedPaymentSource();
  unregisterPaymentsBackend("demo-bank");
  registerPaymentsBackend("demo-bank", testMoneyBackend, "Demo Bank");
  setSettings({ sources: ["whatsapp"] });
  booked = [];
  reads = spyOn(testMoneyBackend, "between").mockImplementation(() =>
    Promise.resolve(booked)
  );
  listed = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(() =>
    Promise.resolve(
      agentQuestionsNow()
        .filter((d) => d.state === "open")
        .map((d): OpenRequestForOwner => ({
          about: [],
          asker: d.asker,
          at: d.at,
          cardVersion: storedCardVersionNow(d.id),
          clips: [],
          confirm: [],
          context: d.context || null,
          deadline: d.deadline,
          draft: d.draft ?? null,
          goal: null,
          group: "agent question",
          isWaitingOnOwner: true,
          kind: "agent question",
          lifeLinks: [],
          likelyPeople: [],
          links: d.links,
          matter: null,
          notSent: null,
          onMatters: [],
          onSilence: d.onSilence,
          options: [],
          pushId: "",
          question: d.question,
          ref: d.id,
          ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
          said: null,
          since: null,
          subject: d.subject ?? null,
          title: d.title,
        }))
    )
  );
});
afterEach(() => {
  reads.mockRestore();
  listed.mockRestore();
  unregisterPaymentsBackend("demo-bank");
});
afterAll(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  await removeWhatsappArchive();
});

/** His answer through `answer_request_for_owner`, with every step it reports. */
const answer = async (ref: string, options: string[], note?: string) => {
  const steps: Record<string, unknown>[] = [];
  const r = await answerWithResult(
    ref,
    {
      cardVersion: storedCardVersionNow(ref),
      options,
      ...(note !== undefined && note !== "" ? { note } : {}),
    },
    {
      answerKey: "tap-1",
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => {
        steps.push(s);
      },
    }
  );
  return { r, steps };
};
/** What the asker's poll from `from` hears: past the half-open window's end, so a line written this instant is in. */
const eventsOf = async (from: Date) => {
  await Bun.sleep(5);
  return pollOwnerRequests(
    OWNER_REQUEST_ANSWERED,
    ownerRequestCursorOf(from),
    "planner"
  ).events;
};

test("his I've paid finds the payment: Life looks, the card ends, the asker hears doneSeen", async () => {
  booked = [payment()];
  const from = new Date(Date.now() - 1000);
  const { id } = await transfer();
  const { r, steps } = await answer(id, ["paid"]);
  expectWire("answer_request_for_owner_done_seen", r, true);
  expect(steps.map((s) => s.plan ?? s.step)).toEqual([
    ["recorded", "looking", "done_seen"],
    "recorded",
    "looking",
    "done_seen",
  ]);
  expect(steps.at(-1)).toMatchObject({ state: "seen" });
  expect(r).toMatchObject({
    changed: { options: ["paid"], state: "answered" },
    doneSeen: {
      paid: { currency: "THB", value: 4500 },
      state: "seen",
    },
  });
  expect((await eventsOf(from))[0]?.data).toMatchObject({
    answer: { options: ["paid"] },
    doneSeen: { eventId: "payments:p1", state: "seen" },
    slip: `payment-slip:${id}`,
  });
  // Its slip opens by that ref: none here, the Photos source being off.
  expect(
    await openById(`payment-slip:${id}`, undefined, undefined, () =>
      Promise.resolve("")
    )
  ).toEqual({ slips: [], why: "the Photos source is off" });
});

test("a slip opens only for a paid payment card", async () => {
  const openSlip = (card: string) =>
    openById(`payment-slip:${card}`, undefined, undefined, () =>
      Promise.resolve("")
    );
  const { id } = await transfer();
  expect(await openSlip(id)).toContain(`${id} is not a paid payment card`);
  const plain = await transfer({
    doneSeenBy: undefined,
    needs: undefined,
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
  });
  expect(await openSlip(plain.id)).toContain("is not a paid payment card");
  expect(await openSlip("dec_000000000000")).toContain(
    "dec_000000000000 is not a paid payment card"
  );
  expect(await openSlip("dec_x")).toContain("is not a slip ref");
});

test("not found: the card is open again saying so; the watcher's look later sees it, and the card ends with no answer of his", async () => {
  const from = new Date(Date.now() - 1000);
  const { id } = await transfer();
  const { r } = await answer(id, ["paid"]);
  expectWire("answer_request_for_owner_not_found", r, true);
  expect(r).toMatchObject({
    asker: { told: "not_told" },
    changed: { state: "open" },
    doneSeen: { line: "Not in your accounts yet", state: "not_found" },
  });
  expect(await eventsOf(from)).toEqual([]);
  // The statement comes in: the watcher's look, at most every 5 minutes, one read for every open card.
  booked = [payment()];
  await lookForPaymentsDone(Date.now());
  await lookForPaymentsDone(Date.now() + 1000);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("seen");
  const [told] = await eventsOf(from);
  expect(told?.eventId).toBe(`${id}.answered`);
  expect(told?.data).not.toHaveProperty("answer");
  expect(told?.data).toMatchObject({
    doneSeen: { eventId: "payments:p1", state: "seen" },
  });
});

test("a payment of its amount to a name Life can't read is put to him once; his I've paid on it is his yes", async () => {
  const from = new Date(Date.now() - 1000);
  const { id } = await transfer();
  const open = () => agentQuestionsNow().find((d) => d.id === id);
  booked = [
    payment({ id: "nameless", merchant: "Result of Funds Transfer (Success)" }),
  ];
  // Two looks, each past the last one's 5 minutes.
  await lookForPaymentsDone(Date.now() + 6 * 60_000);
  await lookForPaymentsDone(Date.now() + 12 * 60_000);
  expect(open()?.state).toBe("open");
  expect(open()?.doneSeen).toMatchObject({
    eventId: "payments:nameless",
    payee: "Result of Funds Transfer (Success)",
    state: "maybe",
  });
  // Put to him once, not on every look.
  expect(
    (await Bun.file(OWNER_REQUESTS).text()).match(/"state":"maybe"/g)
  ).toHaveLength(1);
  expect(await eventsOf(from)).toEqual([]);
  const { r } = await answer(id, ["paid"]);
  expect(r).toMatchObject({ doneSeen: { state: "seen" } });
  expect(open()?.doneSeen).toMatchObject({
    eventId: "payments:nameless",
    state: "seen",
  });
});

test("his I've paid never settles a payment he wasn't shown: it is put to him first", async () => {
  booked = [payment({ id: "coffee", merchant: "CORNER COFFEE" })];
  const { id } = await transfer();
  const { r } = await answer(id, ["paid"]);
  expect(r).toMatchObject({ changed: { state: "open" } });
  const card = agentQuestionsNow().find((d) => d.id === id);
  expect(card?.doneSeen).toMatchObject({
    eventId: "payments:coffee",
    state: "maybe",
  });
  expect(JSON.stringify(r)).toContain(
    '"line":"Is it your transfer to CORNER COFFEE on '
  );
});

test("a payment another card sees by its payee is never put to this one; two of its amount, none is", async () => {
  const first = await transfer();
  const second = await transfer({
    needs: [{ ...NEEDS[0], holder: "Corner Coffee" }, NEEDS[1]],
  });
  const cards = agentQuestionsNow().filter((d) =>
    [first.id, second.id].includes(d.id)
  );
  booked = [payment({ id: "coffee", merchant: "CORNER COFFEE" })];
  expect(await readSeenDone(cards)).toEqual(
    new Map([[second.id, { eventId: "payments:coffee", state: "seen" }]])
  );
  const card = cards.find((d) => d.id === first.id);
  booked = [
    payment({ id: "a", merchant: "SOMEONE" }),
    payment({ id: "b", merchant: "SOMEONE ELSE" }),
  ];
  expect(card && (await readSeenDone([card]))).toEqual(new Map());
});

test("a watcher's maybe landing after his Drop leaves his answer; his tap never takes another card's payment", async () => {
  const dropped = await transfer();
  await answer(dropped.id, ["drop"]);
  // The watcher's read began before his Drop and writes after it.
  recordDoneSeen(dropped.id, { eventId: "payments:x", state: "maybe" });
  expect(agentQuestionsNow().find((d) => d.id === dropped.id)).toMatchObject({
    answer: { options: ["drop"] },
    state: "answered",
  });
  const mine = await transfer();
  await transfer({
    needs: [{ ...NEEDS[0], holder: "Corner Coffee" }, NEEDS[1]],
  });
  booked = [payment({ id: "coffee", merchant: "CORNER COFFEE" })];
  const { r } = await answer(mine.id, ["paid"]);
  expect(r).toMatchObject({ doneSeen: { state: "not_found" } });
});

test("only money out of exactly that amount in that currency, booked on or after the card's day, is its payment", async () => {
  const { id } = await transfer();
  const card = agentQuestionsNow().find((d) => d.id === id);
  if (!card) {
    throw new Error("no card");
  }
  const yesterday = iso(Date.now() - DAY);
  booked = [
    payment({ currency: "EUR", eur: -4500, id: "euros" }),
    payment({ amount: 4500, eur: 118.4, id: "in" }),
    payment({ amount: -4500.5, id: "more" }),
    payment({ date: localDate(yesterday), id: "before", paidAt: yesterday }),
  ];
  expect(await readSeenDone([card])).toEqual(new Map());
  booked.push(payment({ amount: -4500.004, id: "exact" }));
  expect(await lookForDone(card)).toEqual({
    eventId: "payments:exact",
    state: "seen",
  });
});

test("only a payment to the card's payee is its payment: by the bank's merchant, whole words, in the card's currency", async () => {
  const { id } = await transfer({
    needs: [{ ...NEEDS[0], holder: "Ms. Ann Lee" }, NEEDS[1]],
  });
  const card = agentQuestionsNow().find((d) => d.id === id);
  if (!card) {
    throw new Error("no card");
  }
  booked = [
    payment({ id: "other", merchant: "MR. KIT SAMPLE" }),
    payment({ id: "generic", merchant: "Result of Funds Transfer (Success)" }),
    payment({ id: "longer", merchant: "Joanne Leeming" }),
    payment({ id: "initial", merchant: "B Lee" }),
    payment({ id: "note", merchant: "North Shop", note: "for Ann Lee" }),
    payment({ currency: "EUR", eur: -4500, id: "euros", merchant: "ANN LEE" }),
  ];
  expect(await readSeenDone([card])).toEqual(new Map());
  booked.push(payment({ id: "bank", merchant: "MS. LEE, ANN" }));
  expect(await lookForDone(card)).toEqual({
    eventId: "payments:bank",
    state: "seen",
  });
  // The bank's whole line is read, past what a reader is shown (80 characters).
  booked = [
    payment({
      id: "long",
      merchant: `${"NORTHERN DISTRICT FRESH MARKET STALL ".repeat(3)}(A/C Name: MS. ANN LEE)`,
    }),
  ];
  expect(await lookForDone(card)).toEqual({
    eventId: "payments:long",
    state: "seen",
  });
  // A EUR card is never seen by another currency's payment worth as much in EUR.
  const euro = await transfer({
    needs: [NEEDS[0], { currency: "EUR", kind: "amount", value: 118.4 }],
  });
  const euroCard = agentQuestionsNow().find((d) => d.id === euro.id);
  booked = [
    payment({
      id: "baht",
      merchant: "BLUE REEF TEST (A/C Name: BLUE REEF TEST CO.,LTD.)",
    }),
  ];
  expect(euroCard && (await readSeenDone([euroCard]))).toEqual(new Map());
  // The bank's "A/C" lends no initial: its account name alone is compared.
  const initial = await transfer({
    needs: [{ ...NEEDS[0], holder: "A. Lee" }, NEEDS[1]],
  });
  const initialCard = agentQuestionsNow().find((d) => d.id === initial.id);
  booked = [
    payment({ id: "label", merchant: "B LEE (A/C Name: B LEE)" }),
    payment({ id: "blank", merchant: "B LEE (A/C Name: )" }),
    payment({ id: "branch", merchant: "SHOP (A/C Name: B Lee) (Branch A)" }),
    payment({ id: "broken", merchant: "SHOP (A/C Name:\nB Lee)" }),
    payment({ id: "unclosed", merchant: "SHOP (A/C Name: B Lee (Branch A)" }),
    payment({
      id: "nested",
      merchant: "SHOP (Transfer (Local) A/C Name: A Lee",
    }),
  ];
  expect(initialCard && (await readSeenDone([initialCard]))).toEqual(new Map());
  booked = [payment({ id: "theirs", merchant: "LEE SHOP (A/C Name: A LEE)" })];
  expect(initialCard && (await lookForDone(initialCard))).toEqual({
    eventId: "payments:theirs",
    state: "seen",
  });
  // An account name holding brackets is read whole.
  const bracketed = await transfer({
    needs: [{ ...NEEDS[0], holder: "North (UK) Services Ltd" }, NEEDS[1]],
  });
  const bracketedCard = agentQuestionsNow().find((d) => d.id === bracketed.id);
  booked = [
    payment({
      id: "uk",
      merchant: "NORTH (A/C Name: North (UK) Services Ltd)",
    }),
  ];
  expect(bracketedCard && (await lookForDone(bracketedCard))).toEqual({
    eventId: "payments:uk",
    state: "seen",
  });
  booked = [
    payment({ id: "bare", merchant: "A/C Name: North (UK) Services Limited" }),
  ];
  expect(bracketedCard && (await lookForDone(bracketedCard))).toEqual({
    eventId: "payments:bare",
    state: "seen",
  });
  // A word asked twice is there twice; a surname that reads like a company's form is still a name.
  const twice = await transfer({
    needs: [{ ...NEEDS[0], holder: "Li Li" }, NEEDS[1]],
  });
  const twiceCard = agentQuestionsNow().find((d) => d.id === twice.id);
  booked = [payment({ id: "once", merchant: "MR. BO LI" })];
  // Not its payee: the one payment of its amount is only put to him.
  expect(
    twiceCard && (await readSeenDone([twiceCard])).get(twiceCard.id)?.state
  ).toBe("maybe");
  const co = await transfer({
    needs: [{ ...NEEDS[0], holder: "Ann Co" }, NEEDS[1]],
  });
  const coCard = agentQuestionsNow().find((d) => d.id === co.id);
  booked = [
    payment({ id: "ann", merchant: "ANN LEE" }),
    payment({ id: "suffix", merchant: "ANN LEE CO., LTD." }),
    payment({ id: "wrapped", merchant: "ANN LEE (CO., LTD.)" }),
  ];
  expect(coCard && (await readSeenDone([coCard]))).toEqual(new Map());
  booked = [payment({ id: "lili", merchant: "MS. LI LI" })];
  expect(twiceCard && (await lookForDone(twiceCard))).toEqual({
    eventId: "payments:lili",
    state: "seen",
  });
  // A card with no payee's name is refused when asked.
  for (const holder of ["Mr.", "Co., Ltd."]) {
    await expect(
      transfer({ needs: [{ ...NEEDS[0], holder }, NEEDS[1]] })
    ).rejects.toThrow("needs the payee's name");
  }
});

test("a payee the bank writes in Thai, or cuts short, is still the card's payee", async () => {
  const { id } = await transfer({
    needs: [
      {
        ...NEEDS[0],
        holder: "Mr. Somchai Rakdee",
        holderLocalScript: "นาย สมชาย รักดี",
      },
      NEEDS[1],
    ],
  });
  const card = agentQuestionsNow().find((d) => d.id === id);
  if (!card) {
    throw new Error("no card");
  }
  booked = [
    payment({ id: "other-thai", merchant: "นาย สมศักดิ์ รักดี" }),
    payment({ id: "too-short", merchant: "SOMCHAI RA" }),
    payment({ id: "cut-inside", merchant: "SOM RAKDEE" }),
  ];
  // A one-word payee is never seen by a cut.
  const apple = await transfer({
    needs: [
      { kind: "link", url: "https://example.com/pay", vendor: "Apple" },
      NEEDS[1],
    ],
  });
  const appleCard = agentQuestionsNow().find((d) => d.id === apple.id);
  const cut = [payment({ id: "app", merchant: "GRAB APP" })];
  const before = booked;
  booked = cut;
  expect(
    appleCard && (await readSeenDone([appleCard])).get(appleCard.id)?.state
  ).toBe("maybe");
  booked = before;
  expect(await readSeenDone([card])).toEqual(new Map());
  for (const merchant of [
    "นายสมชาย รักดี",
    "น.ส. สมชาย รักดี",
    "MR. SOMCHAI RAK",
  ]) {
    booked = [payment({ id: "his", merchant })];
    expect(await readSeenDone([card])).toEqual(
      new Map([[id, { eventId: "payments:his", state: "seen" }]])
    );
  }
});

test("payments off: a tap card, its looks option a plain answer; his words added look for nothing; a session never looks", async () => {
  const off = await transfer();
  const on = await transfer();
  // His words with it: Tell the agent…, nothing looked for.
  await answer(on.id, ["paid"], "paid from the other account");
  expect(reads).not.toHaveBeenCalled();
  expect(agentQuestionsNow().find((d) => d.id === on.id)?.state).toBe(
    "answered"
  );
  await expect(answerSubmittedRequest(off.id, ["paid"])).rejects.toThrow(
    "Life looks for a step done only on his own answer"
  );
  unregisterPaymentsBackend("demo-bank");
  const card = agentQuestionsNow().find((d) => d.id === off.id);
  expect(card && doneSeenByOf(card)).toBe("tap");
  await answerSubmittedRequest(off.id, ["paid"]);
  expect(agentQuestionsNow().find((d) => d.id === off.id)).toMatchObject({
    doneSeen: undefined,
    state: "answered",
  });
  expect(reads).not.toHaveBeenCalled();
});

test("a failed read is not found with its error; a look that never finished (a crash) reads as not found, the card open again", async () => {
  reads.mockImplementation(() => Promise.reject(new Error("money: timed out")));
  const failed = await transfer();
  const { r } = await answer(failed.id, ["paid"]);
  expect(r).toMatchObject({
    doneSeen: {
      line: "Life could not look in your accounts: money: timed out",
      state: "not_found",
    },
  });
  const crashed = await transfer();
  const at = new Date();
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({ at: at.toISOString(), id: crashed.id, kind: "answered", options: ["paid"], schemaVersion: 3, via: "connector" })}\n`
  );
  expect(agentQuestionsNow(at).find((d) => d.id === crashed.id)?.state).toBe(
    "answered"
  );
  const later = agentQuestionsNow(new Date(at.getTime() + 2 * 60_000)).find(
    (d) => d.id === crashed.id
  );
  expect(later).toMatchObject({
    doneSeen: { error: "the look never finished", state: "not_found" },
    state: "open",
  });
});

test("a card's parts are checked when asked, each refusal pointing at its page; a part not built is refused", async () => {
  // A plan is an optional body of any card (no plan card since 25 Nov 2026); `gathered` needs `plan`.
  await expect(
    transfer({ gathered: { text: "From the quote" } })
  ).rejects.toThrow("`gathered` goes with `plan`");
  await expect(
    transfer({ options: [{ ...OPTIONS[0], takes: "file" }, OPTIONS[1]] })
  ).rejects.toThrow("options[0].takes");
  await expect(transfer({ doneSeenBy: "visit" })).rejects.toThrow(
    "at doneSeenBy"
  );
  // Parked parts of the asks contract (a batch's `drafts`, an option's `cost`) are refused like any unknown key.
  await expect(
    transfer({ drafts: [{ text: "Paid", to: "Kit" }] })
  ).rejects.toThrow('Unrecognized key: "drafts"');
  await expect(
    transfer({ options: [{ ...OPTIONS[0], cost: 1 }, OPTIONS[1]] })
  ).rejects.toThrow('Unrecognized key: "cost"');
  await expect(
    transfer({ needs: [{ currency: "baht", kind: "amount", value: 4500 }] })
  ).rejects.toThrow('Read fetch("ask/amount")');
  await expect(transfer({ needs: [{ kind: "iban" }] })).rejects.toThrow(
    "Expected 'access' | 'account' | 'admin' | 'purchase' | 'amount' | 'app' | 'browser' | 'call' | 'event' | 'link' | 'place' | 'signin' | 'text' | 'qr'"
  );
  await expect(
    transfer({ needs: [{ kind: "link", url: "shopapp://pay/1" }] })
  ).rejects.toThrow('Read fetch("ask/link")');
  await expect(transfer({ needs: [NEEDS[0]] })).rejects.toThrow(
    "needs one `amount` need"
  );
  const [firstNeed] = NEEDS;
  if (!firstNeed || !("holder" in firstNeed)) {
    throw new Error("missing account need");
  }
  const { holder: _, ...noHolder } = firstNeed;
  await expect(
    transfer({
      needs: [{ ...noHolder, holderLocalScript: "นาย ทดสอบ" }, NEEDS[1]],
    })
  ).rejects.toThrow("`holderLocalScript` goes with its `holder`");
  await expect(transfer({ doneSeenBy: "tap" })).rejects.toThrow(
    'a `looks` option needs `doneSeenBy: "payment"`'
  );
  await expect(transfer({ onSilence: "paid" })).rejects.toThrow(
    "`onSilence` never takes a `looks` or `takes` option"
  );
  await expect(
    transfer({ options: [{ ...OPTIONS[0], outgoing: true }, OPTIONS[1]] })
  ).rejects.toThrow("has no other mark");
  // An option that takes his words takes them.
  const { id } = await transfer({
    options: [
      OPTIONS[0],
      { id: "other", label: "Paid otherwise", takes: "note" },
    ],
  });
  await expect(answerSubmittedRequest(id, ["other"])).rejects.toThrow(
    "other takes his words"
  );
});

test("the card's rules are short and each part's are a fetch away", async () => {
  const selfCheck = OWNER_REQUEST_SELF_CHECK.replaceAll("{{owner}}", "Test");
  expect(readRequestRules().length - selfCheck.length).toBeLessThan(1650);
  expect(selfCheck.length).toBeLessThan(1000);
  const page = await openById("ask/payment", undefined, undefined, () =>
    Promise.resolve("")
  );
  expect(page).toContain("`looks: true`");
  expect(
    await openById("ask/amount", undefined, undefined, () =>
      Promise.resolve("")
    )
  ).toContain('"currency":"THB"');
  expect(
    await openById("ask/plan", undefined, undefined, () => Promise.resolve(""))
  ).toContain("A plan never asks leave to read, research or draft");
  expect(
    await openById("ask/visit", undefined, undefined, () => Promise.resolve(""))
  ).toContain(
    "no page ask/visit: ask/owner_request, ask/draft, ask/options, ask/payment, ask/plan"
  );
});

test("Life's line of each need, in the agent's order: what a phone that doesn't know the kind draws", async () => {
  const { id } = await transfer();
  const card = agentQuestionsNow().find((d) => d.id === id);
  expect(needsShownOf(card?.needs).map((n) => n.line)).toEqual([
    "Test Bank 012-3-45678-9, Blue Reef Test Co.",
    "4,500 THB",
    "Reference: DEP-12",
  ]);
});

test("one payment settles one card: two open cards of the same amount, one payment, only one is seen", async () => {
  const a = await transfer();
  const b = await transfer();
  const cards = agentQuestionsNow().filter((d) => [a.id, b.id].includes(d.id));
  booked = [payment()];
  expect([...(await readSeenDone(cards)).keys()]).toEqual([a.id]);
  await lookForPaymentsDone(Date.now() + 20 * 60_000);
  expect(agentQuestionsNow().map((d) => d.state)).toEqual(["seen", "open"]);
  // The seen card's event is claimed: a later read gives it to no other card.
  const secondCard = cards[1];
  if (!secondCard) {
    throw new Error("missing second card");
  }
  expect(await readSeenDone([secondCard])).toEqual(new Map());
});

test("a maybe two cards showed for one payment is taken back from the other once one card settles it", async () => {
  const a = await transfer();
  const b = await transfer();
  const doneSeenOf = (id: string) =>
    agentQuestionsNow().find((d) => d.id === id)?.doneSeen;
  booked = [payment({ id: "nameless", merchant: "Result of Funds Transfer" })];
  await lookForPaymentsDone(Date.now() + 30 * 60_000);
  expect(doneSeenOf(a.id)?.state).toBe("maybe");
  expect(doneSeenOf(b.id)?.state).toBe("maybe");
  await answer(a.id, ["paid"]);
  expect(doneSeenOf(a.id)?.state).toBe("seen");
  await lookForPaymentsDone(Date.now() + 36 * 60_000);
  expect(doneSeenOf(b.id)).toMatchObject({ state: "not_found" });
});

test("his second answer after a look that never finished is the one kept, its result carries the answer", async () => {
  const { id } = await transfer();
  const at = new Date(Date.now() - 5 * 60_000);
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({ at: at.toISOString(), id, kind: "answered", options: ["paid"], schemaVersion: 3, via: "connector" })}\n`
  );
  const { r } = await answer(id, ["paid"]);
  // Nothing booked: the new look finds nothing, but his second answer is the one the look belongs to.
  expect(r).toMatchObject({
    done: [{ kind: "answered" }, { kind: "done-seen", state: "not_found" }],
    doneSeen: { state: "not_found" },
  });
  expect(
    agentQuestionsNow()
      .find((d) => d.id === id)
      ?.voided?.map((v) => v.answer.at)
  ).toEqual([at.toISOString(), expect.any(String)]);
});

test("a payment's text for waits is its merchant, category and note, the empty ones left out: an anchored pattern still holds", async () => {
  booked = [payment({ category: "transfer", id: "bare", merchant: "" })];
  const paymentsChannel = EVENT_CHANNELS.find((c) => c.name === "payments");
  if (!paymentsChannel) {
    throw new Error("missing payments channel");
  }
  const [event] = await paymentsChannel.read(Date.now());
  const isMatch = matcherOf({
    channels: ["payments"],
    from_me: false,
    text_matches: "^transfer$",
  });
  expect(event && isMatch?.(event.matchable)).toBe(true);
});

test("qr-other-amount-not-watched: a PromptPay code asking another amount than the card's is shown so and never watched", async () => {
  const code = (payload: string, msgId: string) => ({
    kind: "qr",
    payload,
    ref: `msg:whatsapp|whatsapp:${WA_CHAT}/${msgId}`,
    source: "their WhatsApp of Tue",
  });
  const same = await transfer({ needs: [...NEEDS, code(QR_SAME, "M1")] });
  const other = await transfer({ needs: [...NEEDS, code(QR_OTHER, "M2")] });
  const cardOf = (id: string) => {
    const found = agentQuestionsNow().find((d) => d.id === id);
    if (!found) {
      throw new Error(`missing card ${id}`);
    }
    return found;
  };
  expect(doneSeenByOf(cardOf(same.id))).toBe("payment");
  expect(doneSeenByOf(cardOf(other.id))).toBe("tap");
  expect(needsShownOf(cardOf(same.id).needs).at(-1)).toMatchObject({
    asks: "4,500 THB",
  });
  expect(needsShownOf(cardOf(same.id).needs).at(-1)).not.toHaveProperty(
    "asksOther"
  );
  expect(needsShownOf(cardOf(other.id).needs).at(-1)).toMatchObject({
    asks: "4,800.50 THB",
    asksOther: true,
  });
  // A `maybe` it held from before is no longer put to him, and the watcher never looks for it.
  recordDoneSeen(other.id, {
    eventId: "payments:nameless",
    payee: "Result of Funds Transfer",
    state: "maybe",
  });
  expect(submittedRequestOf(cardOf(other.id)).doneSeen).toBeNull();
  booked = [payment({ amount: -4800.5 })];
  await lookForPaymentsDone(clock().getTime() + 40 * 60_000);
  expect(cardOf(other.id).state).toBe("open");
});
