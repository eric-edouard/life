import { expect, spyOn, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import conversion from "../../../../../fixtures/storage-conversion.json";
import { withAdminLock } from "../acts/admin-by-his-word";
import {
  approvalVolumeOf,
  withStorageRequest,
  encryptionRefusalOf,
  storageMountLineOf,
} from "../acts/encrypt-by-his-word";
import * as macLink from "../connector/mac-link";
import { storageFailureOf } from "../health/storage-encryption";
import type { Admitted } from "./auth";
import { storageRoutes } from "./storage-routes";

test("only owner apps on the Mac link can ask; approval follows the token", async () => {
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(true);
  const here = spyOn(macLink, "isHostWindowLink").mockReturnValue(true);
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
    here.mockReturnValue(false);
    expect(await post(mac, {})).toBe(403);
    expect(await post(mac, deletion)).toBe(403);
    here.mockReturnValue(true);
    expect(await post(mac, {})).toBe(200);
    expect(await post(mac, deletion)).toBe(200);
    expect(await post(phone, deletion)).toBe(200);
    expect(taps).toEqual(["phone", "mac", "mac delete", "phone delete"]);
  } finally {
    here.mockRestore();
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

test("approval reads the Mac journal only while making this tap’s volume", () => {
  const { journal, failure } = conversion;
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
  expect(storageFailureOf(failure, 60_000_000_000)).toEqual({
    reason: "space",
    missingBytes: 20_000_000_000,
    failed: true,
  });
});

test("a request belongs to one tap until timeout, even when a second tap arrives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tap-"));
  const file = join(dir, "request.json");
  const tap = { ...conversion.request, approval: "mac" as const };
  const next = { ...tap, id: crypto.randomUUID() };
  try {
    for (const bad of [
      "bad",
      JSON.stringify({ ...tap, at: tap.at - 61000 }),
      JSON.stringify({ ...tap, approval: "other" }),
    ]) {
      writeFileSync(file, bad);
      await withStorageRequest(dir, tap, async () => {
        expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(
          conversion.request
        );
        await expect(
          withStorageRequest(dir, next, () => Promise.resolve(true))
        ).rejects.toThrow();
        expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(tap);
        return false;
      });
      expect(existsSync(file)).toBe(false);
    }
    expect(
      await withStorageRequest(dir, tap, () => Promise.resolve(undefined), 0)
    ).toEqual({ outcome: "refused" });
    expect(existsSync(file)).toBe(false);
    await expect(
      withStorageRequest(dir, tap, () => Promise.reject(new Error("timeout")))
    ).rejects.toThrow("timeout");
    expect(existsSync(file)).toBe(false);
    await withStorageRequest(dir, tap, () => {
      writeFileSync(file, JSON.stringify(next));
      return Promise.resolve(true);
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(next);
    expect(tap.hasVoice).toBe(true);
    expect(tap.at).toBe(1800000000000);
    expect(conversion.original).toMatchObject({
      name: "Life Before Encryption",
      device: 44,
      boot: "before",
      opened: "after",
      inode: "123",
      bytes: 69000000000,
    });
    expect(conversion.original.swappedAt).toBe(tap.swappedAt);
    expect(conversion.original.uuid).toBe(conversion.journal.uuid);
    expect(conversion.deleted).toEqual({ id: tap.id, freedBytes: 64000000000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("an update in the way is said apart, and another tap's failure is no answer", () => {
  const failure = { id: "tap", why: "busy" };
  expect(encryptionRefusalOf("tap", failure, "reported")).toEqual({
    outcome: "busy",
  });
  expect(encryptionRefusalOf("next", failure, "reported")).toBeUndefined();
  expect(encryptionRefusalOf("tap", undefined, "refused")).toBeUndefined();
  expect(
    encryptionRefusalOf("tap", { ...failure, why: "changed" }, "refused")
  ).toEqual({ outcome: "refused" });
});

test("the selected peer must have an address on this computer", () => {
  expect(macLink.isHostAddress("127.0.0.1:1234")).toBe(true);
  expect(macLink.isHostAddress("192.0.2.1:1234", {})).toBe(false);
  const interfaces = {
    en0: [
      {
        family: "IPv6" as const,
        address: "fe80::1",
        netmask: "ffff:ffff:ffff:ffff::",
        mac: "00:00:00:00:00:00",
        internal: false,
        cidr: "fe80::1/64",
        scopeid: 1,
      },
    ],
  };
  expect(macLink.isHostAddress("[fe80::1%en0]:12345", interfaces)).toBe(true);
  expect(macLink.isHostAddress("[fe80::1%1]:12345", interfaces)).toBe(true);
  expect(macLink.isHostAddress("[fe80::1%en1]:12345", interfaces)).toBe(false);
  expect(macLink.isHostAddress("[fe80::1%2]:12345", interfaces)).toBe(false);
  expect(macLink.isHostAddress("[fe80::1]:12345", interfaces)).toBe(false);
  expect(macLink.isHostAddress("[fe80::2%en0]:12345", interfaces)).toBe(false);
  expect(macLink.isHostAddress("relay")).toBe(false);
});
