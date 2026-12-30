import { afterEach, expect, test } from "bun:test";
import { rmSync, readFileSync, writeFileSync } from "node:fs";

import { MACHINE_DIR } from "../../core/platform";
import { codeSavesPath, readCodeSaves } from "../backups/code-saves";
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
const call = (token: string, body?: unknown) =>
  app.request("/code-saves", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(body === undefined
      ? {}
      : { method: "POST", body: JSON.stringify(body) }),
  });
afterEach(() => {
  rmSync(codeSavesPath(), { force: true });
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
