import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";
import declared from "./ios-folder-references.json" with { type: "json" };

// The iPhone app is one Swift module, so the compiler lets any folder of `apps/ios/Life` use any other. Two locks:
// `DesignSystem/` names no type of another folder outside its gallery (strict: move the view, or pass it a value), and
// which folder names which is `ios-folder-references.json`, exactly. A new reference is the builder's call, made
// visible in the diff; one nothing uses any more goes. Types only: a member an extension adds has no owner here.
const APP = "apps/ios/Life/";
const SHARED = "DesignSystem";
const GALLERY = `${SHARED}/Catalog/`;
const TOP_LEVEL_TYPE =
  /^(?:(?:@\w+(?:\([^)\n]*\))?|public|internal|final|nonisolated|indirect)\s+)*(?:struct|class|enum|actor|protocol|typealias)\s+(\w+)/gmu;
/** A type's own name, never a member's (`Glyph.Mark`). */
const TYPE_NAME = /(?<![\w.])[A-Z]\w*/gu;

/** Words on screen are no reference; a string with an interpolation is kept whole. */
const PLAIN_STRING = /"[^"\\\n]*"/gu;

const folderOf = (file: string) => file.split("/", 1)[0] ?? "";

interface Reference {
  file: string;
  from: string;
  to: string;
  type: string;
}

/** Each type of another folder a file names, the gallery's aside: it shows every folder's views. Pure. */
function referencesOf(sources: Record<string, string>): Reference[] {
  const code = Object.entries(sources).map(
    ([file, text]) =>
      [file, swiftCodeOf(text).replace(PLAIN_STRING, '""')] as const
  );
  const owner = new Map<string, string>();
  for (const [file, text] of code) {
    for (const [, type = ""] of text.matchAll(TOP_LEVEL_TYPE)) {
      owner.set(type, folderOf(file));
    }
  }
  return code
    .filter(([file]) => !file.startsWith(GALLERY))
    .flatMap(([file, text]) => {
      const from = folderOf(file);
      return [...new Set(text.match(TYPE_NAME))].flatMap((type) => {
        const to = owner.get(type);
        return to === undefined || to === from
          ? []
          : [{ file, from, to, type }];
      });
    });
}

/** What `DesignSystem/` names of a feature. Pure. */
const featuresInShared = (references: Reference[]) =>
  references
    .filter(({ from }) => from === SHARED)
    .map(({ file, to, type }) => `${file} names ${to}'s ${type}`);

/** Which feature folders each folder names; anything may use the design system. Pure. */
function foldersNamedOf(references: Reference[]) {
  const named: Record<string, string[]> = {};
  for (const { from, to } of references) {
    if (from !== SHARED && to !== SHARED && !(named[from] ?? []).includes(to)) {
      named[from] = [...(named[from] ?? []), to].sort();
    }
  }
  return named;
}

const references = referencesOf(
  Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, [APP], [".swift"]).map((file) => [
      file.slice(APP.length),
      readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
    ])
  )
);

test("ios-design-system-names-no-feature: a shared view takes values, never a feature's type", () => {
  expect(featuresInShared(references)).toEqual([]);
});

test("ios-folder-references: which feature folder names which is declared", () => {
  expect(foldersNamedOf(references)).toEqual(declared);
});

test("shared route content does not name the shell that places it", () => {
  const content = swiftCodeOf(
    readFileSync(`${LIFE_CODE_DIR}/${APP}Root/RoutePageContent.swift`, "utf8")
  );
  expect(content).not.toMatch(
    /\b(?:RootView|OverlayPage|OutsideThreadDoor|PageTransition|PhoneControls|TabStack|TabView|NavigationStack|WindowGroup)\b/u
  );
});

test("a made-up wrong reference is caught, and only a real one", () => {
  const found = referencesOf({
    "DesignSystem/Badge.swift":
      'struct Badge: View {\n  let row: ChatRow\n}\n// ChatPage is only a comment\nlet words = "ChatPage"',
    "DesignSystem/Catalog/Samples.swift": "let sample = ChatRow()",
    "Messaging/ChatPage.swift": "struct ChatPage: View { var b: Badge }",
    "Messaging/ChatRow.swift":
      "@MainActor final class ChatRow {\n  struct Mark {}\n}",
    "Thread/ThreadView.swift":
      "struct ThreadView: View {\n  let page = ChatPage()\n  let mark: Glyph.ChatRow\n}",
  });
  expect(featuresInShared(found)).toEqual([
    "DesignSystem/Badge.swift names Messaging's ChatRow",
  ]);
  expect(foldersNamedOf(found)).toEqual({ Thread: ["Messaging"] });
});
