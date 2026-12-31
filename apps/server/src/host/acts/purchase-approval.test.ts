import { test, expect, spyOn, beforeEach, onTestFinished } from "bun:test";
import { readFileSync } from "node:fs";

import { Hono } from "hono";

import * as work from "../../agent-service-reads/assignment-power";
import { setSettings } from "../../core/settings";
import * as answers from "../../memory/needs-owner/answer-owner-request";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { withdrawAnswer } from "../../memory/owner-requests/owner-request-after-answer";
import * as attempts from "../../memory/owner-requests/purchase-attempts";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { expectWire } from "../../test-data/connector/wire-fixture";
import * as link from "../connector/mac-link";
import type { Admitted } from "../http/auth";
import { purchaseRoutes } from "../http/purchase-routes";
import { readLifeConversation } from "../life-thread/life-thread";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import * as browsers from "../platform/browser-sessions";
import * as cardFields from "../platform/card-field";
import * as checkout from "../platform/checkout";

const assignment = "asg_test";
const browser = "web_1111111111111111";
const seller = "shop.example";
const need = {
  kind: "purchase",
  amount: 1230,
  currency: "EUR",
  browser,
  button: "0-1",
  item: "Pencil",
  quantity: "Qty 1",
  row: "0-2",
  total: "EUR 12.30",
  checkout: {
    seller,
    address: "https://shop.example/cart",
    amounts: ["EUR 12.30"],
    button: "Pay",
    path: "//button",
    rowPath: "//li",
    orderLine: "Pencil Qty 1",
    document: 1798753581739.723,
    picture: "YWJj",
  },
};
const ask = {
  ask: "Buy one pencil",
  context: "Delivery included.",
  deadline: new Date(Date.now() + 300000).toISOString(),
  onSilence: null,
  question: "Buy one pencil?",
  title: "One pencil",
  needs: [need],
  options: [
    { id: "pay", label: "Pay", pays: true },
    { id: "no", label: "No" },
  ],
};
const submit = (data: object, worker = true, now?: Date) =>
  submitOwnerRequest(
    "planner",
    { ...data },
    now,
    undefined,
    worker
      ? {
          assignment,
          purchaseWorker: true,
          claim: (_s, _m, _r, _merge, write) => write({ assignment }),
        }
      : undefined
  );
const parts = [
  { part: "number", value: "4242424242424242" },
  { part: "code", value: "913" },
  { part: "holder", value: "Test Customer" },
  { part: "expiry", value: "09/39" },
];
beforeEach(() => {
  const printed: string[] = [];
  const keep = (...args: unknown[]) => {
    printed.push(args.map((a) => Bun.inspect(a)).join(" "));
    return true;
  };
  const spies = [
    ...(["debug", "error", "log", "warn", "info"] as const).map((name) =>
      spyOn(console, name).mockImplementation((...args: unknown[]) => {
        keep(...args);
      })
    ),
    spyOn(process.stdout, "write").mockImplementation(keep),
    spyOn(process.stderr, "write").mockImplementation(keep),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
    for (const { value } of parts)
      expect(printed.join("\n")).not.toContain(value);
  });
});
const openBrowser = (hand = () => Promise.resolve("")) =>
  spyOn(browsers, "withPaymentBrowser").mockImplementation(
    async (_id, _assignment, run) =>
      await run(
        {
          shopping: {
            frameId: "f",
            sessionId: "s",
            local: true,
            isBlocked: () => false,
            sessions: () => ["s"],
            afterClick: () => {},
            atBank: () => false,
            hand: () => {},
          },
          send: () => Promise.resolve({}),
        },
        hand,
        () => true
      )
  );
