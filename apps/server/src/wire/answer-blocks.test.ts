import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BLOCKS,
  blockRefsOf,
  blockSplitter,
  PHONE_PAGES,
  parseBlock,
} from "./answer-blocks";

const PHONE_PAGE_ENUM = /enum PhonePage\b[^}]*}/;
const PHONE_PAGE_CASES = /^\s*case ([^\n]+)/gm;
const GUIDE_PAGES = /a page of his phone \(([^)]+)\)/;

// The answer's blocks: no `life:` fence reaches his phone as words, and a body off its shape is not drawn. Made-up words.

/** What a splitter hears of `chunks`: its words and its blocks' kinds. */
function split(chunks: string[]) {
  const heard = { blocks: [] as string[], words: "" };
  const s = blockSplitter({
    block: (f, isOpen) => {
      heard.blocks.push(isOpen ? `open ${f.kind}` : f.kind);
    },
    words: (t) => {
      heard.words += t;
    },
  });
  for (const c of chunks) {
    s.push(c);
  }
  s.end();
  return heard;
}

test("every `life:` fence is a block, never words: indented (its space a chunk of its own), tildes, words after its kind", () => {
  const body = '{"answers":["Yes","No"]}';
  expect(
    split(["Hi.\n", " ", "```life:question\n", body, "\n```\nBye."])
  ).toEqual({
    blocks: ["question"],
    words: "Hi.\nBye.",
  });
  expect(split([`~~~life:question\n${body}\n~~~\n`])).toEqual({
    blocks: ["question"],
    words: "",
  });
  expect(split([`\`\`\`\` life:question json\n${body}\n\`\`\`\`\n`])).toEqual({
    blocks: ["question"],
    words: "",
  });
  // Closed by the same character only; never closed, it is a miss, not words.
  expect(split([`~~~life:question\n${body}\n\`\`\`\n`])).toEqual({
    blocks: ["open question"],
    words: "",
  });
  // Inside a blockquote, a fence is a block too, its body with it.
  expect(
    split([`Look:\n> \`\`\`life:question\n> ${body}\n> \`\`\`\nDone.`])
  ).toEqual({ blocks: ["question"], words: "Look:\nDone." });
  // A marker split across chunks mid-line is still seen whole: its line is dropped, the words before it stream.
  expect(split(["Here ``", "`li", "fe:items\n", "Next."])).toEqual({
    blocks: [],
    words: "Here Next.",
  });
  // A marker that is no fence (mid-line) is dropped from the words; ordinary code stays.
  expect(split(["See ```life:items here\n```js\nx\n```\n"])).toEqual({
    blocks: [],
    words: "```js\nx\n```\n",
  });
});

test("a reply that ends on its closing fence, with no newline, is one closed block", () => {
  const got: { closed: boolean; kind: string }[] = [];
  const s = blockSplitter({
    block: (b, miss) => {
      got.push({ closed: !miss, kind: b.kind });
    },
    words: () => undefined,
  });
  s.push('```life:question\n{"a":1}\n```');
  s.end();
  expect(got).toEqual([{ closed: true, kind: "question" }]);
});

