import { expect, test } from "bun:test";

import { z } from "zod";

import { mentionsAt } from "../../sources/shared/chat-takes";
import {
  bubblesOf,
  draftProblemOf,
  draftWords,
  MessageDraft,
  StoredDraft,
  shownRecentFileNameOf,
  shownRecipientOf,
} from "./draft";

const chat = (over: Partial<MessageDraft> = {}): MessageDraft => ({
  text: "Hi @Ana and @Bo",
  to: "Test Ana",
  ...over,
});

test("a chat draft holds text, a file or a reaction; a reaction is an emoji on a message and nothing else", () => {
  expect(draftProblemOf(chat(), "chat")).toBeUndefined();
  expect(draftProblemOf({ to: "Test Ana" }, "chat")).toContain("needs `text`");
  expect(
    draftProblemOf({ files: ["/a.pdf"], to: "x" }, "chat")
  ).toBeUndefined();
  const react = { onMessage: "m1", reaction: "👍", to: "x" };
  expect(draftProblemOf(react, "chat")).toBeUndefined();
  for (const more of [
    { text: "no" },
    { files: ["/a"] },
    { onMessage: undefined },
  ]) {
    expect(draftProblemOf({ ...react, ...more }, "chat")).toContain(
      "emoji on `onMessage` and nothing else"
    );
  }
  expect(
    draftProblemOf({ ...react, mentions: [{ name: "A", sender: "s" }] }, "chat")
  ).toContain("nothing else");
});

test("each mention is an `@name` of the text, in the text's order", () => {
  const a = { name: "Ana", sender: "a" };
  const bo = { name: "Bo", sender: "b" };
  expect(draftProblemOf(chat({ mentions: [a, bo] }), "chat")).toBeUndefined();
  expect(draftProblemOf(chat({ mentions: [bo, a] }), "chat")).toContain(
    "needs `@Ana`"
  );
  expect(
    draftProblemOf(chat({ mentions: [{ name: "Cy", sender: "c" }] }), "chat")
  ).toContain("needs `@Cy`");
});

test("mail needs a sender and a subject and takes no reaction or mention; a chat takes none of mail's fields", () => {
  const mail = {
    from: "me@example.com",
    subject: "Friday",
    text: "Hi @Ana",
    to: "a@example.com",
  };
  expect(draftProblemOf(mail, "mail")).toBeUndefined();
  expect(
    draftProblemOf({ ...mail, cc: "b@example.com" }, "mail")
  ).toBeUndefined();
  expect(draftProblemOf({ ...mail, from: undefined }, "mail")).toContain(
    "`from` and `subject`"
  );
  expect(draftProblemOf({ ...mail, subject: undefined }, "mail")).toContain(
    "`from` and `subject`"
  );
  // What a mail takes besides text is its send path's (`takes`), not a draft rule.
  expect(
    draftProblemOf(
      { ...mail, mentions: [{ name: "Ana", sender: "s" }] },
      "mail"
    )
  ).toBeUndefined();
  for (const over of [
    { from: "me@example.com" },
    { subject: "x" },
    { cc: "c@example.com" },
  ]) {
    expect(draftProblemOf(chat(over), "chat")).toContain("are for mail");
  }
});