const reportFor = (attempt: string) => ({
  ...ask,
  needs: undefined,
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
const phone = { phone: true };
async function post(...args: Parameters<typeof postResponse>) {
  return (await postResponse(...args)).status;
}
async function postResponse(
  data: object,
  extra: Record<string, unknown> = phone,
  clientId = "app"
) {
  const app = new Hono<Admitted>()
    .use(async (c, next) => {
      c.set("auth", { clientId, extra, token: "fake", scopes: [] });
      return await next();
    })
    .route("/", purchaseRoutes());
  const response = await app.request("/purchase", {
    method: "POST",
    body: JSON.stringify(data),
  });
  const body = await response.text();
  for (const { value } of parts) expect(body).not.toContain(value);
  return { status: response.status, body };
}
test("a purchase requires its worker, current version, full power, phone, link and durable answer", async () => {
  using mac = spyOn(link, "isOverMacLink").mockReturnValue(false);
  await expect(submit(ask, false)).rejects.toThrow("worker");
  await expect(submit({ ...ask, onSilence: "pay" })).rejects.toThrow();
  await expect(submit({ ...ask, sendAt: ask.deadline })).rejects.toThrow(
    "sendAt"
  );
  const { id: ref } = await submit(ask);
  const card = await readOpenRequestForOwner(ref);
  const { cardVersion } = card;
  const body = { cardVersion, parts, ref };
  const pick = { cardVersion, options: ["pay"] };
  await expect(
    answerRequestForOwner(card, pick, "standing", { grant: "ins_test" })
  ).rejects.toThrow();
  for (const fromScheduled of ["fire", "send_at_once"] as const) {
    await expect(
      answerRequestForOwner(card, pick, "connector", { fromScheduled })
    ).rejects.toThrow();
  }
  for (const extra of [
    { agent: "worker" },
    {},
    { macApp: true },
    { agent: "main", phone: true },
    phone,
  ])
    expect(await post(body, extra)).toBe(403);
  mac.mockReturnValue(true);
  for (const extra of [
    { agent: "worker" },
    {},
    { macApp: true },
    { agent: "main", phone: true },
  ])
    expect(await post(body, extra)).toBe(403);
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion, options: ["pay"] },
      "connector",
      { isOwnerApp: true }
    )
  ).rejects.toThrow();
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion, options: [], note: "Pay" },
      "connector"
    )
  ).rejects.toThrow();
  expect(await post({ ...body, cardVersion: "1234567890123456" })).toBe(409);
  using power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
    matter: undefined,
    power: "reads",
  });
  expect(await post(body)).toBe(409);
  power.mockResolvedValue({ matter: undefined, power: "full" });
  let clicks = 0;
  let filled = 0;
  const opened = openBrowser();
  onTestFinished(() => {
    opened.mockRestore();
  });
  using check = spyOn(checkout, "checkCheckout").mockImplementation(
    (_b, _need, click) => {
      if (click === true) clicks++;
      return Promise.resolve();
    }
  );
  using fill = spyOn(cardFields, "typeCard").mockImplementation(
    async (_send, _parts, _alive, checkout) => {
      await checkout?.beforeValue();
      expect(readFileSync(OWNER_REQUESTS, "utf8")).toContain(
        '"lastFour":"4242"'
      );
      filled++;

      return ["number", "expiry", "code"];
    }
  );
  const receipt = spyOn(checkout, "readReceipt")
    .mockResolvedValueOnce({ outcome: "bankCheck" })
    .mockResolvedValueOnce({ outcome: "unknown" })
    .mockResolvedValue({
      outcome: "paid",
    });
  onTestFinished(() => {
    receipt.mockRestore();
  });
  expect(attempts.readPurchases().has(browser)).toBe(false);
  const results = await Promise.all([post(body), post(body, phone, "second")]);
  expect(results.sort()).toEqual([200, 409]);
  expect(await post(body)).toBe(409);
  for (
    let i = 0;
    i < 60 && attempts.readPurchases().get(browser)?.outcome !== "paid";
    i++
  )
    await Bun.sleep(50);
  expect(receipt).toHaveBeenCalledTimes(3);
  expect(filled).toBe(1);
  expect(clicks).toBe(1);
  expect(attempts.readPurchases().get(browser)?.outcome).toBe("paid");
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  onTestFinished(() => setSettings({ agentService: null }));
  const page = await readLifeConversation({ isHisPhone: true });
  if (!("items" in page)) throw new Error("Missing purchase in thread");
  expect(page.items).toMatchObject([
    {
      ref,
      state: "settled",
      requestForOwner: { purchaseResult: { outcome: "paid" } },
    },
  ]);
  expectWire(
    "read_life_conversation_purchase",
    { ...page, version: "fixed" },
    true
  );
  await expect(withdrawAnswer(ref)).rejects.toThrow();
  const changed = await submit({
    ...ask,
    title: "A different review",
    question: "Buy this pencil?",
    needs: [{ ...need, browser: "web_3333333333333333" }],
  });
  const old = await readOpenRequestForOwner(changed.id);
  const review = { ...body, ref: changed.id, cardVersion: old.cardVersion };
  check.mockRejectedValueOnce(new Error(parts.map((p) => p.value).join(" ")));
  expect(await post(review)).toBe(412);
  expect(await post(review)).toBe(409);
  expect(attempts.readPurchases().has("web_3333333333333333")).toBe(false);
  expect(fill).toHaveBeenCalledTimes(1);
  const disk = readFileSync(OWNER_REQUESTS, "utf8");
  for (const { value } of parts)
    expect(disk).not.toContain(JSON.stringify(value));
});
test("only an owner app pick settles the assignment's hand-over", async () => {
  setSettings({ host: { screenOnPhone: true } });
  const attempt = "web_2222222222222222";
  await attempts.recordHandOver(
    { browser: attempt, assignment, seller, kind: "hand" },
    () => true
  );
  const report = reportFor(attempt);
  const past = await submit(
    { ...report, deadline: new Date(Date.now() - 1000).toISOString() },
    true,
    new Date(Date.now() - 60000)
  );
  const late = await readOpenRequestForOwner(past.id);
  await expect(
    answerRequestForOwner(
      late,
      { cardVersion: late.cardVersion, options: ["yes"] },
      "connector",
      { isOwnerApp: true }
    )
  ).rejects.toThrow();
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("unknown");
  const first = await submit(report);
  await submit({ withdraw: first.id, why: "Ask again later." });
  await attempts.settleInterruptedPurchases();
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("unknown");
  await expect(submit(report, false)).rejects.toThrow();
  const { id } = await submit(report);
  const card = await readOpenRequestForOwner(id);
  const answer = { options: ["no"], cardVersion: card.cardVersion };
  await expect(
    answerRequestForOwner(card, answer, "connector")
  ).rejects.toThrow();
  await expect(
    answerRequestForOwner(card, { ...answer, note: "no" }, "connector", {
      isOwnerApp: true,
    })
  ).rejects.toThrow();
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("unknown");
  await answerRequestForOwner(card, answer, "connector", { isOwnerApp: true });
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("notPaid");
  await expect(withdrawAnswer(id)).rejects.toThrow();
});

