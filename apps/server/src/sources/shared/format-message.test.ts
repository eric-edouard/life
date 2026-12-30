import { describe, expect, test } from "bun:test";

import sharedFixture from "../../../../../fixtures/messaging-formatting-cases.json";
import {
  chatTakesOf,
  contentOf,
  editContentOf,
} from "../matrix/matrix-content";
import type { RoomFeatures } from "../matrix/matrix-content";
import { FORMATTING_FEATURES } from "./chat-contract";
import type { FormattingFeature } from "./chat-contract";
import { takesWordsOf } from "./chat-takes";
import {
  formatMailContent,
  formatMatrixMessage,
  formatPlainText,
  normalizeDraftText,
  previewDraftLine,
  visibleMentionsAt,
} from "./format-message";

const WHATSAPP_ROOM: RoomFeatures = {
  formatting: {
    blockquote: 2,
    bold: 2,
    code_block: 2,
    headers: 1,
    inline_code: 2,
    inline_link: 1,
    italic: 2,
    ordered_list: 2,
    "ordered_list.start": 2,
    strikethrough: 2,
    unordered_list: 2,
    user_link: 2,
  },
};

const TELEGRAM_ROOM: RoomFeatures = {
  formatting: {
    blockquote: 2,
    bold: 2,
    code_block: 2,
    "code_block.syntax_highlighting": 2,
    headers: 1,
    inline_code: 2,
    inline_link: 2,
    italic: 2,
    ordered_list: 1,
    "ordered_list.start": 1,
    spoiler: 2,
    strikethrough: 2,
    underline: 2,
    unordered_list: 1,
    user_link: 2,
  },
};

const META_ROOM: RoomFeatures = {
  formatting: {
    blockquote: 2,
    bold: 2,
    code_block: 2,
    inline_code: 2,
    italic: 2,
    strikethrough: 2,
    user_link: 2,
  },
};

const LINKEDIN_ROOM: RoomFeatures = {
  formatting: {
    blockquote: -1,
    bold: -1,
    code_block: -1,
    headers: -1,
    inline_code: -1,
    inline_link: -1,
    italic: -1,
    ordered_list: -1,
    spoiler: -1,
    strikethrough: -1,
    underline: -1,
    unordered_list: -1,
    user_link: 2,
  },
};

const KNOWN_FEATURES = new Set<string>(FORMATTING_FEATURES);
const isFeature = (s: string): s is FormattingFeature => KNOWN_FEATURES.has(s);

describe("shared formatting fixture", () => {
  for (const c of sharedFixture.cases) {
    test(c.id, () => {
      const syntax = c.syntax === "whatsapp" ? "whatsapp" : "markdown";
      const features = c.features.filter(isFeature);
      expect(formatPlainText(c.input, syntax)).toBe(c.plain);
      const matrix = formatMatrixMessage(c.input, {
        features,
        preserveLiteral: false,
        syntax,
      });
      expect(matrix.formattedBody ?? null).toBe(c.matrixHtml);
    });
  }
});

describe("bridge room_features -> ChatTakes.formatting & takesWordsOf", () => {
  test("extracts exact verified formatting per bridge and omits when plain or unknown", () => {
    expect(chatTakesOf(WHATSAPP_ROOM).formatting).toEqual([
      "bold",
      "italic",
      "strikethrough",
      "inline_code",
      "code_block",
      "blockquote",
      "unordered_list",
      "ordered_list",
    ]);
    expect(takesWordsOf(chatTakesOf(WHATSAPP_ROOM))).toContain(
      "formatting (bold, italic, strikethrough, inline code, code blocks, quotes, bullet lists, numbered lists)"
    );
    expect(chatTakesOf(TELEGRAM_ROOM).formatting).toEqual([
      "bold",
      "italic",
      "strikethrough",
      "underline",
      "inline_code",
      "code_block",
      "blockquote",
      "unordered_list",
      "ordered_list",
      "inline_link",
      "spoiler",
    ]);
    expect(chatTakesOf(META_ROOM).formatting).toEqual([
      "bold",
      "italic",
      "strikethrough",
      "inline_code",
      "code_block",
      "blockquote",
    ]);
    expect(chatTakesOf(LINKEDIN_ROOM).formatting).toBeUndefined();
    expect(chatTakesOf({}).formatting).toBeUndefined();
    expect(chatTakesOf(undefined).formatting).toBeUndefined();
  });
});

