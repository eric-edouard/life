import { afterEach, expect, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import type { Admitted } from "./auth";
import { unlockRoutes } from "./unlock-routes";

const was = readSettings();
afterEach(() => writeSettings(SETTINGS, was));

const KEY = `04${"ab".repeat(64)}`;

/** The routes behind a made-up admission: who the token says it is. */
const appAs = (extra: Record<string, unknown>) =>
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
    .route("/", unlockRoutes());

const post = (extra: Record<string, unknown>, path: string, body: unknown) =>
  appAs(extra).request(path, { body: JSON.stringify(body), method: "POST" });

test("unlock-routes-phone-only: an agent, another app or his phone with the switch off never reach the Mac", async () => {
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { unlockFromPhone: true },
  });
  for (const extra of [
    { agent: "coder" },
    {},
    { agent: "coder", phone: true },
  ]) {
    for (const path of ["/unlock/key", "/unlock/challenge", "/unlock/grant"]) {
      expect((await post(extra, path, {})).status).toBe(403);
    }
  }
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { unlockFromPhone: false },
  });
  expect(
    (await post({ phone: true }, "/unlock/key", { publicKey: KEY })).status
  ).toBe(409);
});

test("unlock-routes-checks: his phone's key is kept with its short code; anything not a key or a signature is refused", async () => {
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { unlockFromPhone: true },
  });
  const kept = await post({ phone: true }, "/unlock/key", { publicKey: KEY });
  expect(kept.status).toBe(200);
  const { code } = z.object({ code: z.string() }).parse(await kept.json());
  expect(code).toMatch(/^\d{4}-\d{2}$/);
  expect(
    (await post({ phone: true }, "/unlock/key", { publicKey: "04zz" })).status
  ).toBe(409);
  expect(
    (await post({ phone: true }, "/unlock/key", { extra: 1, publicKey: KEY }))
      .status
  ).toBe(400);
  // Refused before the helper is ever run.
  expect(
    (await post({ phone: true }, "/unlock/grant", { signature: "not hex" }))
      .status
  ).toBe(409);
});