test("settings-phone-backup-route: the settings block names settings' keys or his phone's pages, as the phone lists them; anything else is not drawn", () => {
  expect(
    parseBlock(
      { json: '{"keys":["phone.appearance","connection"]}', kind: "settings" },
      1
    )
  ).toEqual({
    body: { keys: ["phone.appearance", "connection"] },
    kind: "settings",
  });
  // A plugin's settings are listed by `read_settings` too: its switch, its chats and its own fields.
  const plugin = [
    "plugin.made-up._enabled",
    "plugin.made-up._chats",
    "plugin.made-up.voice",
  ];
  expect(
    parseBlock({ json: JSON.stringify({ keys: plugin }), kind: "settings" }, 1)
  ).toEqual({ body: { keys: plugin }, kind: "settings" });
  for (const json of [
    '{"keys":["appear"]}',
    '{"keys":["plugin.made-up"]}',
    '{"keys":["plugin..voice"]}',
    '{"aura":{}}',
  ]) {
    expect(parseBlock({ json, kind: "settings" }, 1)).toEqual({
      error: "shape",
    });
  }
  // The phone's own pages are these (`PhonePage`).
  const swift = readFileSync(
    join(
      import.meta.dir,
      "../../../ios/Kit/Sources/LifeNavigation/Navigation/SettingsRoutes.swift"
    ),
    "utf8"
  );
  const cases = [
    ...(PHONE_PAGE_ENUM.exec(swift)?.[0] ?? "").matchAll(PHONE_PAGE_CASES),
  ]
    .flatMap((match) => (match[1] ?? "").split(","))
    .map((name) =>
      name.includes("=")
        ? name.split("=")[1]?.trim().replaceAll('"', "")
        : name.trim()
    );
  const compareStrings = (a: string | undefined, b: string | undefined) => {
    const sa = String(a);
    const sb = String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  };
  expect(cases.sort(compareStrings)).toEqual(
    [...PHONE_PAGES].sort(compareStrings)
  );
  // The main session's guide names the same pages: a page the phone dropped is never offered.
  const named = GUIDE_PAGES.exec(BLOCKS.settings.guide)?.[1];
  expect(named?.split(",").map((p) => p.trim().replaceAll("`", ""))).toEqual([
    ...PHONE_PAGES,
  ]);
});

test("an items block of bare refs, as read_pending_owner_requests gives them, is drawn as life: refs (the 26 Nov block.miss shape)", () => {
  const json = '["fix:signed-out/line","fix:signed-out/messenger"]';
  expect(parseBlock({ json, kind: "items" })).toEqual({
    body: ["life:fix:signed-out/line", "life:fix:signed-out/messenger"],
    kind: "items",
  });
  expect(parseBlock({ json: '["life:dec_1"]', kind: "items" })).toEqual({
    body: ["life:dec_1"],
    kind: "items",
  });
  expect(parseBlock({ json: '[""]', kind: "items" })).toEqual({
    error: "shape",
  });
});

test("retired phrase, which_person and settings.offer blocks are rejected", () => {
  expect(
    parseBlock({
      json: '{"lang":"th","mine":"Thanks","text":"ขอบคุณ"}',
      kind: "phrase",
    })
  ).toEqual({ error: "kind" });
  expect(
    parseBlock({
      json: '{"people":[{"name":"Ana Rivera","line":"Google"},{"name":"Ana Costa","line":"Sister"}]}',
      kind: "which_person",
    })
  ).toEqual({ error: "kind" });
  expect(
    parseBlock({
      json: '{"offer":{"key":"quiet","label":"Keep Sam quiet?"}}',
      kind: "settings",
    })
  ).toEqual({ error: "shape" });
});

describe("links block", () => {
  const LINKS_CATALOG = 7;

  test("normalizes single and multiple web links on catalog 7, drops on catalog 6, and rejects unsafe schemes", () => {
    const single = JSON.stringify({
      keyFact: "Open",
      line: "Review summary",
      title: "Release check",
      url: "https://github.com/example/repo/pull/42",
    });
    expect(parseBlock({ json: single, kind: "links" }, LINKS_CATALOG)).toEqual({
      body: {
        links: [
          {
            keyFact: "Open",
            line: "Review summary",
            title: "Release check",
            url: "https://github.com/example/repo/pull/42",
          },
        ],
      },
      kind: "links",
    });
    expect(parseBlock({ json: single, kind: "links" }, 6)).toEqual({
      error: "kind",
    });
    const multiple = JSON.stringify({
      links: [
        { title: "Thread", url: "https://app.t3.codes/thread/1" },
        { url: "https://example.test/report" },
      ],
    });
    expect(
      parseBlock({ json: multiple, kind: "links" }, LINKS_CATALOG)
    ).toEqual({
      body: {
        links: [
          { title: "Thread", url: "https://app.t3.codes/thread/1" },
          { url: "https://example.test/report" },
        ],
      },
      kind: "links",
    });
    for (const bad of [
      '{"url":"javascript:alert(1)"}',
      '{"url":"life:matter_0a1b2c3d4e5f"}',
      '{"url":"not a url"}',
      '{"links":[]}',
    ]) {
      expect(parseBlock({ json: bad, kind: "links" }, LINKS_CATALOG)).toEqual({
        error: "shape",
      });
    }
  });
});

