import { expect, test } from "bun:test";

import { NO_DELETIONS } from "../../memory/corrections/deletions";
import {
  fakeMessaging,
  fakePeople,
  TAKES_ALL,
} from "../../test-data/messaging-fake";
import type { MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import { chatListReader } from "./chat-list";

test("network-reach-capability-refresh: shared takes refresh without a chat changing", async () => {
  let enabled = true;
  let requestsForOwner = "first";
  const messaging = fakeMessaging([{ chat: "room", members: [] }]);
  messaging.add("room", { at: "2026-12-10T12:00:00Z", id: "first" });
  const sources: MessagingSource[] = [
    {
      label: "Chat",
      messaging: messaging.reads,
      name: "whatsapp",
      send: {
        block: () => Promise.resolve(undefined),
        hasChatIndependentTakes: true,
        holds: (chats) => chats,
        limitMs: () => 0,
        markRead: () => Promise.resolve(),
        refusal: () => Promise.resolve(undefined),
        send: () => Promise.resolve([]),
        takes: () => ({ ...TAKES_ALL, readReceipts: enabled }),
      },
    },
  ];
  const list = chatListReader(
    chatFoldReader({
      cards: () => [],
      chatPictures: () => ({}),
      ownerRequestsStamp: () => requestsForOwner,
      deletions: () => NO_DELETIONS,
      fileTexts: () => new Map(),
      handlePictures: () => ({}),
      now: () => new Date("2026-12-10T12:01:00Z"),
      people: () => Promise.resolve(fakePeople({}, {})),
      peopleStamp: () => "same",
      sources: () => sources,
      sync: () => ({ moved: [], reach: new Map(), seq: 0 }),
    })
  );
  const before = await list({}, false);
  expect(
    "networkReach" in before && before.networkReach[0]?.takes.readReceipts
  ).toBe(true);
  enabled = false;
  requestsForOwner = "second";
  const after = await list({}, false);
  expect(
    "networkReach" in after && after.networkReach[0]?.takes.readReceipts
  ).toBe(false);
  expect(messaging.asked).toHaveLength(1);
});
