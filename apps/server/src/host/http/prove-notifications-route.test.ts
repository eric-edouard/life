import { expect, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import type { Admitted } from "./auth";
import { notificationsTestRoute } from "./prove-notifications-route";

test("notifications-test-phone-only: his phone's tap sends one; nobody else's call does", async () => {
  let sent = 0;
  const call = (extra: Record<string, unknown>) =>
    new Hono<Admitted>()
      .use((c, next) => {
        c.set("auth", {
          clientId: "x",
          extra,
          scopes: [],
          token: "t",
        } as AuthInfo);
        return next();
      })
      .route(
        "/",
        notificationsTestRoute(() => {
          sent += 1;
          return Promise.resolve(true);
        })
      )
      .request("/notifications-test", { method: "POST" });
  for (const extra of [
    {},
    { agent: "coder" },
    { agent: "coder", phone: true },
  ]) {
    expect((await call(extra)).status).toBe(403);
  }
  expect(sent).toBe(0);
  expect(await (await call({ phone: true })).json()).toEqual({ sent: true });
  expect(sent).toBe(1);
});