describe("contact block", () => {
  const CONTACT_CATALOG = 6;

  test("normalizes single and multiple contacts on catalog 6, drops on catalog 5, and validates phone numbers and refs", () => {
    const single = JSON.stringify({
      kind: "organization",
      name: "Made Up Bistro",
      number: "+33 1 42 68 50 00",
      ref: "organization:made_up_bistro",
    });
    expect(parseBlock({ json: single, kind: "contact" }, 5)).toStrictEqual({
      error: "kind",
    });
    const drawnSingle = parseBlock(
      { json: single, kind: "contact" },
      CONTACT_CATALOG
    );
    expect(drawnSingle).toStrictEqual({
      body: {
        contacts: [
          {
            kind: "organization",
            name: "Made Up Bistro",
            number: "+33 1 42 68 50 00",
            ref: "life:organization:made_up_bistro",
          },
        ],
      },
      kind: "contact",
    });
    if ("error" in drawnSingle) {
      throw new Error(drawnSingle.error);
    }
    expect(blockRefsOf(drawnSingle)).toStrictEqual([
      "organization:made_up_bistro",
    ]);

    const pair = JSON.stringify({
      contacts: [
        {
          kind: "organization",
          name: "Harbor Grill",
          number: "+33 1 42 68 50 01",
        },
        {
          kind: "person",
          name: "Claire Moreau",
          number: "+33 6 12 34 56 78",
          ref: "life:person:claire_moreau",
        },
      ],
    });
    const drawnPair = parseBlock(
      { json: pair, kind: "contact" },
      CONTACT_CATALOG
    );
    expect(drawnPair).toStrictEqual({
      body: {
        contacts: [
          {
            kind: "organization",
            name: "Harbor Grill",
            number: "+33 1 42 68 50 01",
          },
          {
            kind: "person",
            name: "Claire Moreau",
            number: "+33 6 12 34 56 78",
            ref: "life:person:claire_moreau",
          },
        ],
      },
      kind: "contact",
    });

    // Rejects missing number, non-dialable text, too few digits, and URL-injection characters.
    for (const bad of [
      { name: "No Number" },
      { name: "Bad Text", number: "unavailable" },
      { name: "Too Short", number: "12345" },
      { name: "Injected", number: "+33142685000;postd=1234" },
      { contacts: [] },
    ]) {
      expect(
        parseBlock(
          { json: JSON.stringify(bad), kind: "contact" },
          CONTACT_CATALOG
        )
      ).toStrictEqual({ error: "shape" });
    }
  });
});

