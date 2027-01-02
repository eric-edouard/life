import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";

// The phone's views render; its stores fetch (apps/ios/AGENTS.md, docs/architecture.md). A chat file or
// quick suggestions read from a view under `Life/` fails here: the chat page's store (`ChatPageStore`) or
// `MessagingStore` reads them. `Life/Connector/` is `LifeStore`, a store. An image decoded in a view's `body` fails
// too: it is decoded once, off the main actor (`PictureCache.images`, a sticker's `load`).

const APP = "apps/ios/Life";
const STORES = `${APP}/Connector/`;
const STORE_READS = /\b(readChatFile|readQuickSuggestions)\s*\(/;
const DECODES = /\bUIImage\(data:/;
const BODY = /\bvar body: some View \{/;

const code = (text: string) => swiftCodeOf(text).split("\n");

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

const views = repoFiles(LIFE_CODE_DIR, [APP], [".swift"]).filter(
  (file) => !file.startsWith(STORES)
);
const drawn = repoFiles(LIFE_CODE_DIR, [APP, `${APP}UI`], [".swift"]);
const read = (file: string) => readFileSync(join(LIFE_CODE_DIR, file), "utf8");

test("no view under Life/ reads a chat file or quick suggestions", () => {
  const fetching = views.filter((file) => storeReadsIn(read(file)).length > 0);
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
  const decoding = drawn.filter((file) => decodesInBody(read(file)).length > 0);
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

describe("live dictation", () => {
  test("revisions keep shown words lit", () => {
    const preview = read(`${APP}/Field/DictationPreview.swift`);
    const heard = read(`${APP}UI/Chat/HeardWords.swift`);
    const reveal = read("apps/ios/Kit/Sources/Glance/WordReveal.swift");
    expect(preview).toContain("HeardWords(previous: heard, current: current)");
    expect(preview).toContain("HeardWordsText(");
    expect(heard).toContain(
      "WordReveal(previous: previous?.reveal, current: current)"
    );
    expect(reveal).toContain("shownCount = max(shown, tokens.count)");
    expect(reveal).toContain("tokens[firstNew].startIndex");
  });
  test("the preview follows the full transcript", () => {
    const preview = read(`${APP}/Field/DictationPreview.swift`);
    expect(preview).toContain(".defaultScrollAnchor(.bottom)");
    expect(preview).not.toContain(".truncationMode(");
  });
});
