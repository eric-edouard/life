import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

const system = "docs/design/system";
const app = "apps/voice/apps/ios/Life";
const lifeUI = "apps/voice/apps/ios/LifeUI";
const source = (file: string) =>
  readFileSync(join(LIFE_CODE_DIR, file), "utf8");
const { uiCopy } = await import(join(LIFE_CODE_DIR, system, "ui-copy.js"));
const { AskCard, DraftBlock, ItemRow, SentLine, StepsLine, TableBlock } =
  await import(join(LIFE_CODE_DIR, system, "index.js"));
const swiftCopy = source(`${lifeUI}/UICopy.swift`);
const swiftString = /static let (\w+) = "([^"]+)"/g;
const shared = Object.entries(uiCopy).filter(
  (pair): pair is [string, string] => typeof pair[1] === "string"
);

test("static words and the chat’s named slot match on both platforms", () => {
  expect(
    Object.fromEntries(
      [...swiftCopy.matchAll(swiftString)].map(([, k, v]) => [k, v])
    )
  ).toEqual(Object.fromEntries(shared));
  for (const [file, keys] of Object.entries({
    "DesignSystem/AskComponents": ["later"],
    "DesignSystem/SentLine": ["keep", "deleteForBoth", "undoing", "deleted"],
    "DesignSystem/StepsLine": ["thinking", "sending", "received", "queuedAsk"],
    "DesignSystem/TableBlock": ["total"],
    "Items/CardFullScreenView": ["queued"],
  })) {
    const text = source(`${app}/${file}.swift`).replace(comments, "");
    for (const key of keys) {
      expect(text, file).toContain(`UICopy.${key}`);
    }
  }
  expect(uiCopy.openChat("Sample")).toBe("Open in Sample");
  expect(swiftCopy).toContain(
    'openChat(_ app: String) -> String { "Open in \\(app)" }'
  );
});

const production =
  /\/(?:Fixtures|E2E)\/|(?:Previews?|Catalog(?:AdditionalSamples)?|UICopy)\.swift$|\/ui-copy\.js$/;
const comments = /^\s*\/\/.*$/gm;
test("new library and Swift literals cannot bypass the shared words", () => {
  for (const file of repoFiles(
    LIFE_CODE_DIR,
    [system, app, lifeUI],
    [".swift", ".js"]
  ).filter((f) => !production.test(f))) {
    const text = source(file).replace(comments, "");
    for (const [, word] of shared) {
      for (const literal of [JSON.stringify(word), `>${word}<`, `'${word}'`]) {
        expect(text.includes(literal), `${file}: ${word}`).toBe(false);
      }
    }
  }
});

test("queued, thinking, open-chat and Later render from the real state", () => {
  expect(ItemRow({ card: { title: "Sample" }, state: "queued" })).toContain(
    uiCopy.queued
  );
  expect(StepsLine({})).toContain(uiCopy.thinking);
  expect(
    DraftBlock({
      channel: "mail",
      openUrl: "mailto:sample@example.invalid",
      to: "Sample",
    })
  ).toContain('aria-label="Open in Mail"');
  const confirming = SentLine({ phase: "confirming" });
  for (const word of [uiCopy.keep, uiCopy.deleteForBoth]) {
    expect(confirming).toContain(word);
  }
  for (const [phase, key] of [
    ["undoing", "undoing"],
    ["undone", "deleted"],
  ] as const) {
    expect(SentLine({ phase })).toContain(uiCopy[key]);
  }
  expect(TableBlock({ columns: ["Count"], rows: [], total: "4" })).toContain(
    uiCopy.total
  );
  const later = new Date(2031, 3, 10, 17, 41);
  expect(AskCard({ later: later.toISOString(), state: "later" })).toContain(
    "17:41"
  );
  expect(AskCard({ state: "later" })).not.toContain("tomorrow");
});

// Life runs on a Mac or a Windows computer: the phone's words name "your computer", never the Mac. Swift files are
// checked inside string literals only (identifiers like `MacLink` and comments stay free); project.yml in any value.
const namesTheMac = /\bMac\b/;
const swiftLiteral = /"(?:[^"\\\n]|\\.)*"/g;
const yamlComments = /^\s*#.*$/gm;
const blockComments = /\/\*[\s\S]*?\*\//g;
test("the phone's words never name the Mac", () => {
  const ios = "apps/voice/apps/ios";
  const naming = repoFiles(
    LIFE_CODE_DIR,
    [app, lifeUI, `${ios}/Kit/Sources`, `${ios}/project.yml`],
    [".swift", ".yml"]
  ).flatMap((file) => {
    const text = source(file).replace(blockComments, "").replace(comments, "");
    const words = file.endsWith(".yml")
      ? [text.replace(yamlComments, "")]
      : (text.match(swiftLiteral) ?? []);
    return words
      .filter((word) => namesTheMac.test(word))
      .map((word) => `${file}: ${word}`);
  });
  expect(naming).toEqual([]);
});

// Messaging's own words and the errors its pages show (made-up chats in the catalog are other people's words).
const messagingCopy =
  /\/Messaging\/|MessagingSettings\.swift$|\/DesignSystem\/(?:Chat[^/]*|PageShell|AskParts)\.swift$|\/Items\/Notices\.swift$|\/MCPError\.swift$|\/LifeUI\/DraftBlock\.swift$/;
const straightApostrophe = /[A-Za-z]'[A-Za-z]/;
test("Messaging’s words take the curly apostrophe (didn’t, isn’t), never a straight one", () => {
  const straight = repoFiles(
    LIFE_CODE_DIR,
    [app, lifeUI, "apps/voice/apps/ios/Kit/Sources"],
    [".swift"]
  )
    .filter((file) => messagingCopy.test(file))
    .flatMap((file) =>
      source(file)
        .replace(comments, "")
        .split("\n")
        .filter((line) => !line.includes('#"'))
        .flatMap((line) => line.match(swiftLiteral) ?? [])
        .filter((literal) => straightApostrophe.test(literal))
        .map((literal) => `${file}: ${literal}`)
    );
  expect(straight).toEqual([]);
});
