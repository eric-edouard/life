import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import * as macLink from "../connector/mac-link";
import type { mintPhonePairLink } from "../processes/phone-pair-link";
import type { Admitted } from "./auth";
import { newPhoneRoutes } from "./new-phone-routes";

const overLink = spyOn(macLink, "isOverMacLink");
beforeEach(() => overLink.mockReturnValue(true));
afterEach(() => overLink.mockReset());

const CODE = {
  expiresAt: "2027-01-01T12:05:00.000Z",
  link: "life://pair?code=made-up",
};

/** The route behind a made-up admission, over a mint that only counts its calls. */
const askAs = async (
  extra: Record<string, unknown>,
  answer: Awaited<ReturnType<typeof mintPhonePairLink>> = CODE
) => {
  let minted = 0;
  const recorded: unknown[] = [];
  const mint = () => {
    minted += 1;
    return Promise.resolve(answer);
  };
  const app = new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId: "old-phone",
        extra,
        scopes: [],
        token: "t",
      } as AuthInfo);
      return next();
    })
    .route(
      "/",
      newPhoneRoutes(mint, (change) => {
        recorded.push(change);
      })
    );
  const response = await app.request("/phone/new-phone-code", {
    method: "POST",
  });
  return { minted, recorded, response };
};

test("new-phone-code-over-link: his paired phone over the Mac link gets the code, and the record never holds it", async () => {
  const { minted, recorded, response } = await askAs({ phone: true });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual(CODE);
  expect(minted).toBe(1);
  expect(recorded).toHaveLength(1);
  expect(JSON.stringify(recorded)).not.toContain("made-up");
});

test("new-phone-code-refused: the web address, an agent, the main session and a connected app make no code", async () => {
  const callers = [
    { extra: { phone: true }, isOverLink: false },
    { extra: { agent: "coder" }, isOverLink: true },
    { extra: { agent: "coder", phone: true }, isOverLink: true },
    { extra: { agent: "main" }, isOverLink: true },
    { extra: { macApp: true }, isOverLink: true },
    { extra: {}, isOverLink: true },
  ];
  for (const { extra, isOverLink } of callers) {
    overLink.mockReturnValue(isOverLink);
    const { minted, recorded, response } = await askAs(extra);
    expect(response.status).toBe(403);
    expect(minted).toBe(0);
    expect(recorded).toEqual([]);
  }
});

test("new-phone-code-problem: a computer that can't make one says why, and nothing is recorded", async () => {
  const { recorded, response } = await askAs(
    { phone: true },
    { problem: "Life has no address yet." }
  );
  expect(response.status).toBe(409);
  expect(await response.text()).toBe("Life has no address yet.");
  expect(recorded).toEqual([]);
});