describe("visual block", () => {
  const VISUAL_CATALOG = 5;

  test("blockSplitter streams decoded html deltas incrementally and suppresses deltas on buffered single-chunk blocks", () => {
    const deltas: string[] = [];
    const blocks: { kind: string; json: string }[] = [];
    const s = blockSplitter({
      block: (b) => {
        blocks.push(b);
      },
      delta: (kind, html) => {
        if (kind === "visual") {
          deltas.push(html);
        }
      },
      words: () => {},
    });
    // Stream across split escapes (\" and \n) and ignore nested keys.
    for (const chunk of [
      "```life:visual\n",
      '{"meta":{"html":"ignore"},"title":"Spend","html":"<div class=\\',
      '"card\\">Line 1\\nLine 2</div>","fallback":"Line 1"}',
      "\n```\n",
    ]) {
      s.push(chunk);
    }
    s.end();
    expect(deltas.length).toBeGreaterThanOrEqual(2);
    expect(deltas.join("")).toBe('<div class="card">Line 1\nLine 2</div>');
    expect(blocks).toHaveLength(1);

    // Single-chunk buffered block emits zero streaming deltas.
    const bufferedDeltas: string[] = [];
    const b = blockSplitter({
      block: () => {},
      delta: (_kind, html) => {
        bufferedDeltas.push(html);
      },
      words: () => {},
    });
    b.push(
      '```life:visual\n{"html":"<p>all at once</p>","fallback":"ok"}\n```\n'
    );
    b.end();
    expect(bufferedDeltas).toStrictEqual([]);
  });

  test("draws on catalog 5 with normalized life: refs, drops on catalog 4, and enforces UTF-8 byte limits", () => {
    const json = JSON.stringify({
      fallback: "Coffee 90 THB",
      html: '<div class="card">Coffee 90 THB</div>',
      refs: ["matter_aaaaaaaaaaaa", "life:msg:whatsapp|1"],
      title: "Spending",
    });
    expect(parseBlock({ json, kind: "visual" }, 4)).toStrictEqual({
      error: "kind",
    });
    const drawn = parseBlock({ json, kind: "visual" }, VISUAL_CATALOG);
    expect(drawn).toStrictEqual({
      body: {
        fallback: "Coffee 90 THB",
        html: '<div class="card">Coffee 90 THB</div>',
        refs: ["life:matter_aaaaaaaaaaaa", "life:msg:whatsapp|1"],
        title: "Spending",
      },
      kind: "visual",
    });
    if ("error" in drawn) {
      throw new Error(drawn.error);
    }
    expect(blockRefsOf(drawn)).toStrictEqual([
      "matter_aaaaaaaaaaaa",
      "msg:whatsapp|1",
    ]);

    // Multi-byte UTF-8 > 64,000 bytes is rejected (16,001 * 4 = 64,004 bytes).
    const bigHtml = JSON.stringify({
      fallback: "Too big",
      html: "😀".repeat(16_001),
    });
    expect(
      parseBlock({ json: bigHtml, kind: "visual" }, VISUAL_CATALOG)
    ).toStrictEqual({
      error: "shape",
    });

    // Multi-byte UTF-8 fallback > 1,000 bytes is rejected (501 * 2 = 1,002 bytes).
    const bigFallback = JSON.stringify({
      fallback: "é".repeat(501),
      html: "<p>ok</p>",
    });
    expect(
      parseBlock({ json: bigFallback, kind: "visual" }, VISUAL_CATALOG)
    ).toStrictEqual({ error: "shape" });

    // Missing fallback is rejected.
    expect(
      parseBlock(
        { json: JSON.stringify({ html: "<p>ok</p>" }), kind: "visual" },
        VISUAL_CATALOG
      )
    ).toStrictEqual({ error: "shape" });

    // A 296-char bare ref becomes 301 chars after `life:` normalization and must be rejected (never bypass ref checks).
    const oversizedBareRef = "x".repeat(296);
    expect(
      parseBlock(
        {
          json: JSON.stringify({
            fallback: "ok",
            html: "<p>ok</p>",
            refs: [oversizedBareRef, "life:bogus"],
          }),
          kind: "visual",
        },
        VISUAL_CATALOG
      )
    ).toStrictEqual({ error: "shape" });
  });

  test("blockSplitter suppresses opening for buffered single-chunk blocks (trailing newline or EOF) and emits once when streaming", () => {
    const run = (chunks: string[]) => {
      const events: string[] = [];
      const s = blockSplitter({
        block: (b) => {
          events.push(`block:${b.kind}`);
        },
        opening: (kind) => {
          events.push(`opening:${kind}`);
        },
        words: (w) => {
          if (w.trim()) events.push(`words:${w.trim()}`);
        },
      });
      for (const c of chunks) {
        s.push(c);
      }
      s.end();
      return events;
    };

    const body = JSON.stringify({ fallback: "ok", html: "<p>hi</p>" });

    // Buffered single chunk with trailing newline: never flashes opening.
    expect(run([`\`\`\`life:visual\n${body}\n\`\`\`\n`])).toStrictEqual([
      "block:visual",
    ]);

    // Buffered single chunk with closing fence at EOF (no trailing newline): never flashes opening.
    expect(run([`\`\`\`life:visual\n${body}\n\`\`\``])).toStrictEqual([
      "block:visual",
    ]);

    // Streamed across chunks: emits opening once when the fence stays open, then block when closed.
    expect(
      run([
        "```life:visual\n",
        body.slice(0, 12),
        `${body.slice(12)}\n`,
        "```\n",
      ])
    ).toStrictEqual(["opening:visual", "block:visual"]);

    // Chunk that closes block 1 and opens still-streaming block 2 emits opening once for block 2.
    expect(
      run([
        "```life:visual\n",
        `${body}\n\`\`\`\n\`\`\`life:visual\n`,
        `${body}\n\`\`\`\n`,
      ])
    ).toStrictEqual([
      "opening:visual",
      "block:visual",
      "opening:visual",
      "block:visual",
    ]);
  });

  test("blockSplitter handles life:visual:loading marker across all split boundaries, whitespace/CRLF, buffered chunks, and tool resets", () => {
    const run = (chunks: string[]) => {
      const events: string[] = [];
      const s = blockSplitter({
        block: (b) => {
          events.push(`block:${b.kind}`);
        },
        opening: (kind) => {
          events.push(`opening:${kind}`);
        },
        words: (w) => {
          if (w.trim()) events.push(`words:${w.trim()}`);
        },
      });
      for (const c of chunks) {
        s.push(c);
      }
      s.end();
      return events;
    };

    const body = JSON.stringify({ fallback: "ok", html: "<p>hi</p>" });

    // Every split position for plain, indented, quoted, trailing-space, and CRLF markers: stripped, opens once.
    for (const marker of [
      "life:visual:loading\n",
      "  life:visual:loading  \n",
      "> life:visual:loading \n",
      "life:visual:loading\r\n",
    ]) {
      for (let i = 1; i < marker.length; i += 1) {
        const events = run([
          marker.slice(0, i),
          marker.slice(i),
          `\`\`\`life:visual\n${body}\n\`\`\`\n`,
        ]);
        expect(events).toStrictEqual(["opening:visual", "block:visual"]);
      }
    }

    // Marker followed by streamed opening fence emits opening ONCE (no duplicate).
    expect(
      run(["life:visual:loading\n\n", "```life:visual\n", `${body}\n`, "```\n"])
    ).toStrictEqual(["opening:visual", "block:visual"]);

    // Buffered single chunk with marker + complete block (both trailing newline and EOF): stripped, no opening flash.
    expect(
      run([`life:visual:loading\n\n\`\`\`life:visual\n${body}\n\`\`\`\n`])
    ).toStrictEqual(["block:visual"]);
    expect(
      run([`life:visual:loading\n\n\`\`\`life:visual\n${body}\n\`\`\``])
    ).toStrictEqual(["block:visual"]);

    // Mid-line prose, ordinary "life ..." prose, and life:msg: refs pass through untouched.
    expect(
      run([
        "Life is good.\n",
        "life is short.\n",
        "Check life:msg:whatsapp|1 for details.\n",
        "Use life:visual:loading inside prose.\n",
      ])
    ).toStrictEqual([
      "words:Life is good.",
      "words:life is short.",
      "words:Check life:msg:whatsapp|1 for details.",
      "words:Use life:visual:loading inside prose.",
    ]);

    // Trailing marker at EOF with no newline is stripped silently.
    expect(run(["Hello.\n", "life:visual:loading"])).toStrictEqual([
      "words:Hello.",
    ]);

    // Tool-boundary end() resets pendingVisualLoading and visualLoadingNotified so a later ordinary answer never reopens it.
    const events: string[] = [];
    const s = blockSplitter({
      block: (b) => {
        events.push(`block:${b.kind}`);
      },
      opening: (kind) => {
        events.push(`opening:${kind}`);
      },
      words: (w) => {
        if (w.trim()) events.push(`words:${w.trim()}`);
      },
    });
    s.push("life:visual:loading\n");
    s.end();
    s.push("Just a plain answer.\n");
    s.end();
    expect(events).toStrictEqual([
      "opening:visual",
      "words:Just a plain answer.",
    ]);
  });
});

