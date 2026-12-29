import { describe, expect, test } from "bun:test";

import { visibleMentionsAt } from "../../sources/shared/format-message";
import { draftProblemOf } from "../asks/draft";
import {
  isSentDraft,
  styleSampleOf,
} from "../communication-styles/style-samples";
import { sentDraftsOf } from "./sent-drafts";

describe("sent-drafts formatting exclusion and style samples", () => {
  test("excludes agent drafts under stored text, recorded sentBodies (after capability narrowing), and plain degradation without excluding owner-typed or owner-edited bubbles", () => {
    const sent = sentDraftsOf([
      // 1. Agent Telegram draft approved with inline_link, degraded at send time to `site (url)` via sentBodies
      {
        draft: {
          channel: "telegram",
          chat: "!tg:life.local",
          formatting: ["bold", "inline_link"],
          text: "**Check** [site](https://example.com)",
          to: "Sam",
        },
        id: "dec_1",
        send: {
          eventId: "telegram:!tg:life.local/1",
          kind: "sent",
          sentBodies: ["Check site (https://example.com)"],
        },
      },
      // 2. Mixed-author hand-edited card: bubble 0 is owner's words, bubble 1 is agent's
      {
        bubblesByOwner: [0],
        draft: {
          bubbles: ["*My own edit*", "**Agent follow-up**"],
          channel: "whatsapp",
          chat: "1555@s.whatsapp.net",
          formatting: ["bold"],
          to: "Sam",
        },
        id: "dec_2",
        send: {
          eventId: "wa:1",
          kind: "sent",
          sentBodies: ["*My own edit*", "*Agent follow-up*"],
        },
      },
      // 3. Untranslated owner-typed card: MUST remain in owner style samples
      {
        draft: {
          channel: "whatsapp",
          chat: "1555@s.whatsapp.net",
          text: "*Typed by owner*",
          to: "Sam",
        },
        id: "dec_3",
        origin: "typed",
        send: {
          eventId: "wa:2",
          kind: "sent",
        },
      },
      // 4. Translated typed card: MUST be excluded under both stored and wire body
      {
        draft: {
          channel: "whatsapp",
          chat: "1555@s.whatsapp.net",
          text: "**Translated line**",
          to: "Sam",
          translation: "Translated line",
        },
        id: "dec_4",
        origin: "typed",
        send: {
          eventId: "wa:3",
          kind: "sent",
          sentBodies: ["*Translated line*"],
        },
      },
    ]);

    expect(
      isSentDraft(
        sent,
        "telegram",
        "!tg:life.local",
        "Check site (https://example.com)"
      )
    ).toBe(true);
    expect(
      isSentDraft(sent, "whatsapp", "1555@s.whatsapp.net", "*Agent follow-up*")
    ).toBe(true);
    expect(
      isSentDraft(sent, "whatsapp", "1555@s.whatsapp.net", "*Translated line*")
    ).toBe(true);
    // Owner's own typed and hand-edited bubbles are NOT excluded
    expect(
      isSentDraft(sent, "whatsapp", "1555@s.whatsapp.net", "*My own edit*")
    ).toBe(false);
    expect(
      isSentDraft(sent, "whatsapp", "1555@s.whatsapp.net", "*Typed by owner*")
    ).toBe(false);

    // End-to-end through styleSampleOf: only owner-authored bubbles survive into style samples
    const sample = styleSampleOf(
      [
        {
          at: "2026-12-28T01:00:00Z",
          chat: "!tg:life.local",
          fromMe: true,
          id: "tg:1",
          sender: "me",
          source: "telegram",
          text: "Check site (https://example.com)",
        },
        {
          at: "2026-12-28T01:01:00Z",
          chat: "1555@s.whatsapp.net",
          fromMe: true,
          id: "wa:1",
          sender: "me",
          source: "whatsapp",
          text: "*My own edit*",
        },
        {
          at: "2026-12-28T01:02:00Z",
          chat: "1555@s.whatsapp.net",
          fromMe: true,
          id: "wa:2",
          sender: "me",
          source: "whatsapp",
          text: "*Agent follow-up*",
        },
        {
          at: "2026-12-28T01:03:00Z",
          chat: "1555@s.whatsapp.net",
          fromMe: true,
          id: "wa:3",
          sender: "me",
          source: "whatsapp",
          text: "*Typed by owner*",
        },
        {
          at: "2026-12-28T01:04:00Z",
          chat: "1555@s.whatsapp.net",
          fromMe: true,
          id: "wa:4",
          sender: "me",
          source: "whatsapp",
          text: "*Translated line*",
        },
      ],
      sent
    );
    expect(sample.chat.map((m) => m.text)).toEqual([
      "*My own edit*",
      "*Typed by owner*",
    ]);
  });
  test("excludes Life-drafted emails from writing style via sendId and to/cc recipient+body while keeping owner-edited, owner-typed, and other-recipient emails", () => {
    const sent = sentDraftsOf([
      // 1. Agent email draft sent via Gmail (no `chat`, has `to`, `cc`, `subject`, `send.eventId`)
      {
        draft: {
          cc: "Pat <pat@example.com>",
          channel: "gmail",
          subject: "Invoice update",
          text: "Hi Sam, sending the updated invoice now.",
          to: "Sam <sam@example.com>",
        },
        id: "dec_mail_1",
        send: {
          eventId: "gmail:msg-101",
          kind: "sent",
        },
      },
      // 2. Agent email draft with no usable Gmail sendId (tests Apple Mail / fallback recipient+body matching)
      {
        draft: {
          channel: "mail",
          subject: "Quick check",
          text: "Sounds good, see you Thursday.",
          to: "alex@example.com",
        },
        id: "dec_mail_2",
        send: {
          eventId: "gmail: no id came back",
          kind: "sent",
        },
      },
      // 3. Hand-edited email in owner's own words (`bubblesByOwner: [0]`): MUST remain in style samples
      {
        bubblesByOwner: [0],
        draft: {
          channel: "gmail",
          subject: "Dinner",
          text: "I rewrote this myself completely.",
          to: "sam@example.com",
        },
        id: "dec_mail_3",
        send: {
          eventId: "gmail:msg-103",
          kind: "sent",
        },
      },
      // 4. Owner-typed untranslated email: MUST remain in style samples
      {
        draft: {
          channel: "gmail",
          subject: "Notes",
          text: "Typed directly by me.",
          to: "sam@example.com",
        },
        id: "dec_mail_4",
        origin: "typed",
        send: {
          eventId: "gmail:msg-104",
          kind: "sent",
        },
      },
    ]);

    const sample = styleSampleOf(
      [
        // Read back from Gmail with sendId match (even if subject prefixed with Re:)
        {
          at: "2026-12-28T02:00:00Z",
          chat: "thread-1",
          fromMe: true,
          id: "gmail:thread-1/m1",
          recipients: ["sam@example.com", "pat@example.com"],
          sendId: "gmail:msg-101",
          sender: "me",
          source: "gmail",
          text: "Re: Invoice update\nHi Sam, sending the updated invoice now.",
        },
        // Read back from Apple Mail (no sendId) for `cc` recipient: excluded via cc + body
        {
          at: "2026-12-28T02:01:00Z",
          chat: "apple-conv-1",
          fromMe: true,
          id: "mail:m1",
          recipients: ["pat@example.com"],
          sender: "me",
          source: "mail",
          text: "Invoice update\nHi Sam, sending the updated invoice now.",
        },
        // Read back from Apple Mail (no sendId) for `to` recipient: excluded via to + body
        {
          at: "2026-12-28T02:02:00Z",
          chat: "apple-conv-2",
          fromMe: true,
          id: "mail:m2",
          recipients: ["alex@example.com"],
          sender: "me",
          source: "mail",
          text: "Re: Quick check\nSounds good, see you Thursday.",
        },
        // Same short body written by owner to a DIFFERENT recipient: MUST NOT be excluded
        {
          at: "2026-12-28T02:03:00Z",
          chat: "apple-conv-3",
          fromMe: true,
          id: "mail:m3",
          recipients: ["other@example.com"],
          sender: "me",
          source: "mail",
          text: "Thursday\nSounds good, see you Thursday.",
        },
        // Hand-edited owner email: MUST remain
        {
          at: "2026-12-28T02:04:00Z",
          chat: "thread-3",
          fromMe: true,
          id: "gmail:thread-3/m3",
          recipients: ["sam@example.com"],
          sendId: "gmail:msg-103",
          sender: "me",
          source: "gmail",
          text: "Dinner\nI rewrote this myself completely.",
        },
        // Owner-typed email: MUST remain
        {
          at: "2026-12-28T02:05:00Z",
          chat: "thread-4",
          fromMe: true,
          id: "gmail:thread-4/m4",
          recipients: ["sam@example.com"],
          sendId: "gmail:msg-104",
          sender: "me",
          source: "gmail",
          text: "Notes\nTyped directly by me.",
        },
      ],
      sent
    );

    expect(sample.mail.map((m) => m.text)).toEqual([
      "Thursday\nSounds good, see you Thursday.",
      "Dinner\nI rewrote this myself completely.",
      "Notes\nTyped directly by me.",
    ]);
  });
});

describe("AST mention validation parity across draftProblemOf and editedDraftOf", () => {
  test("draftProblemOf rejects mentions that only appear inside code or link destinations, accepts visible repeated mentions", () => {
    expect(
      draftProblemOf(
        {
          channel: "whatsapp",
          mentions: [{ name: "Ana", sender: "ana-h" }],
          text: "Copy `@Ana` or [profile](https://example.com/@Ana)",
          to: "Group",
        },
        "chat"
      )
    ).toContain("outside code and links");

    expect(
      draftProblemOf(
        {
          channel: "whatsapp",
          mentions: [{ name: "Ana", sender: "ana-h" }],
          text: "Copy `@Ana` then ask **@Ana**",
          to: "Group",
        },
        "chat"
      )
    ).toBeUndefined();
  });

  test("visibleMentionsAt drops a mention moved into code or a URL (same matcher used by hand-edit)", () => {
    expect(
      visibleMentionsAt("Run `@Ana` in shell", [{ name: "Ana" }], "whatsapp")
    ).toEqual([]);
    expect(
      visibleMentionsAt(
        "Check [profile](https://example.com/@Ana)",
        [{ name: "Ana" }],
        "whatsapp"
      )
    ).toEqual([]);
  });
});
