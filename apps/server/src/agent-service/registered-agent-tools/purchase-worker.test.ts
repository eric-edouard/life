import { test, spyOn, expect } from "bun:test";

import { clock, MIN } from "../../core/clock";
import * as checkout from "../../host/acts/checkout-call";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  setupWorker,
  on,
  seeding,
  ahead,
} from "../test-support/test-agent-service";

test("only the holder's open full-power turn can ask, and only the gateway supplies the evidence", async () => {
  const { agentService, agent } = setupWorker();
  const assignment = on(agentService, agent);
  const need = {
    kind: "purchase" as const,
    amount: 1230,
    currency: "EUR",
    browser: "web_1111111111111111",
    button: "0-1",
    item: "Pencil",
    quantity: "Qty 1",
    row: "0-2",
    total: "EUR 12.30",
  };
  const checked = {
    ...need,
    checkout: {
      seller: "shop.example",
      address: "https://shop.example/cart",
      amounts: ["EUR 12.30"],
      button: "Pay",
      path: "//button",
      rowPath: "//li",
      orderLine: "Pencil Qty 1",
      document: 1,
      picture: "YWJj",
    },
  };
  using verify = spyOn(checkout, "callCheckout").mockResolvedValue(checked);
  const card = {
    ask: "Buy one pencil",
    push: "none" as const,
    recommended: "pay",
    context: "Delivery included.",
    deadline: ahead(5 * MIN),
    onSilence: null,
    question: "Buy one pencil?",
    title: "One pencil",
    needs: [need],
    options: [
      { id: "pay", label: "Pay", pays: true },
      { id: "no", label: "No" },
    ],
  };
  const ask = (power: "full" | "reads", purchase = need) =>
    submitAgentRequest(
      agentService,
      assignment,
      { ...card, needs: [purchase] },
      undefined,
      { power }
    );
  await expect(ask("full")).rejects.toThrow("full-power");
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', ?)",
    [agent, assignment.id, clock().toISOString()]
  );
  await expect(ask("reads")).rejects.toThrow("full-power");
  await expect(ask("full", checked)).rejects.toThrow();
  expect(verify).not.toHaveBeenCalled();
  const { id } = await ask("full");
  expect(readAll().get(id)?.needs).toEqual([checked]);
  expect(verify).toHaveBeenCalledTimes(1);
});
