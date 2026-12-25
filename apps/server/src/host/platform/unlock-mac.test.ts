import { expect, test } from "bun:test";

import { isLockedOf, readUnlock } from "./unlock-mac";

test("unlock-reads: the lock state from macOS' own words", () => {
  expect(isLockedOf('    "CGSSessionScreenIsLocked" = Yes\n')).toBe(true);
  expect(isLockedOf('    "CGSSessionOnConsoleKey" = Yes\n')).toBe(false);
  expect(isLockedOf(null)).toBe(false);
});

test("unlock-read-unread: a lock that can't be read is neither locked nor open", async () => {
  for (const locked of [null, true, false]) {
    const read = await readUnlock(() => Promise.resolve(locked));
    expect(read).toEqual({ isLocked: locked });
  }
});