test("bubbles are a draft's words in place of its text, the mentions of the first; a forward and an edit carry only their own part", () => {
  const bubbles = ["Hi @Ana", "See you at 7"];
  expect(bubblesOf({ bubbles })).toEqual(bubbles);
  expect(bubblesOf(chat())).toEqual(["Hi @Ana and @Bo"]);
  expect(bubblesOf({})).toEqual([]);
  const mention = [{ name: "Ana", sender: "a" }];
  expect(
    draftProblemOf({ bubbles, mentions: mention, to: "x" }, "chat")
  ).toBeUndefined();
  expect(draftProblemOf(chat({ bubbles }), "chat")).toContain(
    "one or the other"
  );
  expect(draftProblemOf({ bubbles, to: "x" }, "mail")).toContain(
    "are for a chat"
  );
  const forwards = { digest: "a".repeat(64), message: "msg:whatsapp|wa-1" };
  expect(draftProblemOf({ forwards, to: "x" }, "chat")).toBeUndefined();
  expect(draftProblemOf(chat({ forwards }), "chat")).toContain(
    "carries nothing else"
  );
  expect(
    draftProblemOf({ replacesMessage: "m1", text: "Fixed", to: "x" }, "chat")
  ).toBeUndefined();
  expect(draftProblemOf({ replacesMessage: "m1", to: "x" }, "chat")).toContain(
    "needs its new `text`"
  );
  expect(
    draftProblemOf(
      { files: ["/a.pdf"], replacesMessage: "m1", text: "Fixed", to: "x" },
      "chat"
    )
  ).toContain("its new `text` alone");
  // A bubbles draft carries its translations, one per bubble; never `translation`.
  const translations = ["Salut @Ana", "A 19h"];
  expect(
    draftProblemOf({ bubbles, to: "x", translations }, "chat")
  ).toBeUndefined();
  expect(
    draftProblemOf({ bubbles, to: "x", translation: "Salut" }, "chat")
  ).toContain("`translation` goes with `text` only");
  expect(
    draftProblemOf(
      { bubbles: [...bubbles, "Bye"], to: "x", translations },
      "chat"
    )
  ).toContain("one per bubble");
  expect(draftProblemOf(chat({ translations }), "chat")).toContain(
    "one per bubble"
  );
  expect(
    draftWords(
      StoredDraft.parse({
        bubbles: ["A", "B"],
        to: "Test Ana",
        translations: ["a", "b"],
      })
    ).slice(0, 2)
  ).toEqual(['Draft to Test Ana: "A", "B"', 'Translations: "a", "b"']);
});

test("the report words a draft in lines: to and text, then its file, the message quoted, mentions and mail's parts", () => {
  expect(
    draftWords({
      chat: "!r",
      files: [
        {
          mime: "application/pdf",
          name: "menu.pdf",
          path: "/a/menu.pdf",
          sha256: "0".repeat(64),
          size: 2_500_000,
        },
      ],
      mentions: [{ name: "Ana", sender: "a" }],
      quoted: { sender: "Ana", text: "Friday?" },
      text: "Yes @Ana",
      to: "Boat crew",
    })
  ).toEqual([
    'Draft to Boat crew: "Yes @Ana"',
    "File menu.pdf (2.5 MB)",
    'Reply to Ana: "Friday?"',
    "Mentions Ana",
  ]);
  expect(
    draftWords({
      onMessage: "m",
      quoted: { sender: "Ana", text: "ok" },
      reaction: "👍",
      to: "Ana",
    })
  ).toEqual(["Draft to Ana", 'Reaction 👍 to Ana: "ok"']);
});

test("a mention is its whole `@name`, found after the one before it: validation and the sent message use the same positions", () => {
  const ann = { name: "Ann", sender: "a" };
  const anna = { name: "Anna", sender: "b" };
  expect(
    draftProblemOf({ mentions: [ann, anna], text: "hi @Anna", to: "x" }, "chat")
  ).toContain("needs `@Ann`");
  expect(
    draftProblemOf({ mentions: [ann, ann], text: "hi @Ann", to: "x" }, "chat")
  ).toContain("needs `@Ann`");
  expect(
    draftProblemOf({ mentions: [ann], text: "hi @Anna", to: "x" }, "chat")
  ).toContain("needs `@Ann`");
  expect(
    draftProblemOf(
      { mentions: [ann, anna], text: "hi @Ann, @Anna", to: "x" },
      "chat"
    )
  ).toBeUndefined();
  expect(mentionsAt("hi @Ann, @Anna", [ann, anna])).toEqual([
    { at: 3, length: 4 },
    { at: 9, length: 5 },
  ]);
});

test("a reaction is one emoji, a joined one included: Life sends only it", () => {
  const ok = (reaction: string) =>
    MessageDraft.safeParse({ onMessage: "m1", reaction, to: "!a" }).success;
  expect(["👍", "❤️", "👨‍👩‍👧"].map(ok)).toEqual([true, true, true]);
  expect(["OK", "👍👍"].map(ok)).toEqual([false, false]);
  // A card asked before the rule still reads.
  expect(
    StoredDraft.safeParse({ onMessage: "m1", reaction: "OK", to: "!a" }).success
  ).toBe(true);
});

