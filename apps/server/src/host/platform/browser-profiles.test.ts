import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowserProfileStore } from "./browser-profiles";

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

    // Re-enrolling same (origin, account) returns the same active profile.
    const aAgain = await store.enroll(
      "https://billing.example.test:443/",
      "alex@example.test"
    );
    expect(aAgain.id).toBe(a.id);

    let revokedCallbackCalled = false;
    const lease = await store.acquireLease(a.id, () => {
      revokedCallbackCalled = true;
    });
    expect(existsSync(lease.dir)).toBe(true);
    await writeFile(join(lease.dir, "cookies.db"), "synthetic-cookie");

    // Concurrent lease on same profile is refused.
    await expect(store.acquireLease(a.id)).rejects.toThrow("already using");

    // Different account on same origin can still lease independently.
    const leaseB = await store.acquireLease(b.id);
    await leaseB.release();

    // Revoking stops the active session, deletes the folder, and drops the registry entry.
    const result = await store.revoke(a.id);
    expect(result).toEqual({ deleted: true, pending: false });
    expect(revokedCallbackCalled).toBe(true);
    expect(existsSync(lease.dir)).toBe(false);
    expect(
      await store.findActive(
        "https://billing.example.test",
        "alex@example.test"
      )
    ).toBeUndefined();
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
