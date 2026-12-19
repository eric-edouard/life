import { expect, test } from "bun:test";
import { statSync } from "node:fs";

import { CHAT_LEASES } from "../../core/paths";
import { readChatLeases, takeChatLease } from "./chat-leases";

test("chat-lease-renewal: writes only when new or at most thirty seconds remain", () => {
  const ref = "chat:imessage|test";
  takeChatLease(ref, 100_000);
  const first = statSync(CHAT_LEASES).mtimeMs;
  takeChatLease(ref, 110_000);
  expect(statSync(CHAT_LEASES).mtimeMs).toBe(first);
  expect(readChatLeases()[ref]).toBe(160_000);
  takeChatLease(ref, 130_000);
  expect(readChatLeases()[ref]).toBe(190_000);
});
