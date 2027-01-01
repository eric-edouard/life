import { beforeEach, expect, spyOn, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import { expectWire } from "../../test-data/connector/wire-fixture";
import * as macLink from "../connector/mac-link";
import type { Admitted } from "./auth";
import { googleAccountsRoutes } from "./google-accounts-routes";

const link = spyOn(macLink, "isOverMacLink");
const removed: string[] = [];
beforeEach(() => {
  link.mockReturnValue(true);
  removed.length = 0;
});

const SHOWN = {
  accounts: [
    {
      about:
        "Life uses its mail, calendar, tasks and contacts, and can send mail from it when you approve.",
      address: "nora@home.example",
      line: "Mail, calendar, tasks, contacts",
      needsSignIn: false,
      removal: "Life stops reading it and can’t send from it.",
    },
    {
      about:
        "Google signed Life out. Sign in again so Life can read it and send from it.",
      address: "nora@studio.example",
      line: "Signed out. Life can’t read it.",
      needsSignIn: true,
      removal: "Life stops reading it and can’t send from it.",
    },
  ],
  summary: "2 accounts, 1 needs you",
};

const app = (
  extra: Record<string, unknown>,
  read = () => Promise.resolve(SHOWN)
) => {
  const routes = new Hono<Admitted>()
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
      googleAccountsRoutes(read, (address) => {
        removed.push(address);
        return Promise.resolve();
      })
    );
  return (path: string, body?: unknown) =>
    routes.request(
      path,
      body === undefined
        ? undefined
        : { body: JSON.stringify(body), method: "POST" }
    );
};

const REMOVE = { address: "nora@home.example" };

test("google-accounts-owner-only: no agent, other app or call outside the Mac link lists or removes one", async () => {
  const statuses = async (extra: Record<string, unknown>) => {
    const call = app(extra);
    return [
      (await call("/google-accounts")).status,
      (await call("/google-accounts/remove", REMOVE)).status,
    ];
  };
  for (const extra of [
    {},
    { agent: "coder" },
    { agent: "coder", phone: true },
  ]) {
    expect(await statuses(extra)).toEqual([403, 403]);
  }
  link.mockReturnValue(false);
  expect(await statuses({ phone: true })).toEqual([403, 403]);
  expect(removed).toEqual([]);
});

test("google-accounts-routes: his phone lists them and removes the one named", async () => {
  const call = app({ phone: true });
  const shown: unknown = await (await call("/google-accounts")).json();
  // The three apps decode this one.
  expectWire("google-accounts", shown);
  expect((await call("/google-accounts/remove", REMOVE)).status).toBe(200);
  expect(removed).toEqual([REMOVE.address]);
  expect((await call("/google-accounts/remove", {})).status).toBe(400);
});

test("google-accounts-refused: a read that failed answers Life's words", async () => {
  const call = app({ phone: true }, () =>
    Promise.reject(new Error("Life couldn’t check your Google accounts."))
  );
  const answer = await call("/google-accounts");
  expect(answer.status).toBe(409);
  expect(await answer.text()).toBe("Life couldn’t check your Google accounts.");
});