test("a question asks, settles older ones, or both; never neither", () => {
  const isValid = (body: unknown) =>
    !("error" in parseBlock({ json: JSON.stringify(body), kind: "question" }));
  const answers = ["Train", "Car"];
  const settles = [{ entry: 812, how: "You bought the ticket" }];
  for (const ok of [
    { answers },
    { settles },
    { settles: [{ entry: 812 }] },
    { answers, recommended: "Car", settles },
  ]) {
    expect(isValid(ok)).toBe(true);
  }
  for (const bad of [
    {},
    { recommended: "Car" },
    { recommended: "Car", settles },
    { settles: [] },
    { settles: [812] },
    { settles: [{ entry: 812, why: "x" }] },
  ]) {
    expect(isValid(bad)).toBe(false);
  }
});

test("a question block explains answers or asks up to 4 questions, each told apart by its name", () => {
  const isValid = (body: unknown) =>
    !("error" in parseBlock({ json: JSON.stringify(body), kind: "question" }));
  const answers = [
    { answer: "16:40", why: "Arrives 19:05." },
    { answer: "18:40" },
  ];
  const train = { answers, name: "Train", question: "Which train?" };
  const hotel = { ...train, name: "Hotel", question: "Where to sleep?" };
  for (const ok of [
    { questions: [{ answers }] },
    { questions: [{ answers, recommended: "16:40", several: true }] },
    { questions: [train, hotel], settles: [{ entry: 8, name: "Car" }] },
  ]) {
    expect(isValid(ok)).toBe(true);
  }
  for (const bad of [
    { questions: [] },
    { questions: [train, train] },
    { questions: [train, { ...hotel, name: "train" }] },
    { questions: [train, { answers }] },
    { questions: [{ ...train, name: "Train: Friday" }] },
    { questions: [{ answers, recommended: "9:00" }] },
    { questions: [{ answers: answers.slice(1) }] },
    {
      questions: ["a", "b", "c", "d", "e"].map((name) => ({ ...train, name })),
    },
    { answers: ["Yes", "No"], questions: [train] },
    { questions: [train], recommended: "16:40" },
  ]) {
    expect(isValid(bad)).toBe(false);
  }
});

