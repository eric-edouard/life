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
import { hasPairedPhone } from "../connector/oauth-store";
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

const ENCRYPT = {
  ask: "Encrypt Life’s files",
  title: "Encrypt Life’s files",
  question: "Encrypt Life’s files?",
  context:
    "Life’s files on this computer can be read by anyone who copies them.\n\nApprove once with your computer’s password. Life stops while it encrypts.",
  label: "Encrypt",
};
/** A Mac encrypted from its first launch: nothing to move, and nothing stops. */
const STOP_ASKING = {
  ask: "Stop your Mac asking for a password",
  title: "Stop your Mac asking for a password",
  question: "Stop your Mac asking for a password?",
  context:
    "Life’s files are encrypted. After a restart, your Mac may show a window asking for a password to open them. You can close it: Life opens them by itself.\n\nApprove once with your computer’s password, and it stops asking.",
  label: "Stop asking",
};

// The watcher's one offer of each. Only the request log remembers it, including a declined or expired offer.
export async function offerEncryption(
  read: () => {
    state: string;
    asksAtRestart?: boolean;
    canEncrypt?: boolean;
  } = readEncryption,
  hasRoom: () => Promise<boolean> = hasRoomToEncrypt,
  // Only the phone can approve it.
  hasPhone: () => boolean = hasPairedPhone
) {
  const status = read();
  const isOn = status.state === "on";
  const asks = isOn && status.asksAtRestart === true;
  const { label, ...words } = asks ? STOP_ASKING : ENCRYPT;
  const offers = [...readAll().values()].filter(
    (card) =>
      card.asker === LIFE_ASKER &&
      card.options.some((option) => option.id === "open_encryption")
  );
  const isThis = (card: { question?: string }) =>
    card.question === words.question;
  const settled = offers.filter(
    (card) => isOn && !(asks && isThis(card)) && !card.withdrawn && !card.answer
  );
  if (settled.length > 0)
    await withdrawRequestsByLife(
      settled.map((card) => card.id),
      "Life’s files are encrypted."
    );
  if (offers.some(isThis)) return;
  // Never an offer his computer has no room to carry out.
  if (asks ? !hasPhone() : status.canEncrypt !== true || !(await hasRoom()))
    return;
  const now = clock();
  await submitOwnerRequest(
    LIFE_ASKER,
    {
      ...words,
      deadline: new Date(now.getTime() + 30 * DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "open_encryption", label },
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