describe("Matrix contentOf and editContentOf across bridges", () => {
  const textContentOf = (
    d: Parameters<typeof contentOf>[0],
    ctx: Parameters<typeof contentOf>[1]
  ) => {
    const out = contentOf(d, ctx);
    if (!("msgtype" in out)) {
      throw new Error("expected text/media Matrix event");
    }
    return out;
  };

  test("WhatsApp: converts Markdown & native delimiters to HTML + native body, degrades headings to bold and tables to lines", () => {
    const out = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        preserveLiteral: false,
        text: "## Lunch\n- **Pizza** or *Pasta*\n- _Salad_\n\n| Item | Price |\n|---|---|\n| Pizza | 12 |",
      },
      { features: WHATSAPP_ROOM, syntax: "whatsapp", users: [] }
    );
    expect(out.format).toBe("org.matrix.custom.html");
    expect(out.formatted_body).toBe(
      "<strong>Lunch</strong><br><ul><li><strong>Pizza</strong> or <strong>Pasta</strong></li><li><em>Salad</em></li></ul>Item: Pizza · Price: 12"
    );
    expect(out.body).toBe(
      "*Lunch*\n\n- *Pizza* or *Pasta*\n- _Salad_\n\nItem: Pizza · Price: 12"
    );
  });

  test("Telegram: emits HTML entities including underline, spoiler, code language, and inline links with clean plain body", () => {
    const out = textContentOf(
      {
        chat: "!tg",
        formatting: chatTakesOf(TELEGRAM_ROOM).formatting,
        preserveLiteral: false,
        text: "**Note**: <u>important</u> ||spoiler|| [link](https://example.com)\n\n```ts\nconst x = 1;\n  return x;\n```",
      },
      { features: TELEGRAM_ROOM, syntax: "markdown", users: [] }
    );
    expect(out.format).toBe("org.matrix.custom.html");
    expect(out.formatted_body).toContain(
      '<strong>Note</strong>: <u>important</u> <span data-mx-spoiler>spoiler</span> <a href="https://example.com">link</a>'
    );
    expect(out.formatted_body).toContain(
      '<pre><code class="language-ts">const x = 1;\n  return x;</code></pre>'
    );
    expect(out.body).toContain(
      "Note: important spoiler link (https://example.com)"
    );
    expect(out.body).toContain("const x = 1;\n  return x;");
  });

  test("LinkedIn: never emits <strong>/<em> tags (prevents mautrix-linkedin ** re-emission); keeps mentions only and preserves already-plain text", () => {
    // Plain proposal was normalized at ask time (`**Hi**` -> `Hi`, `[site](...)` -> `site (...)`), formatting omitted.
    const normalized = normalizeDraftText(
      "**Hi** @Ana check [site](https://example.com)",
      undefined,
      "markdown"
    );
    const out = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Ana", sender: "ana" }],
        preserveLiteral: false,
        text: normalized,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@linkedin_ana:life.local"],
      }
    );
    expect(out.body).toBe("Hi @Ana check site (https://example.com)");
    expect(out.format).toBe("org.matrix.custom.html");
    expect(out.formatted_body).toBe(
      'Hi <a href="https://matrix.to/#/@linkedin_ana:life.local">@Ana</a> check site (https://example.com)'
    );
    expect(out.formatted_body).not.toContain("<strong>");
    expect(out["m.mentions"]).toEqual({
      user_ids: ["@linkedin_ana:life.local"],
    });
  });

  test("capability changes after approval: absent formatting stays plain on send & edit; narrowing intersects live features", () => {
    // Approved with Telegram inline_link, but live room lost inline_link before send
    const narrowedTelegram: RoomFeatures = {
      formatting: { ...TELEGRAM_ROOM.formatting, inline_link: -1 },
    };
    const sent = textContentOf(
      {
        chat: "!tg",
        formatting: ["bold", "inline_link"],
        preserveLiteral: false,
        text: "**Check** [site](https://example.com)",
      },
      { features: narrowedTelegram, syntax: "markdown", users: [] }
    );
    expect(sent.formatted_body).toBe(
      "<strong>Check</strong> site (https://example.com)"
    );
    expect(sent.formatted_body).not.toContain("<a ");

    // Plain/unknown-room stored draft has formatting omitted (undefined): MUST stay plain even if live room later gains bold
    const absentFormattingSend = textContentOf(
      {
        chat: "!wa",
        preserveLiteral: false,
        text: "*literal*",
      },
      { features: WHATSAPP_ROOM, syntax: "whatsapp", users: [] }
    );
    expect(absentFormattingSend.body).toBe("*literal*");
    expect(absentFormattingSend.formatted_body).toBeUndefined();

    const absentFormattingEdit = editContentOf("*literal*", "$e1", {
      features: WHATSAPP_ROOM,
      preserveLiteral: false,
      syntax: "whatsapp",
    });
    expect(absentFormattingEdit.event["m.new_content"].body).toBe("*literal*");
    expect(
      "formatted_body" in absentFormattingEdit.event["m.new_content"]
    ).toBe(false);

    // Edit also intersects live features with approved formatting
    const edited = editContentOf(
      "**Fixed** [site](https://example.com)",
      "$e1",
      {
        features: narrowedTelegram,
        formatting: ["bold", "inline_link"],
        preserveLiteral: false,
        syntax: "markdown",
      }
    );
    expect(edited.event["m.new_content"].formatted_body).toBe(
      "<strong>Fixed</strong> site (https://example.com)"
    );
    expect(edited.event.body).toBe("* Fixed site (https://example.com)");
    expect(edited.event.formatted_body).toBe(
      "* <strong>Fixed</strong> site (https://example.com)"
    );
  });

  test("plain proposals with mentions keep exact characters and line breaks intact (e.g. `# Ticket ###` + `@Sam`)", () => {
    const approved = normalizeDraftText(
      "@Sam\n`# Ticket ###`",
      undefined,
      "markdown",
      [{ name: "Sam" }]
    );
    expect(approved).toBe("@Sam\n# Ticket ###");
    const delivered = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: approved,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(delivered.body).toBe("@Sam\n# Ticket ###");
    expect(delivered.formatted_body).toBe(
      '<a href="https://matrix.to/#/@li_sam:life.local">@Sam</a><br># Ticket ###'
    );
  });

  test("plain proposals with code- or link-protected mentions keep syntax so delivery links only the visible mention", () => {
    const approved = normalizeDraftText(
      "Copy `@Sam` then ask @Sam",
      undefined,
      "markdown",
      [{ name: "Sam" }]
    );
    expect(approved).toBe("Copy `@Sam` then ask @Sam");
    const delivered = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: approved,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(delivered.body).toBe("Copy `@Sam` then ask @Sam");
    expect(delivered.formatted_body).toBe(
      'Copy `@Sam` then ask <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );

    // Link-protected mention (`[@Sam](url)`) also preserves link syntax on plain normalization
    const linkApproved = normalizeDraftText(
      "Copy [@Sam](https://example.org) then ask @Sam",
      undefined,
      "markdown",
      [{ name: "Sam" }]
    );
    expect(linkApproved).toBe("Copy [@Sam](https://example.org) then ask @Sam");
    const linkDelivered = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: linkApproved,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(linkDelivered.formatted_body).toBe(
      'Copy [@Sam](https://example.org) then ask <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );

    // Flattened misleading link on rich platform + image alt text on plain platform both keep protected @Sam intact
    const misleadingLinkApproved = normalizeDraftText(
      "Copy [@Sam example.zip](https://other.org/a) then ask @Sam",
      chatTakesOf(TELEGRAM_ROOM).formatting,
      "markdown",
      [{ name: "Sam" }]
    );
    expect(misleadingLinkApproved).toBe(
      "Copy [@Sam example.zip](https://other.org/a) then ask @Sam"
    );
    const misleadingLinkDelivered = textContentOf(
      {
        chat: "!tg",
        formatting: chatTakesOf(TELEGRAM_ROOM).formatting,
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: misleadingLinkApproved,
      },
      {
        features: TELEGRAM_ROOM,
        syntax: "markdown",
        users: ["@tg_sam:life.local"],
      }
    );
    expect(misleadingLinkDelivered.formatted_body).toBe(
      'Copy @Sam example.zip (https://other.org/a) then ask <a href="https://matrix.to/#/@tg_sam:life.local">@Sam</a>'
    );

    const imgApproved = normalizeDraftText(
      "![@Sam](https://example.org/a.png) hi @Sam",
      undefined,
      "markdown",
      [{ name: "Sam" }]
    );
    expect(imgApproved).toBe("![@Sam](https://example.org/a.png) hi @Sam");
    const imgDelivered = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: imgApproved,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(imgDelivered.formatted_body).toBe(
      '![@Sam](https://example.org/a.png) hi <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );
  });

  test("plain proposals are never double-parsed at delivery (e.g. `**keep**` -> **keep** approved and delivered verbatim)", () => {
    const approved = normalizeDraftText(
      "Literal `**keep**` for @Sam",
      undefined,
      "markdown"
    );
    expect(approved).toBe("Literal **keep** for @Sam");
    const delivered = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: approved,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(delivered.body).toBe("Literal **keep** for @Sam");
    expect(delivered.formatted_body).toBe(
      'Literal **keep** for <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );
  });

  test("preserveLiteral keeps unsupported owner punctuation intact even when mixed with supported formatting", () => {
    const mixed = textContentOf(
      {
        chat: "!wa",
        formatting: ["bold"],
        preserveLiteral: true,
        text: "**yes** <u>literal</u> ||stay||",
      },
      { features: WHATSAPP_ROOM, syntax: "whatsapp", users: [] }
    );
    expect(mixed.formatted_body).toBe(
      "<strong>yes</strong> &lt;u&gt;literal&lt;/u&gt; ||stay||"
    );
    expect(mixed.body).toBe("*yes* <u>literal</u> ||stay||");

    const mailMixed = formatMailContent("**yes** ||stay||", true);
    expect(mailMixed.html).toBe("<p><strong>yes</strong> ||stay||</p>");
    expect(mailMixed.text).toBe("yes ||stay||");

    for (const input of [
      "---",
      "[ref]: https://example.com",
      "> ",
      "** **",
      "Use `foo` and **bar**",
    ]) {
      const out = textContentOf(
        { chat: "!line", preserveLiteral: true, text: input },
        { features: undefined, syntax: "markdown", users: [] }
      );
      expect(out.body).toBe(input);
      expect(out.formatted_body).toBeUndefined();
      // Even non-literal plain normalization never becomes empty for non-empty input
      expect(formatPlainText(input).trim().length).toBeGreaterThan(0);
    }
  });
});

describe("AST mention and link safety", () => {
  const textContentOf = (
    d: Parameters<typeof contentOf>[0],
    ctx: Parameters<typeof contentOf>[1]
  ) => {
    const out = contentOf(d, ctx);
    if (!("msgtype" in out)) {
      throw new Error("expected text/media Matrix event");
    }
    return out;
  };

  test("mentions inside code, links, or raw URLs are ignored; repeated visible mention attaches to the exact eligible occurrence", () => {
    const codeOnly =
      "Check `@Ana` and\n```\n@Ana\n```\nand [profile](https://example.com/@Ana) and [ask @Ana](https://example.com)";
    expect(visibleMentionsAt(codeOnly, [{ name: "Ana" }])).toEqual([]);

    const outCodeOnly = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        mentions: [{ name: "Ana", sender: "ana" }],
        preserveLiteral: false,
        text: codeOnly,
      },
      {
        features: WHATSAPP_ROOM,
        syntax: "whatsapp",
        users: ["@wa_ana:life.local"],
      }
    );
    expect(outCodeOnly["m.mentions"]).toBeUndefined();
    expect(outCodeOnly.formatted_body).not.toContain("matrix.to");

    // Repeated name: first in code (skipped), second visible (matched!)
    const repeated = "Copy `@Ana` then ask **@Ana**";
    expect(visibleMentionsAt(repeated, [{ name: "Ana" }], "whatsapp")).toEqual([
      0,
    ]);
    const outRepeated = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        mentions: [{ name: "Ana", sender: "ana" }],
        preserveLiteral: false,
        text: repeated,
      },
      {
        features: WHATSAPP_ROOM,
        syntax: "whatsapp",
        users: ["@wa_ana:life.local"],
      }
    );
    expect(outRepeated.formatted_body).toBe(
      'Copy <code>@Ana</code> then ask <strong><a href="https://matrix.to/#/@wa_ana:life.local">@Ana</a></strong>'
    );
    expect(outRepeated["m.mentions"]).toEqual({
      user_ids: ["@wa_ana:life.local"],
    });

    // Mention after URL containing @Sam: both literal owner-typed AND after plain normalization attach to `hello @Sam`, never inside URL
    const literalUrlMention = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: true,
        text: "[docs](https://example.org/@Sam) hello @Sam",
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(literalUrlMention.formatted_body).toBe(
      '[docs](https://example.org/@Sam) hello <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );

    const normalizedUrlMention = normalizeDraftText(
      "[docs](https://example.org/@Sam) hello @Sam",
      undefined,
      "markdown"
    );
    expect(normalizedUrlMention).toBe(
      "docs (https://example.org/@Sam) hello @Sam"
    );
    const afterNormMention = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: normalizedUrlMention,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(afterNormMention.formatted_body).toBe(
      'docs (https://example.org/@Sam) hello <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );

    // URL with balanced parentheses containing @Sam: skips URL occurrence and links visible `hi @Sam`
    const parenUrl = "https://example.org/a(b)/@Sam hi @Sam";
    expect(visibleMentionsAt(parenUrl, [{ name: "Sam" }])).toEqual([0]);
    const parenOut = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: true,
        text: parenUrl,
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(parenOut.formatted_body).toBe(
      'https://example.org/a(b)/@Sam hi <a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>'
    );

    // Empty-label `[](@Sam)` is not a valid Markdown link so `@Sam` stays visible in preserveLiteral mode,
    // whereas an empty-alt image `![](@Sam)` still excludes its destination.
    const emptyLabelOut = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: true,
        text: "![](@Sam) [](@Sam)",
      },
      {
        features: LINKEDIN_ROOM,
        syntax: "markdown",
        users: ["@li_sam:life.local"],
      }
    );
    expect(emptyLabelOut.formatted_body).toBe(
      '![](@Sam) [](<a href="https://matrix.to/#/@li_sam:life.local">@Sam</a>)'
    );

    // Rich delivery with formatting delimiters inside a bare URL keeps URL atomic and links only the visible mention
    const delimUrl = "https://example.org/a**b**/@Sam hi @Sam";
    const delimOut = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: delimUrl,
      },
      {
        features: WHATSAPP_ROOM,
        syntax: "whatsapp",
        users: ["@wa_sam:life.local"],
      }
    );
    expect(delimOut.formatted_body).toBe(
      'https://example.org/a**b**/@Sam hi <a href="https://matrix.to/#/@wa_sam:life.local">@Sam</a>'
    );

    // Outer formatting delimiter spanning a URL containing the same delimiter must NOT close inside the URL
    const outerUrl = "*See https://example.org/a*/@Sam here* hi @Sam";
    const outerOut = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: outerUrl,
      },
      {
        features: WHATSAPP_ROOM,
        syntax: "whatsapp",
        users: ["@wa_sam:life.local"],
      }
    );
    expect(outerOut.formatted_body).toBe(
      '<strong>See https://example.org/a*/@Sam here</strong> hi <a href="https://matrix.to/#/@wa_sam:life.local">@Sam</a>'
    );

    // Leading underscore before URL still treats URL as atomic (protecting internal `_` and `/@Sam`)
    const leadingUnderUrl = "_https://example.org/a_/@Sam here_ hi @Sam";
    const leadingUnderOut = textContentOf(
      {
        chat: "!wa",
        formatting: chatTakesOf(WHATSAPP_ROOM).formatting,
        mentions: [{ name: "Sam", sender: "sam" }],
        preserveLiteral: false,
        text: leadingUnderUrl,
      },
      {
        features: WHATSAPP_ROOM,
        syntax: "whatsapp",
        users: ["@wa_sam:life.local"],
      }
    );
    expect(leadingUnderOut.formatted_body).toBe(
      '<em>https://example.org/a_/@Sam here</em> hi <a href="https://matrix.to/#/@wa_sam:life.local">@Sam</a>'
    );

    // Trailing closing delimiter immediately after a bare URL closes formatting cleanly (never swallowed by URL)
    const trailingBoldUrl = textContentOf(
      {
        chat: "!tg",
        formatting: chatTakesOf(TELEGRAM_ROOM).formatting,
        preserveLiteral: false,
        text: "**See https://example.org/a** hi",
      },
      { features: TELEGRAM_ROOM, syntax: "markdown", users: [] }
    );
    expect(trailingBoldUrl.formatted_body).toBe(
      "<strong>See https://example.org/a</strong> hi"
    );

    const trailingNestedUrl = textContentOf(
      {
        chat: "!tg",
        formatting: chatTakesOf(TELEGRAM_ROOM).formatting,
        preserveLiteral: false,
        text: "**_See https://example.org/a_** hi",
      },
      { features: TELEGRAM_ROOM, syntax: "markdown", users: [] }
    );
    expect(trailingNestedUrl.formatted_body).toBe(
      "<strong><em>See https://example.org/a</em></strong> hi"
    );
  });

  test("blocks matrix.to links, unsafe schemes, nested links, remote images, misleading domains (any TLD), and escapes HTML/attributes", () => {
    const jsScheme = ["java", "script:"].join("");
    const evil = `[Ana](https://matrix.to/#/@wa_ana:life.local) [x](${jsScheme}alert(1)) [d](data:text/html,hi) [l](life:person:1) [[inner](https://a.com)](https://b.com) ![logo](https://evil.com/px.png) [example.com](https://other.org/a) [example.store](https://other.org/b) [example.zip](https://other.org/c) <b>raw</b> <script>x</script> [q](https://example.com/?a=1&b="2")`;
    const out = textContentOf(
      {
        chat: "!tg",
        formatting: chatTakesOf(TELEGRAM_ROOM).formatting,
        preserveLiteral: false,
        text: evil,
      },
      { features: TELEGRAM_ROOM, syntax: "markdown", users: [] }
    );
    expect(out.formatted_body).not.toContain("matrix.to");
    expect(out.formatted_body).not.toContain(jsScheme);
    expect(out.formatted_body).not.toContain("data:");
    expect(out.formatted_body).not.toContain("life:person");
    expect(out.formatted_body).not.toContain("<img");
    expect(out.formatted_body).not.toContain("<b>");
    expect(out.formatted_body).not.toContain("<script>");
    expect(out.formatted_body).not.toContain('<a href="https://other.org/a">');
    expect(out.formatted_body).not.toContain('<a href="https://other.org/b">');
    expect(out.formatted_body).not.toContain('<a href="https://other.org/c">');
    expect(out.formatted_body).toContain("example.com (https://other.org/a)");
    expect(out.formatted_body).toContain("example.store (https://other.org/b)");
    expect(out.formatted_body).toContain("example.zip (https://other.org/c)");
    expect(out.formatted_body).toContain("&lt;b&gt;raw&lt;/b&gt;");
    expect(out.formatted_body).toContain(
      '<a href="https://example.com/?a=1&amp;b=&quot;2&quot;">q</a>'
    );
  });

  test("previewDraftLine reveals link destinations on inline_link platforms", () => {
    expect(
      previewDraftLine(
        "See [the report](https://example.com/r)",
        ["bold", "inline_link"],
        "markdown"
      )
    ).toBe("See the report (https://example.com/r)");
  });
});

