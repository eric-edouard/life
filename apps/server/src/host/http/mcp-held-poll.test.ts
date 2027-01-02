import { expect, test } from "bun:test";

import { z } from "zod";

import {
  mcpConnector as connector,
  RESOURCE,
  rpc,
  token,
} from "../../test-data/connector/mcp-test-harness";

const RpcEnvelope = z.object({
  error: z.unknown().optional(),
  result: z.unknown().optional(),
});

// long-poll-wait (6 Dec 2026): a client holds `events/poll` on Life instead of polling it every second.
test("Events: a held `events/poll` answers at its deadline over the connector; `wait` past the cap is refused", async () => {
  const bearer = await token();
  const started = performance.now();
  const heldRaw: unknown = (
    await rpc(bearer, "events/poll", { name: "message.received", wait: 300 })
  ).json;
  const held = RpcEnvelope.parse(heldRaw).result;
  expect(performance.now() - started).toBeGreaterThanOrEqual(250);
  expect(held).toMatchObject({ events: [], hasMore: false });
  const refusedRaw: unknown = (
    await rpc(bearer, "events/poll", {
      name: "message.received",
      wait: 60_000,
    })
  ).json;
  expect(RpcEnvelope.parse(refusedRaw).error).toBeDefined();
});

test("Events: a held `events/poll` ends when its client goes", async () => {
  const gone = new AbortController();
  const started = performance.now();
  const answer = connector.request(
    new Request(RESOURCE, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "events/poll",
        params: { name: "message.received", wait: 25_000 },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${await token()}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: gone.signal,
    })
  );
  await Bun.sleep(200);
  gone.abort();
  await Promise.resolve(answer)
    .then((r) => r.text())
    .catch(() => "");
  // Well before its 25 s deadline: the client going ended it.
  expect(performance.now() - started).toBeLessThan(25_000);
}, 50_000);
