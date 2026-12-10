import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The phone's views render; its stores fetch (apps/voice/apps/ios/AGENTS.md, docs/architecture.md). A chat file or
// quick suggestions read from a view under `Life/` fails here: the chat page's store (`ChatPageStore`) or
// `MessagingStore` reads them. `Life/Connector/` is `LifeStore`, a store.

const APP = join(import.meta.dir, "../apps/voice/apps/ios/Life");
const STORES = "Connector/";
const STORE_READS = /\b(readChatFile|readQuickSuggestions)\s*\(/;

const code = (text: string) =>
  text.split("\n").filter((line) => !line.trim().startsWith("//"));

/** The lines of a view file that fetch what a store should. */
function storeReadsIn(text: string): string[] {
  return code(text).filter((line) => STORE_READS.test(line));
}

const views = [...new Glob("**/*.swift").scanSync(APP)]
  .filter((file) => !file.startsWith(STORES))
  .sort();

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
