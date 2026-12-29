import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writePrivate } from "../../core/secret";
import { readCorrections } from "../../memory/corrections/corrections";
import type { DeletionThreadReads } from "../../memory/delete-from-memory";
import {
  isPendingDeletion,
  PENDING_DELETION_TTL_MS,
  pendingDeletionAskOf,
  refuseChangedPendingDeletion,
  settlePendingDeletion,
} from "./pending-deletions";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pending-deletions-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (let dir = dirs.pop(); dir !== undefined; dir = dirs.pop()) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("pendingDeletionAskOf", () => {
  test("never includes said or raw cut phrases in the request card context", () => {
    const secretSaid = "Delete the secret phrase about Project Falcon";
    const secretCut = "Project Falcon confidential budget";
    const ask = pendingDeletionAskOf(
      {
        confirm: "deadbeef12345678",
        cuts: [{ quote: secretCut, ref: "msg:imessage|chat-1:1" }],
        refs: ["obs_000000000001"],
        said: secretSaid,
      },
      ["This also withdraws 2 cards."],
      new Date("2026-12-29T10:00:00Z")
    );
    const serialized = JSON.stringify(ask);
    expect(serialized).not.toContain(secretSaid);
    expect(serialized).not.toContain(secretCut);
    expect(serialized).not.toContain("Project Falcon");
    // What it does to his cards is said before he taps Delete.
    expect(ask.context.split("\n")).toContain("This also withdraws 2 cards.");
    expect(ask.title).toBe("Delete from memory");
    expect(ask.options.map((o) => o.id)).toEqual(["allow", "deny"]);
  });
});

describe("a deletion that changed since he was asked", () => {
  const ID = "dec_live00000001";
  const pending = () => {
    const dir = tempDir();
    writePrivate(
      join(dir, "pending-deletions.json"),
      `${JSON.stringify({
        [ID]: {
          expiresAt: new Date(Date.now() + PENDING_DELETION_TTL_MS),
          request: {
            confirm: "2222222222222222",
            refs: ["thread:7"],
            said: "x",
          },
          requestedAt: new Date(),
        },
      })}\n`
    );
    return dir;
  };
  const thread: DeletionThreadReads = {
    entryWords: () => "a made-up line",
    holding: () => [],
    reminderWords: () => undefined,
    saidAloud: () => false,
  };
  const deleted = () => readCorrections().length;

  test("his Delete is refused before it is written as his answer, the card still pending; Keep is not", async () => {
    const dir = pending();
    const before = deleted();
    await expect(
      refuseChangedPendingDeletion(ID, ["allow"], dir, Date.now(), thread)
    ).rejects.toThrow("nothing was deleted");
    expect(isPendingDeletion(ID, dir)).toBe(true);
    await refuseChangedPendingDeletion(ID, ["deny"], dir, Date.now(), thread);
    expect(deleted()).toBe(before);
  });

  test("one that changes in between deletes nothing and says so, never `deleted: true`", async () => {
    const dir = pending();
    const before = deleted();
    await expect(
      settlePendingDeletion(ID, ["allow"], dir, Date.now(), thread)
    ).rejects.toThrow("nothing was deleted");
    expect(deleted()).toBe(before);
  });
});

describe("pending-deletions persistence, permissions, expiry and settle", () => {
  test("enforces 0600 permissions, refuses missing or expired entries, and settles strictly once on deny", async () => {
    const dir = tempDir();
    const t0 = new Date("2026-12-29T10:00:00Z");
    const file = join(dir, "pending-deletions.json");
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

    expect(statSync(file).mode % 0o1000).toBe(0o600);
    expect(isPendingDeletion("dec_missing00001", dir, t0.getTime())).toBe(
      false
    );
    expect(isPendingDeletion("dec_expired00001", dir, t0.getTime())).toBe(
      false
    );
    expect(isPendingDeletion("dec_live00000001", dir, t0.getTime())).toBe(true);

    // Missing entry refuses deletion (returns null).
    expect(
      await settlePendingDeletion(
        "dec_missing00001",
        ["allow"],
        dir,
        t0.getTime()
      )
    ).toBeNull();

    // Expired entry refuses deletion (returns null) and is pruned.
    expect(
      await settlePendingDeletion(
        "dec_expired00001",
        ["allow"],
        dir,
        t0.getTime()
      )
    ).toBeNull();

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

    // Second attempt is a no-op (refused).
    expect(
      await settlePendingDeletion(
        "dec_live00000001",
        ["allow"],
        dir,
        t0.getTime()
      )
    ).toBeNull();
  });
});
