import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { chatRefOf } from "../../../memory/refs/refs";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { fakeMessaging } from "../../../test-data/messaging-fake";
import {
  AGENT,
  AT,
  callTool,
  HIS_APP,
  set,
  toolAnswerOf,
  useMessagingToolsSetup as setupMessagingTools,
} from "../../../test-data/messaging-tools-test-harness";
import { PHONE_RECONNECT_REFUSAL } from "../../messaging/network-sign-in";
import { notHis } from "../mcp-tool";

const ToolReply = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean().optional(),
});

const ChatPageOpen = z.looseObject({
  chat: z.looseObject({ open: z.unknown() }),
});

setupMessagingTools();

describe("reconnect_messaging_network auth", () => {
  test("refuses agents and non-phone owner apps through mcp", async (): Promise<void> => {
    const agent = ToolReply.parse(
      await callTool(
        "reconnect_messaging_network",
        { network: "whatsapp" },
        AGENT
      )
    );
    expect(agent.isError).toBe(true);
    expect(agent.content[0]?.text).toBe(notHis().message);

    const nonPhone = ToolReply.parse(
      await callTool(
        "reconnect_messaging_network",
        { network: "whatsapp" },
        HIS_APP
      )
    );
    expect(nonPhone.isError).toBe(true);
    expect(nonPhone.content[0]?.text).toBe(PHONE_RECONNECT_REFUSAL);
  });
});

test("chat-open-link-https-wire: a read page carries the exact HTTPS link and its app fallback", async () => {
  const chat = "123";
  const instagram = fakeMessaging([{ chat, members: ["@ben"] }]);
  instagram.add(chat, { at: AT, id: "instagram:123/1", text: "Lunch?" });
  set.sources([
    {
      appOpenUrl: "instagram://direct-inbox",
      chatOpenOf: () => "https://www.instagram.com/direct/t/123/",
      label: "Instagram",
      messaging: instagram.reads,
      name: "instagram",
    },
  ]);
  const page = ChatPageOpen.parse(
    await toolAnswerOf("read_messaging_chat_page", {
      chat: chatRefOf("instagram", chat),
    })
  );
  expect(page.chat.open).toEqual({
    fallback: "instagram://direct-inbox",
    label: "Open in Instagram",
    url: "https://www.instagram.com/direct/t/123/",
  });
  expectWire("read_messaging_chat_page_https_open", page);
});
