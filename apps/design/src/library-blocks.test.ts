import { expect, test } from "bun:test";
import { join } from "node:path";

const {
  AskCard,
  CardNotification,
  DocumentBlock,
  EdgeView,
  DraftBlock,
  ItemRow,
  ItemsBlock,
  LiveSettingsBlock,
  TableBlock,
} = await import(join(import.meta.dir, "../../../docs/design/system/index.js"));

test("a total occupies exactly the table's columns, including a single column", () => {
  for (const columns of [
    ["Cost"],
    ["Name", "Cost"],
    ["Name", "Pack", "Unit", "Cost"],
  ]) {
    const props = { columns, rows: [columns.map(() => "Sample")] };
    expect(TableBlock(props)).not.toContain("xtot");
    const html = TableBlock({ ...props, total: "4 < 5" });
    const total = html.slice(html.lastIndexOf('<tr class="xtot">'));
    expect(total.match(/<td>/g)).toHaveLength(columns.length);
    expect(total).toContain("Total");
    expect(total).toContain("4 &lt; 5");
  }
});

test("the settings preview draws only recognized keys and explicitly composed rows", () => {
  const html = LiveSettingsBlock({
    keys: ["unknown", "constructor", "layout", "faceid", "quiet"],
  });
  expect(html).toContain('aria-pressed="true">Pager');
  expect(html).toContain(
    'aria-checked="false" aria-label="Face ID before Send"'
  );
  for (const key of ["unknown", "constructor", "quiet"]) {
    expect(html).not.toContain(key);
  }
  expect(
    LiveSettingsBlock({ rows: [{ title: "Custom switch", value: true }] })
  ).toContain("Custom switch");
});

test("a document prints its label and copied lines without exposing its reference", () => {
  const html = DocumentBlock({
    from: "life:sample",
    kind: "receipt",
    lines: ["Ink < 5"],
    title: "Stationery",
    total: "4",
  });
  expect(html).toContain("Receipt");
  expect(html).toContain("Ink &lt; 5");
  expect(html).not.toContain("life:sample");
});

const card = {
  options: [
    { id: "answer", label: "Use blue" },
    { id: "later", label: "Later" },
  ],
  question: "Which ink?",
  title: "Choose ink",
};

test("one resolved answerable item opens with one header and one Later", () => {
  const html = ItemsBlock(["life:missing", { card, state: "needs_you" }]);
  expect(html.match(/Choose ink/g)).toHaveLength(1);
  expect(html.match(/>Later</g)).toHaveLength(1);
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain("Use blue");
  expect(html).not.toContain("life:missing");
  expect(ItemsBlock(["life:missing"])).toBe("");
  for (const recommendation of ["later", "missing"]) {
    expect(
      AskCard({ ...card, recommended: recommendation }).match(/>Later</g)
    ).toHaveLength(1);
  }
});

test("closed and busy items cannot preview an available answer", () => {
  for (const state of [
    "later",
    "under_way",
    "waiting_on_someone",
    "settled",
    "outdated",
    "queued",
  ]) {
    const html = ItemRow({ card, isOpen: true, state });
    expect(html).not.toContain("Use blue");
    if (state !== "under_way") {
      expect(html).not.toContain("aria-expanded");
    }
  }
  expect(ItemRow({ card, state: "needs_you" })).not.toContain("Use blue");
});

test("a folded task alone offers Later, and an Undo requires an actual capability", () => {
  const task = {
    card: { ...card, needs: [{ kind: "account", number: "sample" }] },
    state: "needs_you",
  };
  expect(ItemRow(task)).toContain(">Later<");
  expect(ItemRow({ ...task, isCurrent: false })).not.toContain(">Later<");
  expect(ItemRow({ card, state: "needs_you" })).not.toContain(">Later<");
  expect(
    ItemRow({ card: { sent: {}, title: "Posted", undo: {} }, state: "settled" })
  ).toContain(">Undo<");
  expect(
    ItemRow({ card: { sent: {}, title: "Posted" }, state: "settled" })
  ).not.toContain(">Undo<");
  expect(
    ItemRow({
      card,
      estimate: "About 5 min",
      progress: 0.5,
      state: "under_way",
    })
  ).toContain("About 5 min");
});

