import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AnswerBlock } from "./answer-blocks";
import {
  BLOCKS,
  blockRefsOf,
  blockSplitter,
  PHONE_PAGES,
  parseBlock,
  valueProblemOf,
} from "./answer-blocks";

const PHONE_PAGE_ENUM = /enum PhonePage\b[^}]*}/;
const PHONE_PAGE_CASES = /^\s*case ([^\n]+)/gm;
const GUIDE_PAGES = /a page of his phone \(([^)]+)\)/;

// The answer's blocks: a written value must be in its source whole, and no `life:` fence reaches his phone as words.
// Made-up receipts.

const SOURCE =
  "Bead House, 2026-11-20. Tila 19 bags, Half Tila 14 bags. Total 14,820 baht.";
const table = (rows: (string | number)[][]): AnswerBlock => ({
  body: { columns: ["Bead", "Bags"], from: "life:obs_000000000001", rows },
  kind: "table",
});

test('a number is matched whole: 820, 11 from a date, and "4,820" as text are not in a source that writes 14,820', () => {
  expect(valueProblemOf(table([["Tila", 19]]), SOURCE)).toBeUndefined();
  expect(valueProblemOf(table([["Total", 14_820]]), SOURCE)).toBeUndefined();
  expect(valueProblemOf(table([["Total", "14,820"]]), SOURCE)).toBeUndefined();
  expect(valueProblemOf(table([["Total", 820]]), SOURCE)).toBeDefined();
  expect(valueProblemOf(table([["Total", "4,820"]]), SOURCE)).toBeDefined();
  expect(valueProblemOf(table([["Day", 11]]), SOURCE)).toBeDefined();
  // A number keeps its sign: money in is never money out.
  expect(valueProblemOf(table([["Refund", "-4,820"]]), SOURCE)).toBeDefined();
  expect(valueProblemOf(table([["Refund", -14_820]]), SOURCE)).toBeDefined();
  expect(
    valueProblemOf(table([["Refund", -3]]), "Refund (-3 bags)")
  ).toBeUndefined();
  expect(
    valueProblemOf(table([["Bags", 3]]), "Refund (-3 bags)")
  ).toBeDefined();
  // Table string labels are relaxed (clear readable/translated labels pass); document keeps strict whole-word grounding.
  expect(valueProblemOf(table([["Half Tila", 14]]), SOURCE)).toBeUndefined();
  expect(
    valueProblemOf(table([["Coffee & Beads", 14]]), SOURCE)
  ).toBeUndefined();
  const doc = (lines: (string | number)[]): AnswerBlock => ({
    body: {
      from: "life:obs_000000000001",
      kind: "receipt",
      lines,
      title: "Bead House",
    },
    kind: "document",
  });
  expect(valueProblemOf(doc(["Half Tila 14 bags"]), SOURCE)).toBeUndefined();
  expect(valueProblemOf(doc(["alf Til 14"]), SOURCE)).toBeDefined();
});

