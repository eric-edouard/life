import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { CHAT_LEASES } from "../../core/paths";

// A chat's `watch` lease: his phone has its page open (`read_messaging_chat_page {watch: true}`, renewed every 45 s while in
// front). The gateway writes it, `chat-sync` reads it (iMessage typing). Lapsed leases are dropped at each write.

/** How long one `watch` lasts unless renewed. */
export const LEASE_MS = 60_000;

/** Each leased chat ref and when its lease lapses (ms), lapsed ones included. */
export const readChatLeases = (): Record<string, number> =>
  readJson<Record<string, number>>(CHAT_LEASES) ?? {};

/** Takes or renews chat `ref`'s lease from `now`, written whole without the lapsed ones. */
export function takeChatLease(ref: string, now = clock().getTime()) {
  const leases = readChatLeases();
  if ((leases[ref] ?? 0) - now > 30_000) {
    return;
  }
  const live = Object.entries(leases).filter(([, until]) => until > now);
  writeJson(CHAT_LEASES, {
    ...Object.fromEntries(live),
    [ref]: now + LEASE_MS,
  });
}
