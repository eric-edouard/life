import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac } from "../../core/platform";
import { BrowserProfileStore, ProfileInUse } from "./browser-profiles";

test("BrowserProfileStore enrolls https origins, enforces single-writer leases, and revokes cleanly", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "life-profiles-test-"));
  try {
    const store = new BrowserProfileStore({ baseDir });

    await expect(
      store.enroll("http://insecure.example.test/", "alex@example.test")
    ).rejects.toThrow("https");

    const a = await store.enroll(
      "https://billing.example.test/login",
      "alex@example.test"
    );
    const b = await store.enroll(
      "https://billing.example.test/invoices",
      "sam@example.test"
    );
    expect(a.origin).toBe("https://billing.example.test");
    expect(a.id).not.toBe(b.id);
    // Opaque directory name never leaks origin or account.
    expect(a.id).not.toContain("billing");
    expect(a.id).not.toContain("alex");

    // Nothing is kept until its sign-in succeeded.
    expect(await store.list()).toEqual([]);
    expect(await store.activate(a.id)).toBe(true);
    expect(await store.activate(b.id)).toBe(true);

    let revokedCallbackCalled = false;
    const lease = await store.acquireLease(a.id, () => {
      revokedCallbackCalled = true;
    });
    expect(existsSync(lease.dir)).toBe(true);
    await writeFile(join(lease.dir, "cookies.db"), "synthetic-cookie");

    // Concurrent lease on same profile is refused.
    await expect(store.acquireLease(a.id)).rejects.toBeInstanceOf(ProfileInUse);

    // Different account on same origin can still lease independently.
    const leaseB = await store.acquireLease(b.id);
    await leaseB.release();

    // Revoking stops the active session, deletes the folder, and drops the registry entry.
    const result = await store.revoke(a.id);
    expect(result).toEqual({ deleted: true, pending: false });
    expect(revokedCallbackCalled).toBe(true);
    expect(existsSync(lease.dir)).toBe(false);
    expect((await store.list()).map((p) => p.id)).toEqual([b.id]);
    await expect(store.acquireLease(a.id)).rejects.toThrow("no longer active");
  } finally {
    await rm(baseDir, { force: true, recursive: true });
  }
});

test("BrowserProfileStore keeps revoking state on locked deletion failure and cleans up on sweep", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "life-profiles-retry-"));
  let failDelete = true;
  try {
    const store = new BrowserProfileStore({
      baseDir,
      removeDir: async (dir) => {
        if (failDelete) {
          throw new Error("EBUSY");
        }
        await rm(dir, { force: true, recursive: true });
      },
    });
    const profile = await store.enroll(
      "https://portal.example.test/",
      "alex@example.test"
    );
    const first = await store.revoke(profile.id);
    expect(first).toEqual({ deleted: false, pending: true });

    // New leases are immediately refused while deletion is pending.
    await expect(store.acquireLease(profile.id)).rejects.toThrow(
      "no longer active"
    );
    const listed = await store.list();
    expect(listed[0]?.state).toBe("revoking");

    // Once file lock clears, sweepPendingRevocations finishes removal.
    failDelete = false;
    expect(await store.sweepPendingRevocations()).toBe(1);
    expect(await store.list()).toEqual([]);
  } finally {
    await rm(baseDir, { force: true, recursive: true });
  }
});

test("a new sign-in to the same site and account takes the kept one's place only once it succeeded", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "life-profiles-again-"));
  try {
    const store = new BrowserProfileStore({ baseDir });
    const site = "https://portal.example.test/";
    const old = await store.enroll(site, "alex@example.test", "dec_old");
    const other = await store.enroll(site, "sam@example.test", "dec_other");
    await store.activate(old.id);
    await store.activate(other.id);
    const oldLease = await store.acquireLease(old.id);
    let isOldClosed = false;
    oldLease.setRevoker(() => {
      isOldClosed = true;
    });

    const again = await store.enroll(site, " ALEX@example.test ", "dec_new");
    expect((await store.list()).map((p) => p.id)).toEqual([old.id, other.id]);

    expect(await store.activate(again.id)).toBe(true);
    expect((await store.list()).map((p) => p.id)).toEqual([other.id, again.id]);
    expect(isOldClosed).toBe(true);
    expect(existsSync(store.profileDir(old.id))).toBe(false);
    expect((await store.readByCreatedRef("dec_new"))?.id).toBe(again.id);
    expect(await store.readByCreatedRef("dec_old")).toBeUndefined();

    // Signed out while its card was being answered: it stays signed out.
    await store.revoke(again.id);
    expect(await store.activate(again.id)).toBe(false);
  } finally {
    await rm(baseDir, { force: true, recursive: true });
  }
});

test.skipIf(!isMac)("Time Machine leaves kept sign-ins out", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "life-profiles-backup-"));
  try {
    await new BrowserProfileStore({ baseDir }).enroll(
      "https://portal.example.test/",
      "alex@example.test"
    );
    const seen = Bun.spawnSync(["/usr/bin/tmutil", "isexcluded", baseDir]);
    expect(seen.stdout.toString()).toContain("[Excluded]");
  } finally {
    await rm(baseDir, { force: true, recursive: true });
  }
});

test("a failed profile directory check never strands a lease", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "life-lease-"));
  try {
    const store = new BrowserProfileStore({ baseDir });
    const profile = await store.enroll("https://portal.example", "example");
    const path = store.profileDir(profile.id);
    await rm(path, { recursive: true });
    await writeFile(path, "not a directory");
    await expect(store.acquireLease(profile.id)).rejects.toThrow();
    await rm(path);
    const lease = await store.acquireLease(profile.id);
    await lease.release();
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