test("a draft may carry a plain translation shown beneath it in the report and phone", () => {
  const parsed = MessageDraft.parse({
    channel: "whatsapp",
    text: "สวัสดีครับ",
    to: "Sam",
    translation: "Hello",
  });
  expect(parsed.translation).toBe("Hello");
  expect(draftWords(StoredDraft.parse(parsed))).toEqual([
    'Draft to Sam: "สวัสดีครับ"',
    'Translation: "Hello"',
  ]);
  expect(
    draftProblemOf(
      { onMessage: "m1", reaction: "👍", to: "Sam", translation: "Thumbs up" },
      "chat"
    )
  ).toContain("with `text` only");
});

// Regression case recipient-cleaned-everywhere: pushes, answer results and the action log read a draft's recipient through one helper.
test("a draft's recipient reads as its card shows it: a chat's without a bridge tag or account id, a mail's as written", () => {
  expect(
    shownRecipientOf({
      chat: "155@s.whatsapp.net",
      to: "Test Kit (WA) (155@s.whatsapp.net)",
    })
  ).toBe("Test Kit");
  expect(shownRecipientOf({ to: "kit@example.org (WA)" })).toBe(
    "kit@example.org (WA)"
  );
});

test("chat-file-shown-name: a UUID, hash or Life ref reads as its kind; a real filename, even with digits or a colon, stays", () => {
  expect(
    shownRecentFileNameOf("9b0383f5-c55b-47ce-a0cf-d6c93f2a1b2c.jpg", "photo")
  ).toBe("Photo");
  expect(shownRecentFileNameOf("a3f9c0d1e2b4a5f6c7d8.pdf", "pdf")).toBe("PDF");
  expect(shownRecentFileNameOf("audioclip-1-2.mp4", "audio")).toBe("Audio");
  expect(shownRecentFileNameOf("IMG_1.jpg", "photo")).toBe("Photo");
  expect(shownRecentFileNameOf("whatsapp:66810000099/0", "video")).toBe(
    "Video"
  );
  for (const name of [
    "Re:Budget.pdf",
    "Invoice:2024.pdf",
    "1234567890123456.pdf",
    "20261217104500123.jpg",
    "plan.pdf",
  ]) {
    expect(shownRecentFileNameOf(name, "pdf")).toBe(name);
  }
});

test("draft file paths accept Unix, Windows drive-letter and UNC paths, reject relative paths, and export JSON Schema pattern", () => {
  const validPaths = [
    "/Users/test/report.pdf",
    "C:\\Users\\test\\report.pdf",
    "d:/docs/photo.jpg",
    "\\\\server\\share\\file.pdf",
  ];
  const invalidPaths = [
    "relative.pdf",
    "./report.pdf",
    "../report.pdf",
    "dir/report.pdf",
    "C:relative.pdf",
    "\\root-only.pdf",
    "",
  ];
  for (const path of validPaths) {
    expect(MessageDraft.safeParse({ files: [path], to: "Ana" }).success).toBe(
      true
    );
    expect(
      StoredDraft.safeParse({
        files: [
          {
            mime: "application/pdf",
            name: "report.pdf",
            path,
            sha256: "a".repeat(64),
            size: 10,
          },
        ],
        to: "Ana",
      }).success
    ).toBe(true);
  }
  for (const path of invalidPaths) {
    expect(MessageDraft.safeParse({ files: [path], to: "Ana" }).success).toBe(
      false
    );
    expect(
      StoredDraft.safeParse({
        files: [
          {
            mime: "application/pdf",
            name: "report.pdf",
            path,
            sha256: "a".repeat(64),
            size: 10,
          },
        ],
        to: "Ana",
      }).success
    ).toBe(false);
  }
  const filesSchema = z
    .object({ items: z.object({ pattern: z.string().min(1) }) })
    .parse(z.toJSONSchema(MessageDraft.shape.files));
  expect(filesSchema.items.pattern.length).toBeGreaterThan(0);
});