test("a card draws the data supplied for each typed need", () => {
  const needs = [
    { kind: "account", number: "ABC", scheme: "iban" },
    { currency: "USD", kind: "amount", value: 5 },
    { kind: "access", steps: [{ status: "done", text: "Enable access" }] },
    { kind: "app", name: "Notebook", url: "https://example.invalid/app" },
    {
      actor: "sample/task",
      estimateUsd: 1,
      input: { item: "ink" },
      kind: "apify",
      maxUsd: 2,
      what: "Find blue ink",
    },
    {
      kind: "event",
      reminders: [0, 60],
      start: "2026-01-22T10:00:00Z",
      title: "Printing",
    },
    { kind: "link", url: "https://example.invalid/web", vendor: "Stationery" },
    {
      address: "1 Paper Street",
      appleMapsUrl: "https://example.invalid/map",
      kind: "place",
      name: "Shop",
    },
    { kind: "qr", source: "Printed quote" },
    { kind: "text", text: "Reference 42" },
  ];
  const html = AskCard({
    ...card,
    draft: { text: "Proceed", to: "Sam" },
    needs,
  });
  for (const word of [
    "IBAN",
    "5 USD",
    "Enable access",
    "Notebook",
    "at most $2",
    "1 h before",
    "Stationery",
    "1 Paper Street",
    "Printed quote",
    "Reference 42",
  ]) {
    expect(html).toContain(word);
  }
  expect(html).not.toContain("undefined");
});

test("the chat shows typed attachments, links only a real destination, and distinguishes sent drafts", () => {
  const draft = {
    file: { name: "ink.pdf" },
    text: "Blue please",
    to: "Stationery",
  };
  const pending = DraftBlock(draft);
  expect(pending).toContain("ink.pdf");
  expect(pending).toContain("cb-cd");
  expect(pending).not.toContain("<a ");
  const sent = DraftBlock({
    ...draft,
    delivery: "handed",
    openUrl: "https://example.invalid/chat",
  });
  expect(sent).toContain('href="https://example.invalid/chat"');
  expect(sent).toContain("cb-sent");
  expect(sent).not.toContain("cb-cd");
});

test("mail and chat keep the quoted message, mentions, and named recipients", () => {
  const mail = DraftBlock({
    cc: "archive@example.invalid",
    from: "ink@example.invalid",
    subject: "Order",
    text: "Proceed",
    to: "Shop",
  });
  for (const word of [
    "archive@example.invalid",
    "ink@example.invalid",
    "Order",
    "Proceed",
    "Shop",
  ]) {
    expect(mail).toContain(word);
  }
  const chat = DraftBlock({
    mentions: [{ name: "Al" }],
    quoted: { sender: "Sam", text: "<ink>" },
    text: "@Alba and @Al",
    to: "Shop",
  });
  expect(chat).toContain("@Alba and <strong>@Al</strong>");
  expect(chat).toContain("Sam · &lt;ink&gt;");
});

test("notification shows one eligible main answer, Later, and the full draft", () => {
  const draft = {
    file: { name: "ink.pdf" },
    text: "Blue please",
    to: "Stationery",
  };
  const options = [
    { id: "who", label: "Choose person", takes: "person" },
    { id: "send", label: "Send", outgoing: true },
    { id: "other", label: "Skip" },
  ];
  const html = CardNotification({
    ...card,
    draft,
    options,
    recommended: "send",
  });
  expect(html.match(/<button/g)).toHaveLength(2);
  for (const label of [
    "Stationery",
    "ink.pdf",
    "Blue please",
    "Send",
    "Later",
  ]) {
    expect(html).toContain(label);
  }
  for (const label of ["Choose person", "Skip"]) {
    expect(html).not.toContain(label);
  }
  expect(
    CardNotification({ ...card, confirm: ["recipient"], draft, options })
  ).not.toContain(">Send<");
  expect(
    CardNotification({ ...card, draft, options, recommended: "who" })
  ).not.toContain(">Send<");
});

test("the edge draws the saved aura on both bands and holds its phase while still", async () => {
  const { AURA } = await import("../../../apps/server/src/core/aura-fixture");
  const aura = { ...AURA, colour: 6 };
  const html = EdgeView({ aura, landed: true, state: "working" });
  for (const part of [
    "s-work landed",
    "--aura-teal",
    "--halo-swell-opacity:0.93",
    "--halo-line:1px",
    "--halo-glow:22px",
    "--halo-period2:2.5s",
  ]) {
    expect(html).toContain(part);
  }
  expect(html.match(/class="up"/g)).toHaveLength(2);
  expect(EdgeView({ aura, state: "still" })).toContain("--halo-play:paused");
});