test("failed flush releases nothing, restart settles an interrupted attempt to unknown and guards every card", async () => {
  const mac = spyOn(link, "isOverMacLink").mockReturnValue(true);
  onTestFinished(() => {
    mac.mockRestore();
  });
  const power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
    matter: undefined,
    power: "full",
  });
  onTestFinished(() => {
    power.mockRestore();
  });
  const attempt = "web_3333333333333333";
  const { id: ref } = await submit({
    ...ask,
    needs: [{ ...need, browser: attempt }],
  });
  const { cardVersion } = await readOpenRequestForOwner(ref);
  let released = false;
  const opened = openBrowser();
  onTestFinished(() => {
    opened.mockRestore();
  });
  const check = spyOn(checkout, "checkCheckout").mockResolvedValue(undefined);
  onTestFinished(() => {
    check.mockRestore();
  });
  const fill = spyOn(cardFields, "typeCard").mockImplementation(
    async (_send, _parts, _alive, where) => {
      await where?.beforeValue();
      released = true;
      return ["number", "expiry"];
    }
  );
  onTestFinished(() => {
    fill.mockRestore();
  });
  const failed = spyOn(attempts, "flushPurchase").mockImplementationOnce(() => {
    throw new Error("Write failed");
  });
  onTestFinished(() => {
    failed.mockRestore();
  });
  expect(await post({ cardVersion, parts, ref })).toBe(409);
  expect(released).toBe(false);
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("unknown");
  await attempts.settleInterruptedPurchases();
  const retry = {
    browser: "web_4444444444444444",
    assignment: "asg_other",
    seller,
    kind: "automatic",
    amount: 1230,
    currency: "EUR",
    item: "Pencil",
    lastFour: "9999",
  } as const;
  expect(() => attempts.refuseRepeatPurchase(retry)).toThrow(attempt);
  await expect(
    submit({ ...ask, needs: [{ ...need, browser: retry.browser }] })
  ).rejects.toThrow(attempt);
  expect(() =>
    attempts.refuseRepeatPurchase({ ...retry, amount: 1231 })
  ).not.toThrow();
  await expect(
    attempts.recordHandOver(
      { kind: "hand", assignment, browser: retry.browser, seller },
      () => true
    )
  ).rejects.toThrow(attempt);
  expect(attempts.requireUnsettledPurchase(attempt, assignment).kind).toBe(
    "automatic"
  );
});

