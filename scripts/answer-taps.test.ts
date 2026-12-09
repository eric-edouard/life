import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The one in-app gate (spec 2026-12-08-chats-tab §8.3, case face-id-before-typed-ask): every answer a screen sends goes
// through `LifeStore.answerTapped`, which asks his Face ID once per send tap. A new screen's Send that skips it, a second
// `LAContext`, or a write of the Face ID switch that skips its turn-down gate fails here, not his trust.

const IOS = join(import.meta.dir, "../apps/voice/apps/ios");
const ACTIONS = "Life/Connector/LifeStore+Actions.swift";
const KEY = "AppGroup\\.Key\\.asksFaceIDToSend";
const CALLS_ANSWER = /\blife\.answer\(/;
const MAKES_CONTEXT = /\bLAContext\b/;
const SETS_KEY = new RegExp(`\\.set\\([^\\n]*forKey:\\s*${KEY}`);
const STORES_KEY = new RegExp(
  `@AppStorage\\(${KEY}[^)]*\\)[^\\n]*\\bvar (\\w+)`,
  "g"
);

const files = [
  ...new Glob("{Life,NotificationContent,Shared}/**/*.swift").scanSync(IOS),
].sort();
const code = (file: string) =>
  readFileSync(join(IOS, file), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
const using = (pattern: RegExp) =>
  files.filter((file) => pattern.test(code(file)));

test("only LifeStore's own actions and the notification's background answer call answer", () => {
  expect(using(CALLS_ANSWER)).toEqual(["Life/Root/LifeApp.swift"]);
  expect(code(ACTIONS)).toContain(
    "await answer(request, for: target, queueIfOutOfReach: tap.mayQueue)"
  );
});

test("the app's one LAContext is proveOwner; the notification extension keeps its own", () => {
  expect(using(MAKES_CONTEXT)).toEqual([
    ACTIONS,
    "NotificationContent/NotificationViewController.swift",
  ]);
});

test("the Face ID switch is written only through PhoneSettings' turn-down gate", () => {
  expect(using(SETS_KEY)).toEqual(["Life/Settings/PhoneSettings.swift"]);
  // A view reading the switch through `@AppStorage` never assigns or binds it.
  for (const file of files) {
    const source = code(file);
    for (const [, name] of source.matchAll(STORES_KEY)) {
      const rest = source.replace(
        new RegExp(`@AppStorage\\([^\\n]*\\bvar ${name}\\b`),
        ""
      );
      expect(rest, `${file} writes ${name}`).not.toMatch(
        new RegExp(`(\\b${name}\\s*=[^=]|\\$${name}\\b)`)
      );
    }
  }
});
