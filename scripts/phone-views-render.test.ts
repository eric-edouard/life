import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The phone's views render; its stores fetch (apps/voice/apps/ios/AGENTS.md, docs/architecture.md). A chat file or
// quick suggestions read from a view under `Life/` fails here: the chat page's store (`ChatPageStore`) or
// `MessagingStore` reads them. `Life/Connector/` is `LifeStore`, a store. An image decoded in a view's `body` fails
// too: it is decoded once, off the main actor (`PictureCache.images`, a sticker's `load`).

const APP = join(import.meta.dir, "../apps/voice/apps/ios/Life");
const STORES = "Connector/";
const STORE_READS = /\b(readChatFile|readQuickSuggestions)\s*\(/;
const DECODES = /\bUIImage\(data:/;
const BODY = /\bvar body: some View \{/;

const code = (text: string) =>
  text.split("\n").filter((line) => !line.trim().startsWith("//"));

/** The lines of a view file that fetch what a store should. */
function storeReadsIn(text: string): string[] {
  return code(text).filter((line) => STORE_READS.test(line));
}

/** The lines of every view `body` in a file that decode an image. */
function decodesInBody(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  for (const line of code(text)) {
    if (depth === 0 && !BODY.test(line)) {
      continue;
    }
    if (depth > 0 && DECODES.test(line)) {
      found.push(line.trim());
    }
    depth += (line.match(/{/g) ?? []).length - (line.match(/}/g) ?? []).length;
    if (depth < 0) {
      depth = 0;
    }
  }
  return found;
}

const views = [...new Glob("**/*.swift").scanSync(APP)]
  .filter((file) => !file.startsWith(STORES))
  .sort();
const drawn = [
  ...new Glob("**/*.swift").scanSync(APP),
  ...[...new Glob("**/*.swift").scanSync(join(APP, "../LifeUI"))].map(
    (file) => `../LifeUI/${file}`
  ),
].sort();

test("no view under Life/ reads a chat file or quick suggestions", () => {
  const fetching = views.filter(
    (file) => storeReadsIn(readFileSync(join(APP, file), "utf8")).length > 0
  );
  expect(fetching).toEqual([]);
});

test("the scan refuses a view that fetches, and passes one naming the read in a comment", () => {
  expect(
    storeReadsIn(
      "    let data = try await life.messaging.readChatFile(token: t, form: .thumb)"
    )
  ).toHaveLength(1);
  expect(
    storeReadsIn(
      "    try await api.readQuickSuggestions(pushId: id, for: target)"
    )
  ).toHaveLength(1);
  expect(
    storeReadsIn(
      "    /// Reads the note's bytes (`readChatFile(token:form:)`)."
    )
  ).toEqual([]);
});

test("no view body decodes an image", () => {
  const decoding = drawn.filter(
    (file) => decodesInBody(readFileSync(join(APP, file), "utf8")).length > 0
  );
  expect(decoding).toEqual([]);
});

test("the decode scan refuses UIImage(data:) in a body, not in a function beside it", () => {
  const view = [
    "struct Face: View {",
    "    var body: some View {",
    "        if let image = UIImage(data: data) { Image(uiImage: image) }",
    "    }",
    "    static func decoded(_ data: Data) -> UIImage? { UIImage(data: data) }",
    "}",
  ].join("\n");
  expect(decodesInBody(view)).toEqual([
    "if let image = UIImage(data: data) { Image(uiImage: image) }",
  ]);
});
