import { describe, expect, test } from "bun:test";

import sharedFixture from "../../../../../fixtures/messaging-formatting-cases.json";
import {
  chatTakesOf,
  contentOf,
  editContentOf,
  type RoomFeatures,
} from "../matrix/matrix-content";
import { FORMATTING_FEATURES, type FormattingFeature } from "./chat-contract";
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

  test("LinkedIn: never emits <strong>/<em> tags (prevents mautrix-linkedin ** re-emission); keeps mentions only", () => {
    const out = textContentOf(
      {
        chat: "!li",
        mentions: [{ name: "Ana", sender: "ana" }],
        preserveLiteral: false,
        text: "**Hi** @Ana check [site](https://example.com)",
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

  test("capability narrowing after approval: intersects live features with approved formatting on send and edit", () => {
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

    // Plain-approved draft (empty approved formatting) never upgrades to rich HTML even if live room has bold
    const plainApproved = textContentOf(
      {
        chat: "!wa",
        formatting: [],
        preserveLiteral: true,
        text: "*literal*",
      },
      { features: WHATSAPP_ROOM, syntax: "whatsapp", users: [] }
    );
    expect(plainApproved.body).toBe("*literal*");
    expect(plainApproved.formatted_body).toBeUndefined();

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

  test("preserveLiteral keeps owner-typed text untouched on plain platforms and non-empty on edge inputs", () => {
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

  test("mentions inside code spans, fenced code blocks, or link URLs are ignored; repeated visible mention still matches", () => {
    const codeOnly =
      "Check `@Ana` and\n```\n@Ana\n```\nand [profile](https://example.com/@Ana)";
    expect(visibleMentionsAt(codeOnly, [{ name: "Ana" }])).toEqual([]);

    const outCodeOnly = textContentOf(
      {
        chat: "!wa",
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
  });

  test("blocks matrix.to links, unsafe schemes, nested links, remote images, and escapes HTML/attributes", () => {
    const jsScheme = ["java", "script:"].join("");
    const evil = `[Ana](https://matrix.to/#/@wa_ana:life.local) [x](${jsScheme}alert(1)) [d](data:text/html,hi) [l](life:person:1) [[inner](https://a.com)](https://b.com) ![logo](https://evil.com/px.png) <b>raw</b> <script>x</script> [q](https://example.com/?a=1&b="2")`;
    const out = textContentOf(
      { chat: "!tg", preserveLiteral: false, text: evil },
      { features: TELEGRAM_ROOM, syntax: "markdown", users: [] }
    );
    expect(out.formatted_body).not.toContain("matrix.to");
    expect(out.formatted_body).not.toContain(jsScheme);
    expect(out.formatted_body).not.toContain("data:");
    expect(out.formatted_body).not.toContain("life:person");
    expect(out.formatted_body).not.toContain("<img");
    expect(out.formatted_body).not.toContain("<b>");
    expect(out.formatted_body).not.toContain("<script>");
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
