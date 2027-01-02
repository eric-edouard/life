import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "../../core/hash";
import { MACHINE_DIR } from "../../core/platform";
import {
  beforeCodeRestore,
  mergeCodeSaves,
  replaceVaultItems,
  codeSavesPath,
  readCodeSaves,
} from "../backups/code-saves";
import { clearMoveGate, writeMoveGate } from "../backups/move-lease";
import { admittedPort } from "./auth";
import { codeSaveRoutes } from "./code-save-routes";

const vault = "a".repeat(64);
const save = {
  id: "b".repeat(32),
  sealed: Buffer.alloc(64, 7).toString("base64"),
};
const app = admittedPort(codeSaveRoutes(), (token) =>
  Promise.resolve(
    !token || token === "revoked"
      ? { refusal: "invalid" as const, why: "unknown" }
      : {
          clientId: "x",
          scopes: [],
          extra:
            token === "agent"
              ? { agent: "worker" }
              : token === "mixed"
                ? { phone: true, macApp: true }
                : { [token]: true },
        }
  )
);
const call = (token: string, body?: unknown, path = "/code-saves") =>
  app.request(path, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(body === undefined
      ? {}
      : { method: "POST", body: JSON.stringify(body) }),
  });
afterEach(() => {
  rmSync(codeSavesPath(), { force: true });
  rmSync(codeSavesPath(undefined, "items"), { force: true });
  clearMoveGate("preparing", MACHINE_DIR);
});

test("only owner apps can read or change sealed copies", async () => {
  for (const token of ["", "revoked", "agent", "mixed", "satellite", "other"]) {
    for (const body of [undefined, { vault, save }]) {
      expect([401, 403]).toContain((await call(token, body)).status);
    }
  }
  expect(await (await call("macApp")).json()).toBeNull();
  for (const bad of [
    { vault, save, owner: true },
    { vault, save: { ...save, sealed: "invalid" } },
    { vault },
    { vault, remove: save.id, save },
  ]) {
    expect((await call("phone", bad)).status).toBe(400);
  }
  expect(
    (await call("phone", { vault, save, other: "a".repeat(100000) })).status
  ).toBe(413);
  expect(readCodeSaves()).toBeNull();
  for (const token of ["phone", "macApp"])
    expect((await call(token, { vault, save })).status).toBe(200);
  const response = await call("phone");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    vault,
    records: [save],
    deleted: [],
  });
  const wrong = "f".repeat(64);
  expect((await call("phone", { vault: wrong, remove: save.id })).status).toBe(
    409
  );
  expect(
    (
      await call("phone", {
        vault,
        save: { ...save, sealed: Buffer.alloc(32).toString("base64") },
      })
    ).status
  ).toBe(409);
  const replacement = { ...save, id: "c".repeat(32) };
  for (const token of ["macApp", "phone"])
    expect(
      (await call(token, { vault, save: replacement, remove: save.id })).status
    ).toBe(200);
  expect(
    (
      await call("phone", {
        vault,
        save: { ...save, id: "d".repeat(32) },
        remove: save.id,
      })
    ).status
  ).toBe(409);
  expect((await call("phone", { vault, save })).status).toBe(409);
  for (const token of ["phone", "macApp"])
    expect((await call(token, { vault, remove: replacement.id })).status).toBe(
      200
    );
  expect((await call("phone", { vault: wrong, save })).status).toBe(409);
  expect(readCodeSaves()).toEqual({
    vault,
    records: [],
    deleted: [save.id, replacement.id],
  });
});

