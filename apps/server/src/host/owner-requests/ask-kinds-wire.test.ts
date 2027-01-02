import {
  afterEach,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { setSettings } from "../../core/settings";
import * as adminCommand from "../../memory/asks/admin-command";
import type { MessageDraft, StoredDraft } from "../../memory/asks/draft";
import type { RequestNeed } from "../../memory/asks/needs";
import { NEED_KINDS, needsShownOf } from "../../memory/asks/needs";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  agentQuestionCheckOf,
  submittedRequestOf,
} from "../../memory/needs-owner/submitted-request-summary";
import { recordHandOver } from "../../memory/owner-requests/purchase-attempts";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { BLOCKS, parseBlock } from "../../wire/answer-blocks";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
} from "../../wire/main-session-wire";

// One made-up occurrence of each kind the phone is sent, for the phone's coverage test (`scripts/gates/ask-coverage.test.ts`):
// the needs a card holds, Life's answer blocks, and the card parts beyond its question. Written by the server's own code.

// Life can sign in on this Mac (Chrome is there), so a sign-in card is asked.
// The card's program is macOS's own: what the other hosts that run this test don't have.
void mock.module("../../memory/asks/admin-command", () => ({
  ...adminCommand,
  adminCommandProblemOf: () => false,
}));
void mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: () => true,
}));

beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({
    appointmentsCalendar: { account: "me@example.com", calendar: "Life" },
    host: { screenOnPhone: true },
  });
});
afterEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({ appointmentsCalendar: null, host: null });
});

const NEEDS: Record<(typeof NEED_KINDS)[number], RequestNeed> = {
  access: {
    kind: "access",
    steps: [
      { check: "photos", text: "Allow Life to see your photos" },
      { check: "disk_free", freeGb: 20, text: "Free 20 GB" },
    ],
  },
  account: {
    bank: "Kasikornbank",
    holder: "Blue Reef Diving Co., Ltd.",
    kind: "account",
    number: "012-3-45678-9",
    scheme: "th_account",
  },
  admin: {
    affects: "Installs one system update",
    command: ["/usr/sbin/softwareupdate", "--install", "--all"],
    kind: "admin",
  },
  purchase: {
    kind: "purchase",
    amount: 1230,
    currency: "EUR",
    browser: "web_1111111111111111",
    button: "0-1",
    item: "Pencil",
    quantity: "Qty 1",
    row: "0-2",
    total: "EUR 12.30",
    checkout: {
      seller: "shop.example",
      address: "https://shop.example/cart",
      amounts: ["EUR 12.30"],
      button: "Pay",
      path: "//button",
      rowPath: "//li",
      earlierTotal: "EUR 11.00",
      orderLine: "Pencil Qty 1",
      document: 1798753581739.723,
      picture: "YWJj",
    },
  },
  amount: { currency: "THB", kind: "amount", value: 4500 },
  app: { kind: "app", name: "Grab", url: "https://grab.example.com/open" },
  browser: {
    browser: "web_0123456789abcdef",
    kind: "browser",
    mode: "captcha",
    site: "example.com",
  },
  call: {
    kind: "call",
    name: "Kit Rowan",
    number: "+33199001234",
    role: "Notary",
    source: "Kit's mail of 20 Nov",
  },
  event: {
    end: "2036-12-01T12:00:00+07:00",
    kind: "event",
    reminders: [60],
    start: "2036-12-01T08:00:00+07:00",
    title: "Dive course",
  },
  link: {
    kind: "link",
    url: "https://pay.example.com/i/123",
    vendor: "Fibrenet",
  },
  place: { kind: "place", name: "Chatuchak vehicle office" },
  // A PromptPay code asking another amount than the card's: Life sends what it asks (`asks`, `asksOther`).
  qr: {
    kind: "qr",
    payload:
      "00020101021229370016A00000067701011101130066812345678530376454074800.505802TH",
    source: "Kit's WhatsApp of 20 Nov",
  },
  signin: {
    account: "work",
    kind: "signin",
    url: "https://accounts.example.com/login",
  },
  text: { copy: true, kind: "text", label: "Reference", text: "INV-2041" },
};

