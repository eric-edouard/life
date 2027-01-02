import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import * as macLink from "../connector/mac-link";
import type { createUnlockSession } from "../remote-control/unlock-session";
import type { Admitted } from "./auth";
import { SEALED_BYTES, unlockRoutes } from "./unlock-routes";

const overLink = spyOn(macLink, "isOverMacLink");
beforeEach(() => overLink.mockReturnValue(true));
afterEach(() => overLink.mockReset());

/** The routes behind a made-up admission, over a session that only counts what reached it. */
const appAs = (extra: Record<string, unknown>) => {
  const reached: number[] = [];
  const session: ReturnType<typeof createUnlockSession> = {
    finish: (sealed) => {
      reached.push(sealed.length);
      return Promise.resolve({ outcome: "unlocked" });
    },
    start: () => {
      reached.push(0);
      return Promise.resolve({ key: "k", status: "ready" });
    },
  };
  const app = new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId: "x",
        extra,
        scopes: [],
        token: "t",
      } as AuthInfo);
      return next();
    })
    .route("/", unlockRoutes(session));
  const post = (path: string, body: unknown) =>
    app.request(path, { body: JSON.stringify(body), method: "POST" });
  return { post, reached };
};

const sealed = { sealed: Buffer.alloc(SEALED_BYTES, 1).toString("base64") };

test("unlock-routes-phone-over-link: his phone over the Mac link reaches both", async () => {
  const { post, reached } = appAs({ phone: true });
  expect((await post("/unlock/start", {})).status).toBe(200);
  expect((await post("/unlock/finish", sealed)).status).toBe(200);
  expect(reached).toEqual([0, SEALED_BYTES]);
});

test("unlock-routes-refused: the web address, an agent, the main session and a connected app reach neither", async () => {
  const callers = [
    { extra: { phone: true }, isOverLink: false },
    { extra: { agent: "coder" }, isOverLink: true },
    { extra: { agent: "coder", phone: true }, isOverLink: true },
    { extra: { agent: "main" }, isOverLink: true },
    { extra: {}, isOverLink: true },
  ];
  for (const { extra, isOverLink } of callers) {
    overLink.mockReturnValue(isOverLink);
    const { post, reached } = appAs(extra);
    for (const path of ["/unlock/start", "/unlock/finish"]) {
      expect((await post(path, sealed)).status).toBe(403);
    }
    expect(reached).toEqual([]);
  }
});

test("unlock-finish-sealed-only: only sealed bytes of the one size go on", async () => {
  const { post, reached } = appAs({ phone: true });
  for (const body of [
    {},
    { sealed: Buffer.from("made-up password").toString("base64") },
    { sealed: Buffer.alloc(SEALED_BYTES + 1).toString("base64") },
    { password: "made-up", ...sealed },
    { sealed: "not base64!" },
  ]) {
    expect((await post("/unlock/finish", body)).status).toBe(400);
  }
  expect(reached).toEqual([]);
});
