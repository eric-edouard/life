import { expect, test } from "bun:test";

import { chatOpenLinkOf } from "./chat-list";

test('chat-open-link-exact-or-root: "Open in <app>" exactly when the link is its thread, "Open <app>" for its root, none without an app', () => {
  const d = {
    appOpenUrl: "whatsapp://",
    chatOpenOf: ({ chat }: { chat: string }) =>
      chat.startsWith("33") ? `whatsapp://send?phone=${chat}` : undefined,
    label: "WhatsApp",
  };
  const summary = (chat: string) => ({ chat, isGroup: false, members: [] });
  expect(chatOpenLinkOf(d, summary("33600000009"))).toEqual({
    label: "Open in WhatsApp",
    url: "whatsapp://send?phone=33600000009",
  });
  expect(chatOpenLinkOf(d, summary("1@lid"))).toEqual({
    label: "Open WhatsApp",
    url: "whatsapp://",
  });
  expect(chatOpenLinkOf({ label: "Mail" }, summary("x"))).toBeNull();
  expect(
    chatOpenLinkOf(
      {
        appOpenUrl: "instagram://",
        chatOpenOf: () => "https://www.instagram.com/direct/t/123/",
        label: "Instagram",
      },
      summary("thread")
    )
  ).toEqual({
    fallback: "instagram://",
    label: "Open in Instagram",
    url: "https://www.instagram.com/direct/t/123/",
  });
});
