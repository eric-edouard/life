import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import type { Admitted } from "../http/auth";
import { signInRoutes } from "../http/sign-in-routes";
import { BrowserProfileStore } from "../platform/browser-profiles";
import {
  listRetainedSessions,
  revokeRetainedSession,
} from "./sign-in-by-his-word";

describe("D05 retained sign-in sessions", () => {
  test("listRetainedSessions and revokeRetainedSession expose opaque metadata and wipe the profile directory", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-sessions-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const record = await store.enroll(
        "https://portal.example.com/login",
        "alex@example.com",
        "req_1"
      );
      const lease = await store.acquireLease(record.id);
      await writeFile(join(lease.dir, "Cookies"), "synthetic-cookie-data");
      lease.release();

      const listed = await listRetainedSessions(store);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.origin).toBe("https://portal.example.com");
      expect(listed[0]?.account).toBe("alex@example.com");
      expect(listed[0]?.id).toMatch(/^prof_[0-9a-f]{24}$/u);
      expect(JSON.stringify(listed)).not.toContain(lease.dir);

      const outcome = await revokeRetainedSession(listed[0]?.id ?? "", store);
      expect(outcome).toBe("revoked");
      expect(existsSync(lease.dir)).toBe(false);
      expect(await listRetainedSessions(store)).toEqual([]);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("concurrent enroll calls serialize registry writes without losing records", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-concurrent-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const [a, b] = await Promise.all([
        store.enroll("https://alpha.example.com", "a@example.com", "req_a"),
        store.enroll("https://beta.example.com", "b@example.com", "req_b"),
      ]);
      const listed = await store.list();
      expect(listed.map((p) => p.id).toSorted()).toEqual(
        [a.id, b.id].toSorted()
      );
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("setRevoker closes a browser launched mid-lease and marks the lease revoked", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-revoker-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const record = await store.enroll(
        "https://portal.example.com",
        "alex@example.com",
        "req_live"
      );
      const lease = await store.acquireLease(record.id);
      let closed = false;
      lease.setRevoker(() => {
        closed = true;
      });
      expect(lease.isRevoked()).toBe(false);

      const result = await store.revoke(record.id);
      expect(result).toEqual({ deleted: true, pending: false });
      expect(closed).toBe(true);
      expect(lease.isRevoked()).toBe(true);
      expect(existsSync(lease.dir)).toBe(false);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("revoking before setRevoker (during launch) keeps record revoking until release cleans up", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-launch-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const record = await store.enroll(
        "https://portal.example.com",
        "alex@example.com",
        "req_launching",
        "pending"
      );
      const lease = await store.acquireLease(record.id);
      // Revoke happens BEFORE setRevoker (e.g. during publisher verification).
      const duringLaunch = await store.revoke(record.id);
      expect(duringLaunch).toEqual({ deleted: false, pending: true });
      expect(lease.isRevoked()).toBe(true);
      expect((await store.list()).map((p) => p.state)).toEqual(["revoking"]);

      // Once launcher aborts and calls release(), background revoke deletes the folder & record.
      lease.release();
      const swept = await store.sweepPendingRevocations();
      expect(swept).toBeGreaterThanOrEqual(0);
      expect(existsSync(lease.dir)).toBe(false);
      expect(await store.list()).toEqual([]);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("pending profile is hidden from list() until activated and swept if abandoned", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-pending-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const pending = await store.enroll(
        "https://portal.example.com",
        "alex@example.com",
        "req_code",
        "pending"
      );
      // Incomplete codeNeeded sign-in never appears in GET /sign-in/sessions.
      expect(await store.list()).toEqual([]);

      // Abandoned pending profile (e.g. restart mid-code) is cleaned up by sweepPendingRevocations().
      expect(await store.sweepPendingRevocations()).toBe(1);
      expect(existsSync(store.profileDir(pending.id))).toBe(false);

      // Completed sign-in activates the pending profile so it appears in list().
      const completed = await store.enroll(
        "https://portal.example.com",
        "alex@example.com",
        "req_ok",
        "pending"
      );
      expect(await store.activateByCreatedRef("req_ok")).toBe(1);
      expect((await store.list()).map((p) => p.id)).toEqual([completed.id]);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("revokeByCreatedRef wipes newly created retention even after a fresh store instance (restart)", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-undo-"));
    try {
      const store1 = new BrowserProfileStore({ baseDir });
      const record = await store1.enroll(
        "https://portal.example.com",
        "alex@example.com",
        "req_undo"
      );
      const dir = store1.profileDir(record.id);
      expect(existsSync(dir)).toBe(true);

      // Fresh store simulates gateway restart; Undo revokes by creating card ref.
      const store2 = new BrowserProfileStore({ baseDir });
      const count = await store2.revokeByCreatedRef("req_undo");
      expect(count).toBe(1);
      expect(existsSync(dir)).toBe(false);
      expect(await store2.list()).toEqual([]);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("GET /sign-in/sessions and POST /sign-in/sessions/revoke enforce owner-app auth and id validation", async () => {
    const app = new Hono<Admitted>();
    app.use("*", async (c, next) => {
      const kind = c.req.header("x-test-auth");
      c.set("auth", {
        clientId: "test",
        extra: kind === "phone" ? { phone: true } : { agent: "worker" },
        scopes: [],
        token: "tok",
      });
      await next();
    });
    app.route("/", signInRoutes());

    const forbiddenGet = await app.request("/sign-in/sessions", {
      headers: { "x-test-auth": "other" },
    });
    expect(forbiddenGet.status).toBe(403);

    const forbiddenRevoke = await app.request("/sign-in/sessions/revoke", {
      body: JSON.stringify({ id: "prof_0123456789abcdef01234567" }),
      headers: {
        "content-type": "application/json",
        "x-test-auth": "other",
      },
      method: "POST",
    });
    expect(forbiddenRevoke.status).toBe(403);

    const badId = await app.request("/sign-in/sessions/revoke", {
      body: JSON.stringify({ id: "../escape" }),
      headers: {
        "content-type": "application/json",
        "x-test-auth": "phone",
      },
      method: "POST",
    });
    expect(badId.status).toBe(400);
  });
});
