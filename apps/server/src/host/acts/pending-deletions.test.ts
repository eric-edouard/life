import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isPendingDeletion,
  PENDING_DELETION_TTL_MS,
  pendingDeletionAskOf,
  settlePendingDeletion,
} from "./pending-deletions";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pending-deletions-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { force: true, recursive: true });
  }
});

describe("pendingDeletionAskOf", () => {
  test("never includes said or raw cut phrases in the request card context", () => {
    const secretSaid = "Delete the secret phrase about Project Falcon";
    const secretCut = "Project Falcon confidential budget";
    const ask = pendingDeletionAskOf(
      {
        confirm: "deadbeef1234",
        cuts: [{ cut: secretCut, ref: "msg:imessage|chat-1:1" }],
        refs: ["obs_000000000001"],
        said: secretSaid,
      },
      { counts: { observations: 1 } },
      new Date("2026-12-29T10:00:00Z")
    );
    const serialized = JSON.stringify(ask);
    expect(serialized).not.toContain(secretSaid);
    expect(serialized).not.toContain(secretCut);
    expect(serialized).not.toContain("Project Falcon");
    expect(ask.title).toBe("Delete from memory");
    expect(ask.options.map((o) => o.id)).toEqual(["allow", "deny"]);
  });
});

describe("pending-deletions persistence, permissions, expiry and settle", () => {
  test("enforces 0600 permissions, prunes expired entries, and settles strictly once on deny", async () => {
    const dir = tempDir();
    const t0 = new Date("2026-12-29T10:00:00Z");
    const file = join(dir, "pending-deletions.json");
    const { writePrivate } = await import("../../core/secret");
    writePrivate(
      file,
      `${JSON.stringify({
        dec_expired00001: {
          expiresAt: new Date(t0.getTime() - 1000).toISOString(),
          request: {
            confirm: "1111111111111111",
            refs: ["obs_000000000001"],
            said: "delete expired",
          },
          requestedAt: new Date(
            t0.getTime() - PENDING_DELETION_TTL_MS - 1000
          ).toISOString(),
        },
        dec_live00000001: {
          expiresAt: new Date(
            t0.getTime() + PENDING_DELETION_TTL_MS
          ).toISOString(),
          request: {
            confirm: "2222222222222222",
            refs: ["obs_000000000002"],
            said: "delete live",
          },
          requestedAt: t0.toISOString(),
        },
      })}\n`
    );

    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(isPendingDeletion("dec_expired00001", dir, t0.getTime())).toBe(
      false
    );
    expect(isPendingDeletion("dec_live00000001", dir, t0.getTime())).toBe(true);

    // Expired entry settles to null and is pruned.
    const expiredResult = await settlePendingDeletion(
      "dec_expired00001",
      ["allow"],
      dir,
      t0.getTime()
    );
    expect(expiredResult).toBeNull();

    // Denying live entry settles with deleted: false and removes it strictly once.
    const denyResult = await settlePendingDeletion(
      "dec_live00000001",
      ["deny"],
      dir,
      t0.getTime()
    );
    expect(denyResult).toEqual({ deleted: false });
    expect(isPendingDeletion("dec_live00000001", dir, t0.getTime())).toBe(
      false
    );

    // Second attempt is a no-op.
    const repeat = await settlePendingDeletion(
      "dec_live00000001",
      ["allow"],
      dir,
      t0.getTime()
    );
    expect(repeat).toBeNull();
  });
});
