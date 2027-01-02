import "./only-in-tests";
import { afterAll, beforeAll } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cursorAt } from "../memory/asks/draft";
import type { SourceEvent } from "../records/source";
import { BRIDGES } from "../sources/matrix/matrix-homeserver";
import type { SendPath } from "../sources/shared/chat-contract";
import type { Descriptor } from "../sources/shared/contract";
import { TAKES_ALL } from "./messaging-fake";

// The made-up sources a card's draft is asked and sent through (draft-ask.test.ts, draft-send.test.ts).

const KIT_JID = /^\d+@s\.whatsapp\.net$/;
export const NOW = new Date("2026-11-18T09:00:00.000Z");
export const SINCE = cursorAt(NOW);
export const draftSourceLine = (
  chat: string,
  chatName: string
): SourceEvent => ({
  at: "2026-11-10T12:00:00.000Z",
  chat,
  chatName,
  fromMe: false,
  id: `${chat}:1`,
  sender: chatName,
  source: "telegram",
  text: "hi",
});

/** A made-up bridged source: Ana's two chats, one of them its bridge's room, and a group. */
export const source = (
  name: string,
  events: SourceEvent[],
  opens = false,
  refusal: SendPath["refusal"] = () => Promise.resolve(undefined),
  send: SendPath["send"] = () => Promise.resolve(["$ev"])
): Descriptor => ({
  kind: "chat",
  label: name,
  name,
  read: () => events,
  send: {
    block: () =>
      Promise.resolve(
        name === "elsewhere"
          ? "elsewhere's bridge isn't on this Mac"
          : undefined
      ),
    holds: (chats) => chats.filter((c) => c.startsWith("!")),
    limitMs: () => 1000,
    opens: opens
      ? (chat) => Promise.resolve(KIT_JID.test(chat) ? "Test Kit" : undefined)
      : undefined,
    opensHint: opens
      ? "a new person's id as <digits>@s.whatsapp.net (a group it never saw can't be opened)"
      : undefined,
    // The crew is five; a 1:1 chat is him and one other.
    people: (chat) => (chat.startsWith("!crew") ? 5 : 2),
    refusal,
    send,
    takes: () => TAKES_ALL,
  },
  onMap: false,
  silentAfter: 0,
});

/** Its bridge, added and linked for the test file that calls it: the made-up provisioning API says its one login is connected. */
export function useSendnetBridge() {
  const provisioning = Bun.serve({
    fetch: () =>
      Response.json({ logins: [{ state: { state_event: "CONNECTED" } }] }),
    port: 0,
  });
  beforeAll(() => {
    mkdirSync(join(BRIDGES, "sendnet"), { recursive: true });
    writeFileSync(
      join(BRIDGES, "sendnet", "config.yaml"),
      `appservice:\n  port: ${provisioning.port}\nprovisioning:\n  shared_secret: s3cret\n`
    );
  });
  afterAll(() => {
    void provisioning.stop();
    rmSync(join(BRIDGES, "sendnet"), { force: true, recursive: true });
  });
}

export const hi = "Can you come Friday?";

export const ana = (over: Partial<SourceEvent> = {}) => ({
  ...draftSourceLine("!ana:life.local", "Test Ana"),
  id: "sendnet:!ana:life.local/$e1",
  sender: "ana-handle",
  text: "x".repeat(400),
  ...over,
});

/** A made-up file on disk. */
export const fileWith = (bytes: string, name = "menu.txt") => {
  const dir = join(tmpdir(), `draft-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { dir, path };
};