test("every kind of need, as a card shows it", () => {
  expect(Object.keys(NEEDS).toSorted()).toEqual(NEED_KINDS.toSorted());
  const needs = NEED_KINDS.map((k) => NEEDS[k]);
  expectWire(
    "ask_needs",
    needsShownOf(needs, undefined, undefined, "Office Mac", null)
  );
});

test("every kind of answer block, its catalog example as the server checks it", () => {
  const checked = Object.fromEntries(
    Object.entries(BLOCKS).map(([kind, { example }]) => {
      const block = parseBlock({ json: JSON.stringify(example), kind });
      expect("error" in block).toBe(false);
      return [kind, block];
    })
  );
  expectWire("ask_blocks", checked);
});

const OPTION = { id: "do", label: "Do it" };
const draft = {
  channel: "whatsapp",
  styleDigest: "none",
  text: "Can you come Friday?",
  to: "Kit",
};
const toStoredDraft = (
  asked: MessageDraft,
  chat: string,
  to: string
): StoredDraft => {
  const { files: _files, ...rest } = asked;
  return { ...rest, chat, to };
};
const read = (asked: MessageDraft): Promise<StoredDraft> =>
  Promise.resolve(toStoredDraft(asked, "155@s.whatsapp.net", "Kit Moreau"));
// The wire fixtures' event is on a fixed day (shared with the phone's tests): the clock stays before it, so the card's
// deadline, two days on, never passes the event's start.
beforeEach(() => setSystemTime(new Date("2026-11-20T00:00:00Z")));
afterEach(() => setSystemTime());

const ask = (title: string, more: object, chat = read) =>
  submitOwnerRequest(
    "planner",
    {
      ask: "Pick one",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      question: "Do it?",
      recommended: "do",
      title,
      ...more,
    },
    undefined,
    chat
  );

