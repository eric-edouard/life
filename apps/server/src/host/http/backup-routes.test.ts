import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { saidKeySaved } from "../backups/backup";
import * as macLink from "../connector/mac-link";
import { readOAuthState, updateOAuthState } from "../connector/oauth-store";
import { OWNER_CHANGES } from "../health/owner-changes";
import {
  isBackupKeyUnsaved,
  isRecoveryKeyUnconfirmed,
  KEY_UNSAVED,
} from "../platform/backup-target";
import { readBackupStep } from "../setup/shared-setup-facts";
import type { Admitted } from "./auth";
import { backupRoutes } from "./backup-routes";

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

const call = (
  extra: Record<string, unknown>,
  path: string,
  body?: unknown,
  clientId = "x"
) =>
  new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId,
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
    call(extra, "/recovery-key", {}),
  ]).then((all) => all.map((answer) => answer.status));

test("backup-routes-phone-only: no agent, other app or call outside the Mac link starts a backup or reads its key", async () => {
  for (const extra of [{}, { agent: "coder" }, { agent: "coder", ...PHONE }]) {
    expect(await everyCall(extra)).toEqual([403, 403, 403, 403]);
  }
  expect(await everyCall({ macApp: true })).toEqual([200, 403, 403, 403]);
  link.mockReturnValue(false);
  expect(await everyCall(PHONE)).toEqual([403, 403, 403, 403]);
  expect(settings().backup?.repository).toBeUndefined();
  expect(existsSync(SECRETS.backupKey)).toBe(false);
});