test("a long Move and unreadable state never accept saves", async () => {
  writeMoveGate("preparing", MACHINE_DIR, {
    pid: process.pid,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  expect((await call("phone", { vault, save })).status).toBe(409);
  clearMoveGate("preparing", MACHINE_DIR);
  expect((await call("phone", { vault, save })).status).toBe(200);
  writeFileSync(codeSavesPath(), "broken");
  expect((await call("phone")).status).toBe(503);
  expect((await call("phone", { vault, save })).status).toBe(409);
  expect(readFileSync(codeSavesPath(), "utf8")).toBe("broken");
});

test("cancel cannot erase a committed replacement or be overtaken by a delayed save", async () => {
  const replacement = { ...save, id: "c".repeat(32) };
  const cancel = { vault, remove: replacement.id, unlessCommitted: true };
  expect((await call("phone", { vault, save })).status).toBe(200);
  expect(
    (await call("phone", { vault, save: replacement, remove: save.id })).status
  ).toBe(200);
  expect((await call("phone", cancel)).status).toBe(409);
  expect(readCodeSaves()?.records).toEqual([replacement]);
  const late = { ...save, id: "d".repeat(32) };
  expect((await call("phone", { ...cancel, remove: late.id })).status).toBe(
    200
  );
  expect(
    (await call("phone", { vault, save: late, remove: replacement.id })).status
  ).toBe(409);
  expect(readCodeSaves()?.records).toEqual([replacement]);
});

const replace = (expected: unknown, replacement: unknown, token = "phone") =>
  call(token, { expected, replacement }, "/vault/items/replace");
const first = { vault, records: [save], deleted: [] };

test("only owner apps can replace the exact Vault snapshot, including rotation and reset", async () => {
  for (const token of ["agent", "satellite", "mixed", "revoked", "", "other"]) {
    expect([401, 403]).toContain(
      (await call(token, undefined, "/vault/items")).status
    );
    expect([401, 403]).toContain((await replace(null, first, token)).status);
  }
  expect(
    (await call("phone", { vault, save, create: true }, "/vault/items")).ok
  ).toBeFalse();
  expect((await replace(undefined, first)).status).toBe(400);
  expect((await replace(null, first)).status).toBe(200);
  expect((await replace(null, first)).status).toBe(409);
  expect(readCodeSaves()).toBeNull();
  const next = { ...first, vault: "c".repeat(64), records: [] };
  expect((await replace(first, { ...next, deleted: [save.id] })).status).toBe(
    400
  );
  expect((await replace({ ...first, records: [] }, next)).status).toBe(409);
  expect((await replace(first, next, "macApp")).status).toBe(200);
  expect((await replace(first, first)).status).toBe(409);
  expect(await (await call("phone", undefined, "/vault/items")).json()).toEqual(
    next
  );
});

test("Vault replacement refuses Move, corrupted state and oversized writes without losing the prior copy", async () => {
  writeMoveGate("preparing", MACHINE_DIR, {
    pid: process.pid,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  expect((await replace(null, first)).status).toBe(409);
  clearMoveGate("preparing", MACHINE_DIR);
  const sealed = Buffer.alloc(65536, 1).toString("base64");
  const records = Array.from({ length: 96 }, (_, i) => ({
    id: i.toString(16).padStart(32, "0"),
    sealed,
  }));
  const full = { ...first, records: records.slice(1) };
  expect((await replace(null, full)).status).toBe(200);
  expect((await replace(full, { ...first, records })).status).toBe(413);
  expect(
    (await replace(full, { ...first, records: records.slice(2) })).status
  ).toBe(200);
  const file = codeSavesPath(undefined, "items");
  writeFileSync(file, "broken");
  expect((await replace(null, first)).status).toBe(409);
  expect(readFileSync(file, "utf8")).toBe("broken");
});

test("parked and interrupted restores never union a pre-deletion Vault with a compacted one", () => {
  const root = mkdtempSync(join(tmpdir(), "vault-restore-"));
  try {
    const local = join(root, "state");
    const incoming = join(root, "incoming");
    const compacted = { ...first, records: [] };
    for (const folder of [local, join(incoming, "state")]) {
      replaceVaultItems({ expected: null, replacement: compacted }, folder);
    }
    expect(beforeCodeRestore(local, incoming, true, "items")).toEqual(
      compacted
    );
    replaceVaultItems(
      { expected: null, replacement: first },
      join(root, ".importing-old")
    );
    for (const parked of [true, false]) {
      expect(() => beforeCodeRestore(local, incoming, parked, "items")).toThrow(
        "Keep this folder"
      );
    }
    expect(() => mergeCodeSaves(local, first, "items")).toThrow();
    expect(readCodeSaves(local, "items")).toEqual(compacted);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parked return skips unchanged local Vault items matching parkedItemsSha256 while failing closed on divergence, corruption, or .importing leftovers", () => {
  const root = mkdtempSync(join(tmpdir(), "vault-parked-hash-"));
  try {
    const local = join(root, "state");
    const incoming = join(root, "incoming");
    const v1 = first;
    const v2 = {
      ...first,
      records: [save, { ...save, id: "d".repeat(32) }],
    };
    replaceVaultItems({ expected: null, replacement: v1 }, local);
    replaceVaultItems(
      { expected: null, replacement: v2 },
      join(incoming, "state")
    );
    const v1Sha = sha256Hex(readFileSync(codeSavesPath(local, "items")));

    // Parked return with unchanged local V1 allows incoming V2 (or absent snapshot) to replace it atomically.
    expect(beforeCodeRestore(local, incoming, true, "items", v1Sha)).toBeNull();
    // Fresh/non-parked restore still fails closed even if hash is provided.
    expect(() =>
      beforeCodeRestore(local, incoming, false, "items", v1Sha)
    ).toThrow("Keep this folder");
    // Unbacked-up local divergence (hash mismatch) fails closed.
    expect(() =>
      beforeCodeRestore(local, incoming, true, "items", "0".repeat(64))
    ).toThrow("Keep this folder");
    // Corrupt local items.json fails closed even if its raw bytes hash matches.
    const corrupt = join(root, "corrupt-state");
    replaceVaultItems({ expected: null, replacement: v1 }, corrupt);
    writeFileSync(codeSavesPath(corrupt, "items"), "broken");
    expect(() =>
      beforeCodeRestore(
        corrupt,
        incoming,
        true,
        "items",
        sha256Hex(Buffer.from("broken"))
      )
    ).toThrow("Keep this folder");
    // Crash leftover in .importing-* is NEVER skipped even when its bytes match parkedItemsSha256.
    replaceVaultItems(
      { expected: null, replacement: v1 },
      join(root, ".importing-crash")
    );
    expect(() =>
      beforeCodeRestore(local, incoming, true, "items", v1Sha)
    ).toThrow("Keep this folder");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