test("an untouched unsupported form goes to the owner once, without an amount, until the owner reports payment", async () => {
  const mac = spyOn(link, "isOverMacLink").mockReturnValue(true);
  onTestFinished(() => {
    mac.mockRestore();
  });
  const power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
    matter: undefined,
    power: "full",
  });
  onTestFinished(() => {
    power.mockRestore();
  });
  const attempt = "web_5555555555555555";
  const host = "other.example";
  const { id: ref } = await submit({
    ...ask,
    needs: [
      {
        ...need,
        browser: attempt,
        checkout: {
          ...need.checkout,
          seller: host,
          address: "https://other.example/cart",
        },
      },
    ],
  });
  const { cardVersion } = await readOpenRequestForOwner(ref);
  let hands = 0;
  const opened = openBrowser(() => {
    expect(attempts.readPurchases().get(attempt)).toEqual({
      attempt: { kind: "hand", assignment, browser: attempt, seller: host },
      outcome: "unknown",
    });
    hands++;
    return Promise.resolve("");
  });
  onTestFinished(() => {
    opened.mockRestore();
  });
  using check = spyOn(checkout, "checkCheckout").mockResolvedValue(undefined);
  const fill = spyOn(cardFields, "typeCard").mockResolvedValue([]);
  onTestFinished(() => {
    fill.mockRestore();
  });
  expect(await post({ cardVersion, parts, ref })).toBe(200);
  expect(hands).toBe(1);
  expect(check.mock.calls.some((args) => args[2] === true)).toBe(false);
  expect(await post({ cardVersion, parts, ref })).toBe(409);
  const { id } = await submit(reportFor(attempt));
  const card = await readOpenRequestForOwner(id);
  await answerRequestForOwner(
    card,
    { cardVersion: card.cardVersion, options: ["yes"] },
    "connector",
    { isOwnerApp: true }
  );
  expect(attempts.readPurchases().get(attempt)?.outcome).toBe("paid");
  await expect(submit(reportFor(attempt))).rejects.toThrow("settled");
});

for (const stage of ["answer", "result"] as const) {
  test(`a failure after the purchase ${stage === "answer" ? "was recorded" : "was clicked"} returns unknown`, async () => {
    using mac = spyOn(link, "isOverMacLink").mockReturnValue(true);
    using power = spyOn(work, "readOpenAssignmentWork").mockResolvedValue({
      matter: undefined,
      power: "full",
    });
    using opened = openBrowser();
    const id =
      stage === "answer" ? "web_6666666666666666" : "web_7777777777777777";
    const host = `${stage}.example`;
    const { id: ref } = await submit({
      ...ask,
      needs: [
        {
          ...need,
          browser: id,
          checkout: {
            ...need.checkout,
            seller: host,
            address: `https://${host}/cart`,
          },
        },
      ],
    });
    const { cardVersion } = await readOpenRequestForOwner(ref);
    const answer = answers.answerRequestForOwner;
    using save = spyOn(answers, "answerRequestForOwner");
    if (stage === "answer")
      save.mockImplementationOnce(async (...args) => {
        await answer(...args);
        throw new Error("After recording");
      });
    using check = spyOn(checkout, "checkCheckout").mockResolvedValue(undefined);
    using fill = spyOn(cardFields, "typeCard").mockImplementation(
      async (_send, _parts, _alive, where) => {
        await where?.beforeValue();
        return ["number", "expiry", "code"];
      }
    );
    using receipt = spyOn(checkout, "readReceipt").mockResolvedValue({
      outcome: "paid",
    });
    using write = spyOn(attempts, "recordPurchaseResult");
    if (stage === "result")
      write.mockRejectedValueOnce(new Error("Result write failed"));
    const response = await postResponse({ ref, parts, cardVersion });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ outcome: "unknown" });
    expect(check.mock.calls.filter((call) => call[2] === true)).toHaveLength(
      stage === "answer" ? 0 : 1
    );
    expect(attempts.readPurchases().get(id)?.outcome).toBe("unknown");
    const page = await readLifeConversation({ isHisPhone: true });
    if (!("items" in page)) throw new Error("Missing purchase in thread");
    expect(page.items.find((i) => "ref" in i && i.ref === ref)).toMatchObject({
      requestForOwner: { purchaseResult: { outcome: "unknown" } },
    });
    expect(mac).toHaveBeenCalled();
    expect(power).toHaveBeenCalled();
    expect(opened).toHaveBeenCalled();
    expect(fill).toHaveBeenCalledTimes(1);
    expect(receipt).toHaveBeenCalledTimes(stage === "answer" ? 0 : 1);
    expect(write.mock.calls).toEqual([
      [ref, stage === "result" ? "paid" : "unknown"],
    ]);
    expect(readAll().get(ref)?.purchaseResult?.outcome).toBe(
      stage === "result" ? undefined : "unknown"
    );
  });
}