test("the card parts beyond its question: quick edits, what changed, and each option's flag", async () => {
  using paymentEvidence = spyOn(
    await import("../../memory/lookups/payment-evidence"),
    "readPaymentEvidenceProblem"
  ).mockReturnValue(undefined);
  const ids = [
    await ask("Edit by tap", {
      changed: ["edit:tap"],
      draft,
      edits: ["More concise", "Warmer"],
      options: [
        { ...OPTION, outgoing: true },
        { id: "no", label: "No" },
      ],
    }),
    await ask("Edit by words", {
      changed: ["edit:words", "message"],
      draft,
      edits: ["Warmer"],
      options: [
        { ...OPTION, outgoing: true },
        { id: "no", label: "No" },
      ],
    }),
    await ask("I've paid", {
      doneSeenBy: "payment",
      needs: [NEEDS.account, NEEDS.amount],
      options: [
        { ...OPTION, looks: true },
        { id: "no", label: "No" },
      ],
    }),
    await ask("Dive", {
      needs: [NEEDS.event],
      options: [
        { ...OPTION, adds: true },
        { id: "no", label: "No" },
      ],
    }),
    // A sign-in card: its form signs in; its task here an assignment's own (a sign-in card is a worker's, on its own assignment).
    await submitOwnerRequest(
      "planner",
      {
        ask: "Sign in for the invoice",
        context: "A made-up reason to ask.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        needs: [NEEDS.signin],
        onSilence: null,
        options: [
          { id: "sign-in", label: "Sign in", signsIn: true },
          { id: "no", label: "No" },
        ],
        question: "Sign in to get the invoice?",
        recommended: "sign-in",
        title: "Sign in",
      },
      undefined,
      read,
      { assignment: "asg_wire" }
    ),
    // An admin command card: his phone approves it (`POST /admin/run`), as a worker's on its own assignment.
    await submitOwnerRequest(
      "planner",
      {
        ask: "Restart printing",
        context: "A made-up reason to ask.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        needs: [NEEDS.admin],
        onSilence: null,
        options: [
          { id: "run-once", label: "Run once", runsAdmin: true },
          { id: "no", label: "No" },
        ],
        question: "Restart printing?",
        recommended: "run-once",
        title: "Restart printing",
      },
      undefined,
      read,
      { assignment: "asg_wire" }
    ),
  ];
  // His hand edit: his text on the same card (`edit:hand`), in its place.
  const handled = (
    await ask(
      "Edit by hand",
      {
        draft: { ...draft, to: "Ana" },
        options: [
          { ...OPTION, outgoing: true },
          { id: "no", label: "No" },
        ],
      },
      (asked: MessageDraft) =>
        Promise.resolve(toStoredDraft(asked, "156@s.whatsapp.net", "Ana Lopez"))
    )
  ).id;
  await editDraftByHand(handled, {
    bubbles: [{ i: 0, text: "Can you come Saturday?" }],
  });
  // His "Change something…": one card being redone, and one its revision took the place of.
  const toChat = (chat: string) => (asked: MessageDraft) =>
    Promise.resolve(toStoredDraft(asked, chat, "Kit Moreau"));
  const draftCard = {
    draft,
    options: [
      { ...OPTION, outgoing: true },
      { id: "no", label: "No" },
    ],
  };
  const redoing = (
    await ask("Being redone", draftCard, toChat("157@s.whatsapp.net"))
  ).id;
  await askRevision(redoing, "Shorter, please");
  const changed = (
    await ask("Changed", draftCard, toChat("158@s.whatsapp.net"))
  ).id;
  await askRevision(changed, "In Thai, please");
  const revised = (
    await ask(
      "Changed",
      { ...draftCard, changed: ["edit:words"], revises: changed },
      toChat("158@s.whatsapp.net")
    )
  ).id;
  // A Face ID check card: internal `verifiesOwner` mark, answered only from his paired phone after it checked him.
  const faceId = (
    await submitOwnerRequest(
      "owner",
      {
        ask: "Confirm in Life",
        context: "Share your passport number\n\nAsked from Ask Life.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        onSilence: null,
        options: [
          { id: "confirm", label: "It's me", verifiesOwner: true },
          { icon: "no", id: "decline", label: "Not me" },
        ],
        push: "now",
        question: "Confirm it's you?",
        recommended: "confirm",
        title: "Confirm it's you",
      },
      undefined,
      read,
      { verifiesOwner: true }
    )
  ).id;
  // An unlock ask (`ask_owner_to_unlock_host`): its Unlock option also `unlocksHost`, answered after his phone unlocked.
  const unlock = (
    await submitOwnerRequest(
      "owner",
      {
        ask: "Unlock your computer",
        context: "Finish the build\n\nAsked by your agent.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        onSilence: null,
        options: [
          {
            id: "unlock",
            label: "Unlock",
            unlocksHost: true,
            verifiesOwner: true,
          },
          { icon: "no", id: "decline", label: "Not now" },
        ],
        push: "now",
        question: "Unlock your computer?",
        recommended: "unlock",
        title: "Unlock your computer",
      },
      undefined,
      read,
      { verifiesOwner: true }
    )
  ).id;
  // An agent's card only his hands can go on with: "See my computer" opens its screen on his phone and answers nothing.
  const seen = (
    await submitOwnerRequest(
      "planner",
      {
        ask: "Solve the check on your computer",
        context: "The booking page asks if you are human.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        onSilence: null,
        options: [
          { id: "see", label: "See my computer", showsComputer: true },
          { id: "done", label: "Done" },
        ],
        question: "Solve the check so the booking can go on?",
        title: "Your computer needs you",
      },
      undefined,
      read
    )
  ).id;
  const assignment = "asg_111111111111";
  const shopping = (question: string, more: object) =>
    submitOwnerRequest(
      "planner",
      {
        ask: question,
        context: "One pencil, delivery included.",
        deadline: new Date(Date.now() + 300000).toISOString(),
        onSilence: null,
        question,
        title: question,
        ...more,
      },
      undefined,
      read,
      {
        assignment,
        purchaseWorker: true,
        claim: (_s, _m, _r, _merge, write) => write({ assignment }),
      }
    );
  const purchase = await shopping("Buy the pencil?", {
    needs: [NEEDS.purchase],
    options: [
      { id: "pay", label: "Pay", pays: true },
      { id: "no", label: "No" },
    ],
  });
  const attempt = "web_2222222222222222";
  await recordHandOver(
    {
      kind: "hand",
      assignment,
      browser: attempt,
      seller: "stationery.example",
    },
    () => true
  );
  const report = await shopping("Did you pay for the pencil?", {
    options: [
      { id: "see", label: "See my computer", showsComputer: true },
      {
        id: "yes",
        label: "I paid",
        purchaseReport: { attempt, outcome: "paid" },
      },
      {
        id: "no",
        label: "Didn't pay",
        icon: "no",
        purchaseReport: { attempt, outcome: "notPaid" },
      },
    ],
  });
  // Every card but the one his change replaced.
  const open = agentQuestionsNow().filter((d) => d.id !== changed);
  expect(open.map((d) => d.id)).toEqual([
    ...ids.map((a) => a.id),
    handled,
    redoing,
    revised,
    faceId,
    unlock,
    seen,
    purchase.id,
    report.id,
  ]);
  // Each as the open requests hold it (the shape `read_life_conversation` gives an open ask's `card`).
  expectWire(
    "ask_request_parts",
    open.map((d) => ({
      about: [],
      agent: null,
      asker: d.asker,
      at: d.at,
      cardVersion: agentQuestionCheckOf(d, { statuses: {} }).cardVersion,
      clips: [],
      context: d.context || null,
      deadline: d.deadline,
      draft: d.draft ?? null,
      group: "agent question",
      isPlan: false,
      kind: "agent question",
      likelyPeople: [],
      links: [],
      onMatters: [],
      onSilence: d.onSilence,
      ...submittedRequestOf(d),
      // This computer's own name never enters a fixture.
      needs: submittedRequestOf(d).needs.map((n) =>
        "computer" in n ? { ...n, computer: "Office Mac" } : n
      ),
      isWaitingOnOwner: true,
      pushId: `push-${d.id}`,
      question: d.question,
      ref: d.id,
      title: d.title,
    })),
    true
  );
  paymentEvidence.mockRestore();
});