/** What a splitter hears of `chunks`: its words and its blocks' kinds. */
function split(chunks: string[]) {
  const heard = { blocks: [] as string[], words: "" };
  const s = blockSplitter({
    block: (f, isOpen) => heard.blocks.push(isOpen ? `open ${f.kind}` : f.kind),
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
  expect(split(["Here ``", "`li", "fe:table\n", "Next."])).toEqual({
    blocks: [],
    words: "Here Next.",
  });
  // A marker that is no fence (mid-line) is dropped from the words; ordinary code stays.
  expect(split(["See ```life:table here\n```js\nx\n```\n"])).toEqual({
    blocks: [],
    words: "```js\nx\n```\n",
  });
});

test("a reply that ends on its closing fence, with no newline, is one closed block", () => {
  const got: { closed: boolean; kind: string }[] = [];
  const s = blockSplitter({
    block: (b, miss) => got.push({ closed: !miss, kind: b.kind }),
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
  for (const json of ['{"keys":["appear"]}', '{"aura":{}}']) {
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
  expect(cases.sort()).toEqual([...PHONE_PAGES].sort());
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

test("a which_person block of 2 to 4 faces is drawn on a phone of catalog 2, and dropped on one of catalog 1", () => {
  const json =
    '{"people":[{"name":"Ana Rivera","line":"Google contact"},{"name":"Ana Costa","line":"your sister"}]}';
  expect(parseBlock({ json, kind: "which_person" }, 2)).toEqual({
    body: {
      people: [
        { line: "Google contact", name: "Ana Rivera" },
        { line: "your sister", name: "Ana Costa" },
      ],
    },
    kind: "which_person",
  });
  expect(parseBlock({ json, kind: "which_person" }, 1)).toEqual({
    error: "kind",
  });
  // One face asks nothing, and a face's own fields are all it takes.
  expect(
    parseBlock(
      {
        json: '{"people":[{"name":"Ana","line":"Google contact"}]}',
        kind: "which_person",
      },
      2
    )
  ).toEqual({ error: "shape" });
  expect(
    parseBlock(
      {
        json: '{"people":[{"name":"Ana","line":"one"},{"name":"Bo","line":"two","ref":"life:person:1"}]}',
        kind: "which_person",
      },
      2
    )
  ).toEqual({ error: "shape" });
  // The same person twice asks nothing: each person once.
  expect(
    parseBlock(
      {
        json: '{"people":[{"name":"Ana","line":"one"},{"name":"Ana","line":"one"}]}',
        kind: "which_person",
      },
      2
    )
  ).toEqual({ error: "shape" });
});

/** The first catalog that draws a timeline, and the one before it. */
const TIMELINE_CATALOG = 4;
const BEFORE_TIMELINE = 3;

describe("timeline block", () => {
  test("a timeline of 2 to 20 dated rows is drawn on a phone of catalog 4 with its refs as life: refs, its states and stretches kept, and dropped on one of catalog 3", () => {
    const json = JSON.stringify({
      items: [
        { title: "Lease signed", when: "2026-10-01" },
        {
          ref: "msg:whatsapp|7",
          state: "waiting",
          stretch: "expected",
          title: "Deposit transfer",
          when: "2026-11-12T09:30",
        },
      ],
    });
    const drawn = parseBlock({ json, kind: "timeline" }, TIMELINE_CATALOG);
    expect(drawn).toStrictEqual({
      body: {
        items: [
          { title: "Lease signed", when: "2026-10-01" },
          {
            ref: "life:msg:whatsapp|7",
            state: "waiting",
            stretch: "expected",
            title: "Deposit transfer",
            when: "2026-11-12T09:30",
          },
        ],
      },
      kind: "timeline",
    });
    expect("error" in drawn ? [] : blockRefsOf(drawn)).toStrictEqual([
      "msg:whatsapp|7",
    ]);
    expect(
      parseBlock({ json, kind: "timeline" }, BEFORE_TIMELINE)
    ).toStrictEqual({ error: "kind" });
    // Newest first is still drawn: the phone puts the rows in time order.
    const reversed = JSON.stringify({
      items: [
        { title: "Second", when: "2026-11-02" },
        { title: "First", when: "2026-11-01" },
      ],
    });
    expect(
      parseBlock({ json: reversed, kind: "timeline" }, TIMELINE_CATALOG)
    ).toMatchObject({ kind: "timeline" });
  });
});

describe("timeline block's rows", () => {
  test("a timeline's `when` is his wall time, a date or a date and a minute: an instant, a bad date, one row, an unknown state or field is refused", () => {
    const withRow = (
      row: Record<string, unknown>
    ): ReturnType<typeof parseBlock> =>
      parseBlock(
        {
          json: JSON.stringify({
            items: [{ title: "Lease signed", when: "2026-10-01" }, row],
          }),
          kind: "timeline",
        },
        TIMELINE_CATALOG
      );
    for (const when of [
      "2026-11-12T09:30:00Z",
      "2026-11-12T09:30+07:00",
      "2026-13-01",
      "2026-11-12T24:00",
      "12 Nov",
    ]) {
      expect(withRow({ title: "Paid", when }), when).toStrictEqual({
        error: "shape",
      });
    }
    for (const state of ["success", "failure", "waiting", "cancelled"]) {
      expect(
        withRow({ state, title: "Paid", when: "2026-11-12" }),
        state
      ).toMatchObject({ kind: "timeline" });
    }
    for (const stretch of ["expected", "unclear"]) {
      expect(
        withRow({ stretch, title: "Paid", when: "2026-11-12" }),
        stretch
      ).toMatchObject({ kind: "timeline" });
    }
    // The retired `done`, a word outside the set, and a look instead of a meaning.
    for (const odd of [
      { state: "done" },
      { state: "late" },
      { stretch: "dashed" },
    ]) {
      expect(
        withRow({ ...odd, title: "Paid", when: "2026-11-12" }),
        JSON.stringify(odd)
      ).toStrictEqual({ error: "shape" });
    }
    expect(
      withRow({ icon: "pin", title: "Paid", when: "2026-11-12" })
    ).toStrictEqual({ error: "shape" });
    expect(
      parseBlock(
        {
          json: '{"items":[{"title":"Alone","when":"2026-11-12"}]}',
          kind: "timeline",
        },
        TIMELINE_CATALOG
      )
    ).toStrictEqual({ error: "shape" });
  });
});

describe("visual block", () => {
  const VISUAL_CATALOG = 5;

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
