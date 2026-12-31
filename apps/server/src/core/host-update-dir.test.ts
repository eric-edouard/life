import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostUpdateDirOf } from "./host-update-dir";

test("an update's folder leaves Life's folder only once that one is encrypted, and only for the live state", () => {
  const root = mkdtempSync(join(tmpdir(), "life-host-update-"));
  try {
    const live = join(root, "Life", "state");
    const control = join(root, "Life Storage");
    mkdirSync(control);
    expect(hostUpdateDirOf(live, live, control)).toBe(
      join(live, "host-update")
    );

    writeFileSync(join(control, "volume.json"), "{}");
    expect(hostUpdateDirOf(live, live, control)).toBe(
      join(control, "host-update")
    );
    const checkout = join(root, "checkout", "state");
    expect(hostUpdateDirOf(checkout, live, control)).toBe(
      join(checkout, "host-update")
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
