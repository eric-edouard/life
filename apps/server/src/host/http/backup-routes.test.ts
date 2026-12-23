import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { saidKeySaved } from "../backups/backup";
import { OWNER_CHANGES } from "../health/owner-changes";
import type { Admitted } from "./auth";
import { backupRoutes } from "./backup-routes";
import * as macLink from "./mac-link";

const PHONE = { phone: true };
const START = "/backup/start";
const before = settings().backup;
const link = spyOn(macLink, "isOverMacLink");
let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "life-phone-backup-"));
  setSettings({ backup: null });
  link.mockReturnValue(true);
});
afterEach(() => {
  saidKeySaved();
  rmSync(SECRETS.backupKey, { force: true });
  rmSync(folder, { force: true, recursive: true });
  setSettings({ backup: before ?? null });
});

const call = (extra: Record<string, unknown>, path: string, body?: unknown) =>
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
      backupRoutes(() => [
        { free: "80 GB free", name: "iCloud Drive", path: folder },
      ])
    )
    .request(
      path,
      body === undefined
        ? undefined
        : { body: JSON.stringify(body), method: "POST" }
    );

const everyCall = (extra: Record<string, unknown>) =>
  Promise.all([
    call(extra, "/backup"),
    call(extra, START, { folder }),
    call(extra, "/backup/key-saved", {}),
  ]).then((all) => all.map((answer) => answer.status));

test("backup-routes-phone-only: no agent, other app or call outside the Mac link starts a backup or reads its key", async () => {
  for (const extra of [{}, { agent: "coder" }, { agent: "coder", ...PHONE }]) {
    expect(await everyCall(extra)).toEqual([403, 403, 403]);
  }
  link.mockReturnValue(false);
  expect(await everyCall(PHONE)).toEqual([403, 403, 403]);
  expect(settings().backup?.repository).toBeUndefined();
  expect(existsSync(SECRETS.backupKey)).toBe(false);
});

test("backup-routes-key: a lost answer is told again, the same; once saved, never", async () => {
  const offered = z
    .record(z.string(), z.unknown())
    .parse(await (await call(PHONE, "/backup")).json());
  expect(offered).toEqual({
    folders: [{ free: "80 GB free", name: "iCloud Drive", path: folder }],
    isKeyUnsaved: false,
    isOn: false,
  });
  // The phone's `HostBackup` decodes this one.
  expectWire("backup", {
    ...offered,
    folders: [
      { free: "80 GB free", name: "iCloud Drive", path: "/made-up/iCloud" },
    ],
  });
  const first = await call(PHONE, START, { folder });
  expect(first.status).toBe(200);
  const { key } = z.object({ key: z.string() }).parse(await first.json());
  expect(key).toBe(readFileSync(SECRETS.backupKey, "utf8").trim());
  expect(await (await call(PHONE, START, { folder })).json()).toEqual({ key });
  expect(await (await call(PHONE, "/backup")).json()).toMatchObject({
    isKeyUnsaved: true,
    isOn: true,
  });
  expect((await call(PHONE, "/backup/key-saved", {})).status).toBe(200);
  const again = await call(PHONE, START, { folder });
  expect(again.status).toBe(409);
  expect(await again.text()).not.toContain(key);
  // Kept as his tap, without the key.
  const changes = readFileSync(OWNER_CHANGES, "utf8");
  expect(changes).toContain("his tap in his app");
  expect(changes).not.toContain(key);
});

test("backup-routes-folder: only a cloud folder this computer offers", async () => {
  const refused = await call(PHONE, START, { folder: tmpdir() });
  expect(refused.status).toBe(409);
  expect(await refused.text()).toBe(
    "Not done: Life can't keep a backup in that folder."
  );
  expect((await call(PHONE, START, {})).status).toBe(400);
  expect(settings().backup?.repository).toBeUndefined();
});
