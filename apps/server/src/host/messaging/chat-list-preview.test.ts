import { describe, expect, it } from "bun:test";

import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { chatRefOf } from "../../memory/refs/refs";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import { chatFoldReader } from "./chat-fold";
import { chatListReader } from "./chat-list";

const BEN = "33600000001@s.whatsapp.net";
const BEN_IM = "+33600000001";
const PREVIEW_PREFIX_LEN = 118;
const PREVIEW_PREFIX = "a".repeat(PREVIEW_PREFIX_LEN);
const LONE_SURROGATE_JSON = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/u;

describe("chat-preview-surrogate-pair", () => {
  it("never splits a surrogate pair when clipping a preview", async () => {
    const wa = fakeMessaging([{ chat: BEN, members: [BEN_IM] }]);
    wa.add(BEN, {
      at: "2026-12-09T12:00:00.000Z",
      id: "b-surrogate",
      sender: BEN_IM,
      text: `${PREVIEW_PREFIX}𝒓 extra`,
    });
    const list = chatListReader(
      chatFoldReader({
        cards: () => [],
        chatPictures: () => ({}),
        ownerRequestsStamp: () => "d0",
        deletions: () => NO_DELETIONS,
        fileTexts: () => new Map(),
        handlePictures: () => ({}),
        now: () => new Date("2026-12-09T12:00:00.000Z"),
        people: () =>
          Promise.resolve(
            fakePeople(
              { [BEN_IM]: "person:ben" },
              { "person:ben": { name: "Ben" } }
            )
          ),
        peopleStamp: () => "p0",
        sources: () => [
          { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" },
        ],
        sync: () => ({
          moved: [],
          reach: new Map([["whatsapp", { state: "unknown" }]]),
          seq: 0,
        }),
      })
    );
    const answer = await list({}, true);
    const ben =
      "chats" in answer
        ? answer.chats.find((r) => r.ref === chatRefOf("whatsapp", BEN))
        : undefined;
    expect(ben?.last.preview).toBe(`${PREVIEW_PREFIX}…`);
    expect(ben?.last.preview.isWellFormed()).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(LONE_SURROGATE_JSON);
  });
});
