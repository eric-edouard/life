import { expect, test } from "bun:test";
import { BLOCKS, type BlockKind } from "@life/server/src/records/answer-blocks";
import { previewPropsOf, sampleItem } from "../apps/design/src/shown-kind";
import { readShownKindPages } from "./shown-kinds";

const library = require("../docs/design/system/index.js") as Partial<
  Record<string, (props: unknown) => string>
>;
const pages = readShownKindPages();
const BAD_HTML = /undefined|\[object Object\]|life:(?:file|move|dec_)/;
const draw = (kind: BlockKind, body: unknown) => {
  const page = pages.find((p) => p.kind === `answer block: ${kind}`);
  const value = BLOCKS[kind].body.parse(body);
  const render = library[page?.entry.component ?? ""];
  if (!render) {
    throw new Error(`No renderer for ${kind}`);
  }
  const html = render(previewPropsOf(`answer block: ${kind}`, value));
  expect(html).not.toMatch(BAD_HTML);
  return html;
};

test("every library answer sample renders meaningful HTML", () => {
  for (const page of pages.filter(
    (p) => p.kind.startsWith("answer block: ") && p.entry.component
  )) {
    expect(
      draw(page.kind.slice("answer block: ".length) as BlockKind, page.example)
        .length
    ).toBeGreaterThan(0);
  }
});

test("table handles one, two and four columns, one to forty rows, with zero, negative and absent totals", () => {
  for (const width of [1, 2, 4]) {
    for (const height of [1, 40]) {
      const columns = Array.from({ length: width }, (_, i) => `Column ${i}`);
      const rows = Array.from({ length: height }, (_, i) =>
        Array.from({ length: width }, () => -i)
      );
      const from = "life:obs_000000000001";
      const total = rows.reduce((sum, r) => sum + (r[width - 1] ?? 0), 0);
      const html = draw("table", { columns, from, rows, total });
      expect(html.match(/<tr\b/g)).toHaveLength(height + 2);
      expect(html).toContain(`<td>${total}</td>`);
      expect(draw("table", { columns, from, rows })).not.toContain("xtot");
    }
  }
  const longest = "x".repeat(200);
  const rows = Array.from({ length: 40 }, () => new Array(4).fill(longest));
  const html = draw("table", {
    columns: ["A", "B", "C", "D"],
    from: "life:obs_000000000001",
    rows,
  });
  expect(html.match(new RegExp(longest, "g"))).toHaveLength(160);
});

test("items resolve only held refs, never draw raw IDs as titles", () => {
  const missing = "life:dec_ffffffffffff";
  const renderItems = library.ItemsBlock;
  if (!renderItems) {
    throw new Error("No ItemsBlock renderer");
  }
  expect(renderItems([missing, missing.slice(5)])).toBe("");
  expect(draw("items", [missing])).toBe("");
  for (const count of [1, 8]) {
    const refs = Array.from({ length: count }, (_, i) =>
      i === 0 ? sampleItem.ref : `life:dec_${i.toString().padStart(12, "1")}`
    );
    const html = draw("items", refs);
    expect(html).toContain("Ask Kit");
    expect(html.match(/class="a-dec/g)).toHaveLength(1);
    expect(html).not.toContain("dec_");
  }
});

test("unknown settings (including prototype names) are omitted, explicit offers still draw", () => {
  const keys = ["not-a-setting", "constructor", "toString", "__proto__"];
  expect(draw("settings", { keys })).not.toContain('role="switch"');
  expect(draw("settings", { keys: [] })).not.toContain('role="switch"');
  const html = draw("settings", {
    keys: [...keys, "faceid"],
    offer: { key: "custom", label: "Keep quiet?" },
  });
  expect(html.match(/role="switch"/g)).toHaveLength(2);
  expect(html).toContain("Keep quiet?");
  expect(
    draw("settings", { keys: new Array(20).fill("unknown") })
  ).not.toContain('role="switch"');
});

test("question and person choices preserve every answer at their bounds, escaping text", () => {
  for (const count of [2, 4]) {
    const answers = Array.from({ length: count }, (_, i) => `Choice <${i}>`);
    expect(draw("question", { answers }).match(/<button/g)).toHaveLength(count);
    expect(draw("question", { answers, recommended: answers[0] })).toContain(
      "Choice &lt;0&gt;"
    );
    const people = answers.map((name) => ({ line: "A contact", name }));
    expect(draw("which_person", { people }).match(/<button/g)).toHaveLength(
      count
    );
  }
});

test("optional document total and phrase recipient, long valid place and phrase", () => {
  const doc = {
    ...BLOCKS.document.example,
    lines: new Array(8).fill("<receipt>"),
  };
  expect(draw("document", doc).match(/&lt;receipt&gt;/g)).toHaveLength(8);
  const { total, ...withoutTotal } = doc;
  expect(draw("document", withoutTotal)).not.toContain(`<b>${total}</b>`);
  const phrase = { lang: "en", mine: "m".repeat(400), text: "t".repeat(280) };
  expect(draw("phrase", phrase)).toContain(phrase.text);
  expect(draw("phrase", { ...phrase, to: "a contact" })).toContain(phrase.mine);
  const address = "A".repeat(300);
  expect(draw("place", { address, name: "N".repeat(120) })).toContain(address);
});
