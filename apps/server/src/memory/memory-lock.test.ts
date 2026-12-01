import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { held, releasePath, takeOwned } from "../core/lock";
import { LOCK, locked } from "./memory-lock";

test("locked takes over a zero-byte lock and never releases a replacement holder's lock", async () => {
  rmSync(LOCK, { force: true });
  try {
    writeFileSync(LOCK, "");
    let replacement: string | null = null;
    const ran = await locked(() => {
      rmSync(LOCK, { force: true });
      replacement = takeOwned(LOCK, "other-run");
      return Promise.resolve("ok");
    });
    expect(ran).toBe("ok");
    expect(replacement).not.toBeNull();
    expect(held(LOCK)).toMatchObject({
      note: "other-run",
      pid: String(process.pid),
    });
    expect(releasePath(LOCK, replacement ?? undefined)).toBe(true);
  } finally {
    rmSync(LOCK, { force: true });
  }
});