test("one answer written twice is no choice", () => {
  for (const body of [
    { answers: ["Yes", "Yes"] },
    {
      questions: [
        { answers: [{ answer: "Yes" }, { answer: "Yes", why: "Sure." }] },
      ],
    },
  ]) {
    expect(
      parseBlock({ json: JSON.stringify(body), kind: "question" })
    ).toHaveProperty("error");
  }
});

// Regression case question-named-plain-refused (23 Dec 2026): a live run wrote one plain question with its `name` and
// `question`, which says exactly what it means; refusing it drew words where the taps belonged.
test("an unambiguous spelling of a question is read into the shape the phone draws, and no looser", () => {
  const read = (body: unknown) =>
    parseBlock({ json: JSON.stringify(body), kind: "question" });
  const asked = "Which one should I go with for Friday?";
  const answers = ["Hafenblick, by the harbor", "Stadtgarten, by the park"];
  const tappable = answers.map((answer) => ({ answer }));
  expect(read({ answers, name: "Hotel", question: asked })).toEqual({
    body: {
      questions: [{ answers: tappable, name: "Hotel", question: asked }],
    },
    kind: "question",
  });
  expect(
    read({
      answers,
      recommended: answers[1],
      settles: [{ entry: 8 }],
      several: true,
    })
  ).toEqual({
    body: {
      questions: [
        { answers: tappable, recommended: answers[1], several: true },
      ],
      settles: [{ entry: 8 }],
    },
    kind: "question",
  });
  expect(
    read({ questions: [{ answers: [answers[0], { answer: answers[1] }] }] })
  ).toEqual({
    body: { questions: [{ answers: tappable }] },
    kind: "question",
  });
  for (const bad of [
    { answers, name: "Hotel", questions: [{ answers }] },
    { answers, name: "Hotel", recommended: "Neither" },
    { answers, name: "Hotel", why: "x" },
    { answers: answers.slice(1), question: asked },
    { name: "Hotel", question: asked },
    { questions: [{ answers: [1, 2] }] },
  ]) {
    expect(read(bad)).toHaveProperty("error");
  }
});
