import { expect, spyOn, test } from "bun:test";

import { Hono } from "hono";

import { withAdminLock } from "../acts/admin-by-his-word";
import { lineOf } from "../acts/encrypt-by-his-word";
import * as macLink from "../connector/mac-link";
import type { Admitted } from "./auth";
import { storageRoutes } from "./storage-routes";

test("only owner apps on the Mac link can ask; approval follows the token", async () => {
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(true);
  const taps: string[] = [];
  async function post(extra: Record<string, unknown>, body: object) {
    const app = new Hono<Admitted>()
      .use(async (c, next) => {
        c.set("auth", { clientId: "app", extra, scopes: [], token: "test" });
        return await next();
      })
      .route(
        "/",
        storageRoutes((approval, _, swap) => {
          taps.push(approval + (swap === undefined ? "" : " delete"));
          return Promise.resolve({ outcome: "accepted" as const });
        })
      );
    return (
      await app.request("/storage/encryption", {
        body: JSON.stringify(body),
        method: "POST",
      })
    ).status;
  }
  try {
    const phone = { phone: true };
    const mac = { macApp: true };
    const password = { password: "made-up" };
    const deletion = { deleteOriginal: 123 };
    for (const extra of [
      {},
      { agent: "worker" },
      { satellite: true },
      { ...phone, ...mac },
      { ...phone, agent: "worker" },
      { ...mac, satellite: true },
    ]) {
      for (const body of [password, {}, deletion])
        expect(await post(extra, body)).toBe(403);
    }
    expect(await post(phone, {})).toBe(400);
    expect(await post(mac, password)).toBe(400);
    expect(await post(phone, { ...password, command: "arbitrary" })).toBe(400);
    expect(await post(mac, { ...deletion, path: "other" })).toBe(400);
    link.mockReturnValue(false);
    for (const app of [phone, mac]) expect(await post(app, deletion)).toBe(403);
    expect(await post(phone, password)).toBe(403);
    link.mockReturnValue(true);
    expect(await post(phone, password)).toBe(200);
    expect(await post(mac, {})).toBe(200);
    expect(await post(mac, deletion)).toBe(200);
    expect(await post(phone, deletion)).toBe(200);
    expect(taps).toEqual(["phone", "mac", "mac delete", "phone delete"]);
  } finally {
    link.mockRestore();
  }
});

test("only a UUID can enter the fixed line, and a failure releases the shared admin lock", async () => {
  const uuid = crypto.randomUUID();
  expect(lineOf(uuid)).toBe(`UUID=${uuid} none apfs rw,noauto,nobrowse`);
  expect(lineOf(`${uuid}'`)).toBeUndefined();
  await expect(
    withAdminLock(() => withAdminLock(() => Promise.resolve(false)))
  ).rejects.toThrow();
  expect(await withAdminLock(() => Promise.resolve(true))).toBe(true);
});
