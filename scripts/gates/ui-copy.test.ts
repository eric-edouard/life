import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";
import { z } from "zod";

import { swiftCodeOf } from "./gate-source.test";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const system = "docs/design/system";
const app = "apps/ios/Life";
const lifeUi = "apps/ios/LifeUI";
// Every phone target a person sees: the app, its card framework, the Watch, the widgets, the expanded notification, the share sheet.
const phoneDirs = [
  app,
  lifeUi,
  ...["Watch", "Widgets", "NotificationContent", "Share", "Shared"].map(
    (dir) => `apps/ios/${dir}`
  ),
];
const source = (file: string) =>
  readFileSync(join(LIFE_CODE_DIR, file), "utf8");
type UiCopyModule = Record<string, unknown> & {
  openChat: (app: string) => string;
};
const isUiCopy = (v: unknown): v is UiCopyModule =>
  isObject(v) && typeof v.openChat === "function";
const rawCopyModule: unknown = await import(
  join(LIFE_CODE_DIR, system, "ui-copy.js")
);
const rawUiCopy = isObject(rawCopyModule) ? rawCopyModule.uiCopy : undefined;
if (!isUiCopy(rawUiCopy)) {
  throw new TypeError("Invalid ui-copy module");
}
const uiCopy: UiCopyModule = rawUiCopy;
const swiftCopy = source(`${lifeUi}/UICopy.swift`);
const swiftString = /static let (\w+)\s*=\s*"([^"]+)"/g;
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
    "DesignSystem/SentLine": [
      "keep",
      "unsendForEveryone",
      "undoing",
      "deleted",
    ],
    "Items/AnswerPills": ["later"],
    "Items/CardFullScreenView": ["queued"],
    "DesignSystem/StepsLine": ["thinking", "sending", "received", "queuedAsk"],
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
    [system, ...phoneDirs],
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

