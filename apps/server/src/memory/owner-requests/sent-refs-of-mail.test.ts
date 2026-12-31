import { expect, test } from "bun:test";

import { readSentRefsOf } from "./owner-request-after-answer";
import { OWNER_REQUESTS_VERSION } from "./submitted-request-events";

test("a mail Mail.app sent is found by its own Message-ID; one known by a row, or an unread Gmail id, is not", () => {
  const sent = (eventId: string) =>
    readSentRefsOf({
      draft: {
        channel: "mail",
        chat: "ana@example.com",
        to: "ana@example.com",
      },
      send: {
        at: "2026-12-31T18:00:00.000Z",
        eventId,
        id: "dec_000000000001",
        kind: "sent",
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    });
  expect(sent("mail:new@x")).toEqual({
    isTraced: true,
    refs: ["msg:mail|mail:new@x"],
  });
  expect(sent("mail:42").isTraced).toBe(false);
  expect(sent("18f0a1b2c3d4e5f6").isTraced).toBe(false);
});
