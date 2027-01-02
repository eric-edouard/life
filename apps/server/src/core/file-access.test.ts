import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hasFullDiskAccessFor, readFullDiskAccessFor } from "./file-access";
import { readOnlyKept } from "./sqlite";

// Demo, 11 Dec 2026: with Full Disk Access off, a read of WhatsApp's or Messages' store threw on its stat or stopped
// the helper on macOS's prompt. A guarded store is asked about before any touch, and reads as absent.
describe("full disk access", (): void => {
  it("guarded-store-without-full-disk-access-reads-absent: a guarded folder and what is under it are refused only while the probe does not open", async (): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "life-file-access-"));
    const guarded = join(dir, "Messages");
    await mkdir(guarded);
    const probe = join(dir, "probe");
    const asked = (): boolean[] =>
      [
        guarded,
        join(guarded, "chat.db"),
        // A neighbour that only starts with its name, and anything elsewhere, is not guarded.
        join(dir, "MessagesBackup", "chat.db"),
        join(dir, "other.db"),
      ].map((path) => hasFullDiskAccessFor(path, [guarded], probe));
    // A missing probe blocks the store without claiming that permission was refused.
    expect(readFullDiskAccessFor(guarded, [guarded], probe)).toBeNull();
    expect(asked()).toStrictEqual([false, false, true, true]);
    // On: it opens.
    await writeFile(probe, "");
    expect(asked()).toStrictEqual([true, true, true, true]);
  });

  it("a store outside macOS's guarded folders is never held back: a test's made-up home reads whatever the runner's access", async (): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "life-file-access-"));
    const path = join(dir, "absent");
    expect(hasFullDiskAccessFor(path)).toBe(true);
    expect(readOnlyKept(path)).toBeUndefined();
  });
});
