import { expect, spyOn, test } from "bun:test";

import { Hono } from "hono";

import { withAdminLock } from "../acts/admin-by-his-word";
import {
  approvalVolumeOf,
  storageMountLineOf,
} from "../acts/encrypt-by-his-word";
import * as macLink from "../connector/mac-link";
import type { Failure } from "../health/storage-encryption";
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
  expect(storageMountLineOf(uuid)).toBe(
    `UUID=${uuid} none apfs rw,noauto,nobrowse`
  );
  expect(storageMountLineOf(`${uuid}'`)).toBeUndefined();
  await expect(
    withAdminLock(() => withAdminLock(() => Promise.resolve(false)))
  ).rejects.toThrow();
  expect(await withAdminLock(() => Promise.resolve(true))).toBe(true);
});

test("approval reads the Mac journal only while making this tap’s volume", async () => {
  const {
    journal,
    failure,
  }: { journal: Record<string, unknown>; failure: Failure } = await Bun.file(
    new URL("../../../../../fixtures/storage-conversion.json", import.meta.url)
  ).json();
  const id = "42bfdd56-e481-4a46-8546-eaeebcd3fd20";
  expect(approvalVolumeOf(id, journal)).toBe(
    "5F1C0E1A-0000-4000-8000-000000000002"
  );
  for (const change of [
    { id: crypto.randomUUID() },
    { step: "0" },
    { step: 1 },
    { uuid: "" },
  ])
    expect(approvalVolumeOf(id, { ...journal, ...change })).toBeUndefined();
  expect(failure.id).toBe(id);
  expect(failure.why).toBe("space");
  expect(failure.missingBytes).toBe(32_000_000_000);
});