test("backup-routes-key: a lost answer is told again, the same; once saved, never", async () => {
  const offered = z
    .record(z.string(), z.unknown())
    .parse(await (await call(PHONE, "/backup")).json());
  expect(offered).toEqual({
    isKeyUnsaved: false,
    folders: [{ free: "80 GB free", name: "iCloud Drive", path: folder }],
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
  // Its key still waits: this folder alone is offered, for the same key again.
  expect((await readBackupStep(settings(), new Date())).state).toBe("needed");
  const ack = "/backup/key-saved";
  const keyId = createHash("sha256").update(key).digest("hex").slice(0, 16);
  expect((await call(PHONE, ack, {})).status).toBe(400);
  expect((await call(PHONE, ack, { keyId: "0000000000000000" })).status).toBe(
    409
  );
  expect(await (await call(PHONE, "/backup")).json()).toEqual({
    ...offered,
    isKeyUnsaved: true,
  });
  expect((await call(PHONE, ack, { keyId })).status).toBe(200);
  // Said twice (the phone by itself, then his tap) is still yes.
  expect((await call(PHONE, ack, { keyId })).status).toBe(200);
  expect(await (await call(PHONE, "/backup")).json()).toEqual({
    folders: [],
    isKeyUnsaved: false,
  });
  const again = await call(PHONE, START, { folder });
  expect(again.status).toBe(409);
  expect(await again.text()).not.toContain(key);
  // Kept as his tap, without the key.
  const changes = readFileSync(OWNER_CHANGES, "utf8");
  expect(changes).toContain("his tap in his app");
  expect(changes).not.toContain(key);
});

test("backup-routes-key-before-backup: a key made before any backup changes nothing the phone or setup shows, and becomes the backup's", async () => {
  const key = "made-up-recovery-key";
  writeFileSync(SECRETS.backupKey, key);
  writeFileSync(KEY_UNSAVED, "");
  expect(await (await call(PHONE, "/backup")).json()).toEqual({
    folders: [{ free: "80 GB free", name: "iCloud Drive", path: folder }],
    // Else both phones would say "Save recovery key" over a button that starts a backup.
    isKeyUnsaved: false,
  });
  expect(isRecoveryKeyUnconfirmed()).toBe(true);
  // Starting it really starts it, with the key that was there.
  const started = await call(PHONE, START, { folder });
  expect(await started.json()).toEqual({ key });
  expect(settings().backup?.repository).toBe(
    join(folder, "Life backup", "restic")
  );
  expect(readFileSync(SECRETS.backupKey, "utf8")).toBe(key);
  expect(isBackupKeyUnsaved()).toBe(true);
});

test("backup-routes-key-unreadable: a key that can't be read stops the start, and is neither replaced nor marked", async () => {
  // A folder in its place can't be read on any system, whoever runs the tests.
  mkdirSync(SECRETS.backupKey);
  try {
    expect((await call(PHONE, START, { folder })).status).toBe(409);
    expect(existsSync(SECRETS.backupKey)).toBe(true);
    expect(existsSync(KEY_UNSAVED)).toBe(false);
    expect(settings().backup?.repository).toBeUndefined();
  } finally {
    rmSync(SECRETS.backupKey, { force: true, recursive: true });
  }
});

test("recovery-key: each newly paired phone is told it until that phone confirms; an older pairing, another app or an unknown one never", async () => {
  const previous = readOAuthState();
  const key = "made-up-recovery-key";
  const keyIdOf = (k: string) =>
    createHash("sha256").update(k).digest("hex").slice(0, 16);
  const ask = async (clientId: string) =>
    z
      .object({ key: z.string().nullable() })
      .parse(await (await call(PHONE, "/recovery-key", {}, clientId)).json());
  const confirm = async (clientId: string, k = key) =>
    (await call(PHONE, "/backup/key-saved", { keyId: keyIdOf(k) }, clientId))
      .status;
  const app = { name: "Made-up", redirects: [] };
  try {
    updateOAuthState((s) => ({
      ...s,
      clients: {
        a: { ...app, awaitsRecoveryKey: true, phone: true },
        b: { ...app, awaitsRecoveryKey: true, phone: true },
        older: { ...app, phone: true },
        other: { ...app, awaitsRecoveryKey: true },
        plain: app,
      },
    }));
    expect(await ask("a")).toEqual({ key: null });
    writeFileSync(SECRETS.backupKey, key);
    writeFileSync(KEY_UNSAVED, "");
    expect(await ask("a")).toEqual({ key });
    expect(await ask("a")).toEqual({ key });
    for (const id of ["older", "other", "plain", "never-paired"]) {
      expect(await ask(id)).toEqual({ key: null });
    }
    // Another key's id ends nothing.
    expect(await confirm("a", "another")).toBe(409);
    expect(await ask("a")).toEqual({ key });
    expect(await confirm("a")).toBe(200);
    expect(existsSync(KEY_UNSAVED)).toBe(false);
    expect(await ask("a")).toEqual({ key: null });
    // The second phone still gets it, and can end its own turn though the computer's mark is gone.
    expect(await ask("b")).toEqual({ key });
    expect(await confirm("b")).toBe(200);
    expect(await ask("b")).toEqual({ key: null });
    expect(await confirm("b")).toBe(200);
    // Another key on this computer needs a new pairing.
    writeFileSync(SECRETS.backupKey, "made-up-newer-key");
    expect(await ask("a")).toEqual({ key: null });
    expect(await confirm("a")).toBe(409);
  } finally {
    updateOAuthState(() => previous);
  }
});

test("backup-routes-key-empty: an empty key file refuses start without replacing or marking it", async () => {
  writeFileSync(SECRETS.backupKey, "\n");
  expect((await call(PHONE, START, { folder })).status).toBe(409);
  expect(readFileSync(SECRETS.backupKey, "utf8")).toBe("\n");
  expect(existsSync(KEY_UNSAVED)).toBe(false);
  expect(settings().backup?.repository).toBeUndefined();
});

test("backup-routes refuses confirmation of an empty or missing key", async () => {
  expect((await call(PHONE, START, { folder })).status).toBe(200);
  const empty = {
    keyId: createHash("sha256").update("").digest("hex").slice(0, 16),
  };
  writeFileSync(SECRETS.backupKey, "");
  expect((await call(PHONE, "/backup/key-saved", empty)).status).toBe(409);
  rmSync(SECRETS.backupKey);
  expect((await call(PHONE, "/backup/key-saved", empty)).status).toBe(409);
});

test("backup-routes-old-backup: a folder that holds an older Life backup is never offered, nor started in", async () => {
  mkdirSync(join(folder, "Life backup", "restic"), { recursive: true });
  expect(await (await call(PHONE, "/backup")).json()).toEqual({
    folders: [],
    isKeyUnsaved: false,
  });
  expect((await call(PHONE, START, { folder })).status).toBe(409);
  expect(settings().backup?.repository).toBeUndefined();
});

test("backup-routes-folder: only a cloud folder this computer offers", async () => {
  const refused = await call(PHONE, START, { folder: tmpdir() });
  expect(refused.status).toBe(409);
  expect(await refused.text()).toBe(
    "Life can’t put a backup in that folder anymore. Try again."
  );
  expect((await call(PHONE, START, {})).status).toBe(400);
  expect(settings().backup?.repository).toBeUndefined();
});
