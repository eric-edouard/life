import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import { clock } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import * as macLink from "../connector/mac-link";
import { FACE_ID_DEADLINE_MS } from "../owner-requests/face-id-check";
import {
  ALREADY_UNLOCKED_WHY,
  unlockRequestOf,
} from "../owner-requests/unlock-host-ask";
import type { createUnlockSession } from "../remote-control/unlock-session";
import type { Admitted } from "./auth";
import { SEALED_BYTES, unlockRoutes } from "./unlock-routes";

const overLink = spyOn(macLink, "isOverMacLink");
beforeEach(() => overLink.mockReturnValue(true));
afterEach(() => {
  overLink.mockReset();
  rmSync(OWNER_REQUESTS, { force: true });
});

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

test("unlock-routes-not-locked-withdraws: not-locked on /start or /finish withdraws open unlock cards alone; other refusals leave them open", async () => {
  const mkApp = (
    startAnswer: Awaited<
      ReturnType<ReturnType<typeof createUnlockSession>["start"]>
    >,
    finishAnswer: Awaited<
      ReturnType<ReturnType<typeof createUnlockSession>["finish"]>
    >
  ) =>
    new Hono<Admitted>()
      .use((c, next) => {
        c.set("auth", {
          clientId: "x",
          extra: { phone: true },
          scopes: [],
          token: "t",
        } as AuthInfo);
        return next();
      })
      .route(
        "/",
        unlockRoutes({
          finish: () => Promise.resolve(finishAnswer),
          start: () => Promise.resolve(startAnswer),
        })
      );

  const askUnlock = () =>
    submitOwnerRequest(
      OWNER_ASKER,
      unlockRequestOf("Click Submit", "Asked by your agent.", clock()),
      undefined,
      undefined,
      { verifiesOwner: true }
    );
  const ordinary = await submitOwnerRequest(OWNER_ASKER, {
    context: "Not an unlock card",
    deadline: new Date(clock().getTime() + FACE_ID_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { icon: "no", id: "no", label: "No" },
    ],
    push: "now",
    question: "Keep open?",
    recommended: "yes",
    title: "Ordinary",
  });

  // Other refusal (`no-field`): open unlock card stays open.
  const first = await askUnlock();
  const appNoField = mkApp(
    { status: "refused", why: "no-field" },
    { outcome: "refused", why: "no-field" }
  );
  expect(
    await (
      await appNoField.request("/unlock/start", { body: "{}", method: "POST" })
    ).json()
  ).toEqual({ status: "refused", why: "no-field" });
  expect(readAll().get(first.id)?.withdrawn).toBeUndefined();

  // `not-locked` on `/unlock/start`: withdraws open unlock card, leaves ordinary card open.
  const appNotLockedStart = mkApp(
    { status: "refused", why: "not-locked" },
    { outcome: "unlocked" }
  );
  expect(
    await (
      await appNotLockedStart.request("/unlock/start", {
        body: "{}",
        method: "POST",
      })
    ).json()
  ).toEqual({ status: "refused", why: "not-locked" });
  expect(readAll().get(first.id)?.withdrawn?.why).toBe(ALREADY_UNLOCKED_WHY);
  expect(readAll().get(ordinary.id)?.withdrawn).toBeUndefined();

  // `not-locked` on `/unlock/finish`: also withdraws open unlock card.
  const second = await askUnlock();
  const appNotLockedFinish = mkApp(
    { key: "k", status: "ready" },
    { outcome: "refused", why: "not-locked" }
  );
  expect(
    await (
      await appNotLockedFinish.request("/unlock/finish", {
        body: JSON.stringify(sealed),
        method: "POST",
      })
    ).json()
  ).toEqual({ outcome: "refused", why: "not-locked" });
  expect(readAll().get(second.id)?.withdrawn?.why).toBe(ALREADY_UNLOCKED_WHY);
  expect(readAll().get(ordinary.id)?.withdrawn).toBeUndefined();
});
