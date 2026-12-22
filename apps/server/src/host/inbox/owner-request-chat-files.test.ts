import { expect, test } from "bun:test";

import {
  chatFileTokenOf,
  parseChatFileToken,
} from "../../core/chat-file-token";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { withRequestChatFiles } from "./owner-request-chat-files";

test("other-message-files-open: card reads mint sealed tokens for recent and quoted files without changing the stamped draft", () => {
  const key = "ab".repeat(32);
  const file = { kind: "photo", name: "picture.jpg" };
  const card = {
    draft: {
      channel: "imessage",
      chat: "+15550001111",
      onMessage: "imessage:parent",
      quoted: { file, sender: "Ana", text: "" },
      recent: [
        {
          at: "2026-12-09T12:00:00.000Z",
          file,
          id: "imessage:recent",
          sender: { kind: "person", name: "Ana", ref: "person:ana" },
        },
      ],
      text: "Yes",
      to: "Test Ana",
    },
  } satisfies Partial<RequestForOwner>;
  const checked: Partial<RequestForOwner> = card;
  const tokens: string[] = [];
  withRequestChatFiles(checked, (named) => {
    const token = chatFileTokenOf(named, key);
    tokens.push(token);
    return token;
  });
  expect(tokens.map((t) => parseChatFileToken(t, key))).toEqual([
    { c: "+15550001111", i: "imessage:recent", p: { file: 0 }, s: "imessage" },
    { c: "+15550001111", i: "imessage:parent", p: { file: 0 }, s: "imessage" },
  ]);
  expect(JSON.stringify(card)).not.toContain("cf_");
  expect(JSON.stringify(card)).not.toContain("path");
  tokens.length = 0;
  withRequestChatFiles(
    {
      draft: {
        ...card.draft,
        onMessage: undefined,
        recent: card.draft.recent.map(({ id: _, ...m }) => m),
      },
    },
    (named) => {
      tokens.push(named.i);
      return "token";
    }
  );
  expect(tokens).toEqual([]);
});

test("recent-file-uuid-name: withRequestChatFiles replaces already-stamped UUID filenames on read without mutating the stored card", () => {
  const uuidFile = {
    kind: "photo",
    name: "11111111-2222-4333-8444-555555555555.jpg",
    size: 164_000,
  };
  const card = {
    draft: {
      channel: "whatsapp",
      chat: "66600000001@s.whatsapp.net",
      onMessage: "whatsapp:66600000001@s.whatsapp.net/M1",
      quoted: { file: uuidFile, sender: "Test Kit", text: "" },
      recent: [
        {
          at: "2026-12-17T04:45:00.000Z",
          file: uuidFile,
          id: "whatsapp:66600000001@s.whatsapp.net/M1",
          sender: { kind: "person", name: "Test Kit", ref: "person:test-kit" },
        },
        {
          at: "2026-12-17T04:46:00.000Z",
          file: { kind: "pdf", name: "estimate.pdf", size: 42_000 },
          id: "whatsapp:66600000001@s.whatsapp.net/M2",
          sender: { kind: "person", name: "Test Kit", ref: "person:test-kit" },
        },
      ],
      text: "Thanks",
      to: "Test Kit",
    },
  } satisfies Partial<RequestForOwner>;
  const shown = withRequestChatFiles(card, () => "cf_test");
  expect(shown.draft?.quoted?.file).toMatchObject({
    kind: "photo",
    name: "Photo",
    size: 164_000,
    token: "cf_test",
  });
  expect(shown.draft?.recent?.[0]?.file).toMatchObject({
    kind: "photo",
    name: "Photo",
    size: 164_000,
    token: "cf_test",
  });
  expect(shown.draft?.recent?.[1]?.file).toMatchObject({
    kind: "pdf",
    name: "estimate.pdf",
    size: 42_000,
    token: "cf_test",
  });
  // Stored card stays untouched.
  expect(card.draft.recent[0]?.file.name).toBe(
    "11111111-2222-4333-8444-555555555555.jpg"
  );
});