test("every kind of line the main session streams, and the acts its answer reports", () => {
  const lines = [
    { kind: "status", state: "queued" },
    { kind: "thinking" },
    { kind: "step", verb: "Opening", what: "the matter" },
    { kind: "words", text: "Done. " },
    { kind: "block_loading", type: "visual" },
    { html: "<p>hi</p>", kind: "block_delta", type: "visual" },
    { block: BLOCKS.question.example, kind: "block", type: "question" },
    { kind: "reaction", with: "👀" },
    {
      active: true,
      kind: "compacting",
    },
    {
      cardVersion: "0000000000000001",
      kind: "face_id",
      ref: "dec_000000000001",
    },
    {
      answer: {
        acts: [
          { kind: "done", matter: "mat_000000000001" },
          { agent: "Planner", kind: "agent", told: "Ask Kit about Friday" },
          { kind: "requestForOwner", requestForOwner: "dec_000000000001" },
          { kind: "fix" },
          { kind: "liveVoice" },
          { kind: "setting" },
        ],
        entry: 1,
        kind: "reply",
        reaction: "👍",
        refs: ["life:dec_000000000001"],
        text: "Done.",
      },
      kind: "answer",
    },
  ] satisfies MainSessionLine[];
  expect(lines.map((l) => l.kind).toSorted()).toEqual([
    ...MAIN_SESSION_LINE_KINDS,
  ]);
  const answer = lines.find((l) => l.kind === "answer");
  expect(
    (answer?.answer.kind === "reply" ? answer.answer.acts : [])
      .map((a) => a.kind)
      .toSorted()
  ).toEqual([...MAIN_SESSION_ACT_KINDS]);
  expectWire("ask_life", lines);
});
