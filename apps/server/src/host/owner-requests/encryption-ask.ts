import { statfsSync } from "node:fs";

import { clock, DAY, MIN } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import {
  submitOwnerRequest,
  withdrawRequestsByLife,
} from "../../memory/needs-owner/submit-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readEncryption } from "../health/storage-encryption";
import { canUseMacStorage } from "../platform/mac-storage";

/** The bytes the move needs free, as last measured: `StorageConversion.prepare`'s rule, the size of Life's folder and 10 GiB. */
let needed = 0;

/** Whether the move has room. The folder is measured again only once the disk has what it last needed. */
async function hasRoomToEncrypt() {
  const disk = statfsSync(MACHINE_DIR);
  const free = disk.bavail * disk.bsize;
  if (free < needed) return false;
  // A file gone mid-walk fails `du`, which still prints its total.
  const { stdout } = await exec(["/usr/bin/du", "-skA", MACHINE_DIR], {
    timeout: 10 * MIN,
  });
  const size = Number.parseInt(stdout, 10) * 1024;
  if (Number.isNaN(size)) return false;
  needed = size + 10 * 1024 ** 3 + 1;
  return free >= needed;
}

// The watcher's one offer. Only the request log remembers it, including a declined or expired offer.
export async function offerEncryption(
  read: () => { state: string; canEncrypt?: boolean } = readEncryption,
  hasRoom: () => Promise<boolean> = hasRoomToEncrypt
) {
  const status = read();
  const previous = [...readAll().values()].find(
    (card) =>
      card.asker === LIFE_ASKER &&
      card.options.some((option) => option.id === "open_encryption")
  );
  if (previous) {
    if (!previous.withdrawn && !previous.answer && status.state === "on")
      await withdrawRequestsByLife(
        [previous.id],
        "Life’s files are encrypted."
      );
    return;
  }
  // Never an offer his computer has no room to carry out.
  if (status.canEncrypt !== true || !(await hasRoom())) return;
  const now = clock();
  await submitOwnerRequest(
    LIFE_ASKER,
    {
      ask: "Encrypt Life’s files",
      title: "Encrypt Life’s files",
      question: "Encrypt Life’s files?",
      context:
        "Life’s files on this computer can be read by anyone who copies them.\n\nApprove once with your computer’s password. Life stops while it encrypts.",
      deadline: new Date(now.getTime() + 30 * DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "open_encryption", label: "Encrypt" },
        { id: "decline", icon: "no", label: "Not now" },
      ],
      recommended: "open_encryption",
      push: "now",
    },
    now
  );
}

export async function checkEncryptionOffer() {
  if (canUseMacStorage()) await offerEncryption();
}
