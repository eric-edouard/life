import { clock, DAY } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import {
  submitOwnerRequest,
  withdrawRequestsByLife,
} from "../../memory/needs-owner/submit-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readEncryption } from "../health/storage-encryption";
import { canUseMacStorage } from "../platform/mac-storage";

// The watcher's one offer. Only the request log remembers it, including a declined or expired offer.
export async function offerEncryption(
  read: () => { state: string; canEncrypt?: boolean } = readEncryption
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
  if (status.canEncrypt !== true) return;
  const now = clock();
  await submitOwnerRequest(
    LIFE_ASKER,
    {
      ask: "Encrypt Life’s files",
      title: "Encrypt Life’s files",
      question: "Encrypt Life’s files?",
      context:
        "Life’s files on this computer can be read by anyone who copies them.\n\nYour computer asks once for its administrator. Life stops while it encrypts.",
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
