import { Database } from "bun:sqlite";
import { test, spyOn, expect } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import * as checkout from "../../host/acts/checkout-call";
import { LOCAL_PORT } from "../../host/connector/connector-http";
import { keyRefusal, localKey } from "../../host/connector/local-key";
import { createStatusReads } from "../../host/http/status-reads";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { register } from "../assignments/assignment-writes";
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

test("the local browser route passes only the full worker's current turn assignment", async () => {
  const { agentService, agent } = setupWorker();
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const other = register(agentService, {
    brief: "Another task",
    runtime: "fake",
  });
  const db = seeding(agentService.db);
  const first = on(agentService, agent).id;
  const second = on(agentService, other).id;
  for (const [id, assignment, thread] of [
    [agent, first, "first"],
    [other, second, "second"],
  ] as const) {
    db.run(
      "insert into turn (agent_id,assignment_id,cause,started_at,session) values (?,?,'first turn',?,?)",
      [id, assignment, clock().toISOString(), thread]
    );
  }
  const received: (string | undefined)[] = [];
  const app = createStatusReads(keyRefusal(), {
    port: LOCAL_PORT,
    browse: (_use, _launch, _limit, assignment) => {
      received.push(assignment);
      return Promise.resolve({ text: "ok" });
    },
  });
  const post = async (thread: string) => {
    const response = await app.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/browser/use`, {
        method: "POST",
        headers: {
          host: `127.0.0.1:${LOCAL_PORT}`,
          authorization: `Bearer ${localKey()}`,
          "x-life-thread": thread,
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: "look", id: "web_1111111111111111" }),
      })
    );
    expect(response.status).toBe(200);
  };
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const copy = () => {
    rmSync(AGENT_SERVICE_STORE, { force: true });
    using store = new Database(agentService.db.filename);
    store.run("vacuum into ?", [AGENT_SERVICE_STORE]);
  };
  try {
    copy();
    await post("first");
    await post("second");
    await post("main");
    db.run("update assignment set reminder_id='r_test' where id=?", [first]);
    copy();
    await post("first");
    expect(received).toEqual([first, second, undefined, undefined]);
  } finally {
    setSettings({ agentService: null });
    rmSync(AGENT_SERVICE_STORE, { force: true });
  }
});