describe("Gmail and draft normalization", () => {
  test("Gmail omits HTML for plain emails and emits clean semantic HTML + plain text for formatted emails", () => {
    expect(formatMailContent("Hi Sam,\n\nSee you at 5.")).toEqual({
      text: "Hi Sam,\n\nSee you at 5.",
    });
    const rich = formatMailContent(
      "## Agenda\n\n- **Budget** review\n- Check [slides](https://example.com/deck)\n\n| Owner | Item |\n|---|---|\n| Sam | Venue |"
    );
    expect(rich.html).toContain("<h2>Agenda</h2>");
    expect(rich.html).toContain("<ul><li><strong>Budget</strong> review</li>");
    expect(rich.html).toContain(
      '<a href="https://example.com/deck">slides</a>'
    );
    expect(rich.html).toContain(
      "<table><thead><tr><th>Owner</th><th>Item</th></tr></thead><tbody><tr><td>Sam</td><td>Venue</td></tr></tbody></table>"
    );
    expect(rich.text).toContain("Agenda");
    expect(rich.text).toContain("- Budget review");
    expect(rich.text).toContain("slides (https://example.com/deck)");
  });

  test("normalizeDraftText adapts agent proposals per target platform", () => {
    const md =
      "## Update\n- **Done** today\n- Check [doc](https://example.com)";
    expect(
      normalizeDraftText(md, ["bold", "italic", "unordered_list"], "whatsapp")
    ).toBe("*Update*\n\n- *Done* today\n- Check doc (https://example.com)");
    expect(normalizeDraftText(md, undefined, "markdown")).toBe(
      "Update\n\n- Done today\n- Check doc (https://example.com)"
    );
    expect(
      normalizeDraftText(
        md,
        ["bold", "italic", "unordered_list", "inline_link"],
        "markdown"
      )
    ).toBe(
      "**Update**\n\n- **Done** today\n- Check [doc](https://example.com)"
    );
  });
});