// Life runs on a Mac or a Windows computer: the phone's words name "your computer", never the Mac. Swift files are
// checked inside string literals only (identifiers like `MacLink` and comments stay free); project.yml in any value.
const namesTheMac = /\bMac\b/;
const swiftLiteral = /"(?:[^"\\\n]|\\.)*"/g;
const yamlComments = /^\s*#.*$/gm;
const blockComments = /\/\*[\s\S]*?\*\//g;
test("the phone's words never name the Mac", () => {
  const ios = "apps/ios";
  const naming = repoFiles(
    LIFE_CODE_DIR,
    [
      app,
      lifeUi,
      `${ios}/Kit/Sources`,
      `${ios}/LifeWire/Sources`,
      `${ios}/project.yml`,
    ],
    [".swift", ".yml"]
  ).flatMap((file) => {
    // XcodeGen excludes these sources from every iPhone build (ios-destinations.test.ts).
    if (file.startsWith(`${app}/`) && file.includes("/Mac/")) return [];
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

// The owner's rule (19 Dec 2026): no one is sent to a pendant maker's app; Life updates the pendant itself or says it
// can't use it. Naming that app as what holds the link ("its own Omi or Limitless app") is not that.
const holdsTheLink =
  /\bits own (?:Omi|Limitless)(?: or (?:Omi|Limitless))? app\b/gi;
const namesTheMakersApp =
  /\b(?:Omi|Limitless)(?:['’]s?)?(?: (?:own|iOS|iPhone|companion|official|mobile))? app\b/i;
const sendsToTheMakersApp = (word: string) =>
  namesTheMakersApp.test(word.replace(holdsTheLink, ""));
test("the phone's words never send anyone to Omi's or Limitless's app", () => {
  const ios = "apps/ios";
  expect(sendsToTheMakersApp("Update it in the Omi app")).toBe(true);
  expect(sendsToTheMakersApp("save it in Omi’s app first")).toBe(true);
  expect(sendsToTheMakersApp("open Omi's own app")).toBe(true);
  expect(sendsToTheMakersApp("the Limitless' companion app")).toBe(true);
  expect(
    sendsToTheMakersApp(
      "another phone or app (often its own Omi or Limitless app) holds it"
    )
  ).toBe(false);
  const sending = repoFiles(
    LIFE_CODE_DIR,
    [app, lifeUi, `${ios}/Kit/Sources`],
    [".swift"]
  ).flatMap((file) =>
    (
      source(file)
        .replace(blockComments, "")
        .replace(comments, "")
        .match(swiftLiteral) ?? []
    )
      .filter(sendsToTheMakersApp)
      .map((word) => `${file}: ${word}`)
  );
  expect(sending).toEqual([]);
});

// Product words and errors; the four moved authentication files stay byte-identical apart from imports.
// Their pre-existing protocol/error wording is covered by the auth move proof, never rewritten during this split.
const frozenAuthentication =
  /\/LifeTransport\/(?:OAuth|LifeToken|Credentials|WebAddressProof)\.swift$/;
const straightApostrophe = /[A-Za-z]'[A-Za-z]/;
test("phone-ui-copy-curly-apostrophes: shown words use curly apostrophes", () => {
  expect(straightApostrophe.test("It isn't here")).toBe(true);
  expect(straightApostrophe.test('"It isn’t here"')).toBe(false);
  const straight = repoFiles(
    LIFE_CODE_DIR,
    [
      ...phoneDirs,
      "apps/ios/NotificationService",
      "apps/ios/Kit/Sources",
      "apps/ios/LifeWire/Sources",
    ],
    [".swift"]
  )
    .filter(
      (file) =>
        file.endsWith(".swift") &&
        !notShown.test(file) &&
        !frozenAuthentication.test(file)
    )
    .flatMap((file) =>
      source(file)
        .replace(comments, "")
        .split("\n")
        .filter(
          (line) =>
            !(
              line.includes('#"') ||
              line.includes("public static let heading =") ||
              line.includes("preconditionFailure(")
            )
        )
        .flatMap((line) => line.match(swiftLiteral) ?? [])
        .filter((literal) => straightApostrophe.test(literal))
        .map((literal) => `${file}: ${literal}`)
    );
  expect(straight).toEqual([]);
});

// A word he sees is owned once: in `UICopy`, `PhoneCopy` or one file. A literal starting with a capital (an identifier
// like `CFBundleVersion` aside) in two files is a repeat; today's are capped (`ui-copy-repeats.json`), each fix lowers
// its count, and a new one fails. Catalog, previews, test fixtures and accessibility ids are not shown words.
const notShown =
  /\/(?:Catalog|E2E|Fixtures)\/|(?:Previews?|AccessibilityIDs|UICopy|PhoneCopy)\.swift$/;
const quoted = /"((?:[^"\\\n]|\\[^(])*)"/g;
const capitalFirst = /^[A-Z]/;
const hasWords = /[a-z…]/;
const identifier = /^[A-Z]+[a-z]+[A-Z]\S*$/;
const shownWordsOf = (swift: string) =>
  [
    ...swiftCodeOf(swift)
      .replaceAll(/^.*@Parameter\(title:.*$/gm, "")
      .replaceAll(/^\s*static let title: LocalizedStringResource.*$/gm, "")
      .matchAll(quoted),
  ]
    .flatMap(([, word]) => (word === undefined ? [] : [word]))
    .filter(
      (word) =>
        capitalFirst.test(word) && hasWords.test(word) && !identifier.test(word)
    );
const repeatsOf = (files: Record<string, string>) => {
  const where = new Map<string, Set<string>>();
  for (const [file, swift] of Object.entries(files)) {
    for (const word of shownWordsOf(swift)) {
      where.set(word, (where.get(word) ?? new Set()).add(file));
    }
  }
  return Object.fromEntries(
    [...where]
      .filter(([, in_]) => in_.size > 1)
      .map(([word, in_]) => [word, in_.size] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1))
  );
};
const phoneSwift = () =>
  Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, phoneDirs, [".swift"])
      .filter((file) => !notShown.test(file))
      .map((file) => [file, source(file)])
  );

listedTest(
  "a word the phone shows is owned once; today's repeats only shrink",
  () => {
    expect(
      repeatsOf({
        "a.swift": 'Text("Pair again")  // "Not this"',
        "b.swift":
          'Button("Pair again") { }; Text("Only \\(here)"); let k = "CFBundleVersion"',
        "c.swift": 'Text("CFBundleVersion"); Text("Only \\(here)")',
      })
    ).toEqual({ "Pair again": 2 });
    const capped = z
      .record(z.string(), z.number())
      .parse(JSON.parse(source("scripts/gates/ui-copy-repeats.json")));
    expect(repeatsOf(phoneSwift())).toEqual(capped);
  }
);

// The owner's pick (10 Dec): "Mark as read" and "Mark as unread" everywhere, from `UICopy`.
const retiredMarks = /^Mark (?:un)?read$/;
test("the chat marks say Mark as read and Mark as unread, never Mark read", () => {
  const refused = (files: Record<string, string>) =>
    Object.entries(files).flatMap(([file, swift]) =>
      [
        ...swiftCodeOf(swift)
          .replaceAll(/^.*@Parameter\(title:.*$/gm, "")
          .replaceAll(/^\s*static let title: LocalizedStringResource.*$/gm, "")
          .matchAll(quoted),
      ].flatMap(([, word]) =>
        word !== undefined && retiredMarks.test(word)
          ? [`${file}: ${word}`]
          : []
      )
    );
  expect(refused({ "a.swift": '(isInMenu ? "Mark read" : "Read")' })).toEqual([
    "a.swift: Mark read",
  ]);
  expect(refused(phoneSwift())).toEqual([]);
  expect(swiftCopy).toContain('markAsRead = "Mark as read"');
  expect(swiftCopy).toContain('markAsUnread = "Mark as unread"');
});
