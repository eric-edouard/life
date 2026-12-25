// Unlock from iPhone on a Mac (`host/http/unlock-session.ts`): reading whether the lock screen is up
// (`CGSSessionScreenIsLocked`, without root). macOS only.

import { exec } from "../../core/proc";

/** Whether the screen is locked now (`CGSSessionScreenIsLocked`, readable without root). */
export const isLockedOf = (ioreg: string | null) =>
  ioreg !== null && /CGSSessionScreenIsLocked["\s=]*(Yes|true|1)/.test(ioreg);

/** Whether the screen is locked now, or null when `ioreg` can't be read (never taken for unlocked). */
export const readIsLocked = async () => {
  const r = await exec(["/usr/sbin/ioreg", "-n", "Root", "-d1"], {
    timeout: 20_000,
  });
  return r.code === 0 ? isLockedOf(r.stdout) : null;
};

/** What Settings reads of this Mac for Unlock from iPhone: locked now, or null when unread. */
export async function readUnlock(readLocked = readIsLocked) {
  return {
    // Null when it can't be read: the phone takes neither locked nor open from that.
    isLocked: await readLocked(),
  };
}
