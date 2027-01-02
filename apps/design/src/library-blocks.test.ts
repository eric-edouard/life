import { expect, test } from "bun:test";
import { join } from "node:path";

type Renderer = (input: unknown) => string;

const isRenderer = (value: unknown): value is Renderer =>
  typeof value === "function";

const systemLibrary: unknown = await import(
  join(import.meta.dir, "../../../docs/design/system/index.js")
);
const rendererOf = (name: string): Renderer => {
  if (
    typeof systemLibrary !== "object" ||
    systemLibrary === null ||
    !(name in systemLibrary)
  ) {
    throw new Error(`Missing design system export: ${name}`);
  }
  const value: unknown = Reflect.get(systemLibrary, name);
  if (!isRenderer(value)) {
    throw new Error(`Design system export ${name} is not a function`);
  }
  return value;
};
const AskCard = rendererOf("AskCard");
const CardNotification = rendererOf("CardNotification");
const DraftView = rendererOf("DraftView");
const ItemRow = rendererOf("ItemRow");
const ItemsBlock = rendererOf("ItemsBlock");
const SettingsAnswerBlock = rendererOf("SettingsAnswerBlock");

test("the settings preview draws only recognized keys and explicitly composed rows", () => {
  const html = SettingsAnswerBlock({
    keys: ["unknown", "constructor", "appear", "aura", "quiet"],
  });
  expect(html).toContain('aria-pressed="true">Auto');
  for (const key of ["unknown", "constructor", "aura", "quiet", "Halo"]) {
    expect(html).not.toContain(key);
  }
  expect(
    SettingsAnswerBlock({ rows: [{ title: "Custom switch", value: true }] })
  ).toContain("Custom switch");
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
    expect(state === "under_way" || !html.includes("aria-expanded")).toBe(true);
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
  const pending = DraftView(draft);
  expect(pending).toContain("ink.pdf");
  expect(pending).toContain("cb-cd");
  expect(pending).not.toContain("<a ");
  const sent = DraftView({
    ...draft,
    delivery: "handed",
    openUrl: "https://example.invalid/chat",
  });
  expect(sent).toContain('href="https://example.invalid/chat"');
  expect(sent).toContain("cb-sent");
  expect(sent).not.toContain("cb-cd");
});

test("mail and chat keep the quoted message, mentions, and named recipients", () => {
  const mail = DraftView({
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
  const chat = DraftView({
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
