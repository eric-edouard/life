import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { clock, MIN } from "../../core/clock";
import type { ChatStyleRead } from "../../memory/communication-styles/communication-style-read";
import {
  communicationStylePath,
  styleDigestOf,
} from "../../memory/communication-styles/communication-style-read";
import { readCanonicalChatRef } from "../../memory/communication-styles/style-targets";
import { STYLE_WANTS } from "../../memory/communication-styles/style-wants";
import type { Deletions } from "../../memory/corrections/deletions";
import { cutOf, NO_DELETIONS } from "../../memory/corrections/deletions";
import { fakeMessaging } from "../../test-data/messaging-fake";
import {
  adaptMessageToChatLanguage,
  readChatForTranslation,
  readChatStyleNow,
  translateDepsNow,
} from "./translate-text";

const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const CHAT = "33600000009@s.whatsapp.net";
const REF = `chat:whatsapp|${CHAT}`;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
/** What the model answers: the translation, what it says back, and what changed. */
const SAID = {
  back: "see you",
  differs: "It no longer says where.",
  text: "เจอกัน",
};
const WARM = {
  kind: "chat" as const,
  quotes: [],
  text: "Short, warm.",
  writer: "owner" as const,
};

// Regression case chat-read-applies-deletions (translate): a deleted message or cut words never reach his provider.
test("chat-read-applies-deletions (translate): deleted messages and cut words never reach the translate prompt", async () => {
  const wa = fakeMessaging([{ chat: CHAT, members: ["+33600000009"] }]);
  const waId = (n: number) => `whatsapp:${CHAT}/3EB0${n}`;
  wa.add(CHAT, { at: ago(10 * MIN), id: waId(1), text: "meet at Joe's bar" });
  wa.add(CHAT, { at: ago(5 * MIN), fromMe: true, id: waId(2), text: "ok" });
  wa.add(CHAT, { at: ago(MIN), id: waId(3), text: "my secret code is 4421" });
  const cut = `msg:whatsapp|${waId(1)}`;
  const deletions: Deletions = {
    ...NO_DELETIONS,
    cuts: new Map([[cut, [cutOf(cut, "meet at Joe's bar", 8, 13)]]]),
    refs: new Set([`msg:whatsapp|${waId(3)}`]),
  };
  const sources = () => [
    { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" as const },
  ];
  const style: ChatStyleRead = { digest: "s1", lines: [WARM] };
  const translated: unknown[] = [];
  const res = await adaptMessageToChatLanguage(
    { chat: REF, into: "th", text: "see you there" },
    {
      ask: (input) => {
        translated.push(input);
        return Promise.resolve(SAID);
      },
      chat: (ref) =>
        readChatForTranslation(ref, NOW, {
          deletions: () => deletions,
          sources,
        }),
      style: () => Promise.resolve(style),
    }
  );
  expect(res).toEqual(SAID);
  expect(translated).toMatchObject([{ from: "en", into: "th" }]);
  expect(translated).toHaveLength(1);
  expect(JSON.stringify(translated)).not.toContain("Joe");
  expect(JSON.stringify(translated)).not.toContain("4421");
});

test("drafts-always-styled: adapt_message_to_chat_language reads the chat's stored style, and none while it is made", async () => {
  const ref = readCanonicalChatRef(REF);
  const lines = [WARM];
  await Bun.write(
    communicationStylePath(ref),
    JSON.stringify({
      built: NOW.toISOString(),
      inputs: "a",
      lines,
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: ref,
      schemaVersion: 2,
    })
  );
  try {
    const stored = { digest: styleDigestOf(lines), lines };
    expect(await translateDepsNow.style(REF)).toEqual(stored);
  } finally {
    rmSync(communicationStylePath(ref), { force: true });
  }
  // Wanted and not made yet: none now ("being made"), never waited for.
  writeFileSync(
    STYLE_WANTS,
    `${JSON.stringify({ at: clock().toISOString(), ref, sample: ref })}\n`
  );
  try {
    expect(await readChatStyleNow(REF, clock())).toBeUndefined();
  } finally {
    rmSync(STYLE_WANTS, { force: true });
  }
});

// Regression case translate-without-style: a chat whose style is being made is translated at once from its messages, and the answer says so.
test("translate-without-style: no style yet translates at once with empty style lines and says so", async () => {
  const asked: unknown[] = [];
  const res = await adaptMessageToChatLanguage(
    { chat: REF, into: "th", text: "see you there" },
    {
      ask: (input) => {
        asked.push(input);
        return Promise.resolve(SAID);
      },
      chat: () => Promise.resolve([]),
      style: () => Promise.resolve(undefined),
    }
  );
  expect(res).toEqual({ ...SAID, withoutChatStyle: true });
  expect(asked).toEqual([
    {
      from: "en",
      into: "th",
      recent: [],
      style: { lines: [] },
      text: "see you there",
    },
  ]);
});

test("an empty warning is none; one that isn't words fails, never dropped unseen", async () => {
  const answering = (differs: unknown) =>
    adaptMessageToChatLanguage(
      { chat: REF, into: "th", text: "see you there" },
      {
        ask: () => Promise.resolve({ ...SAID, differs }),
        chat: () => Promise.resolve([]),
        style: () => Promise.resolve({ digest: "s1", lines: [WARM] }),
      }
    );
  expect((await answering("")).differs).toBeUndefined();
  expect((await answering(null)).differs).toBeUndefined();
  await expect(answering(["It no longer says where."])).rejects.toThrow();
});
