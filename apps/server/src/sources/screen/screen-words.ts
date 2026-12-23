import { DAY } from "../../core/clock";
import { redact, SECRET_LINE, SECRET_LINE_REMOVED } from "../../core/redact";
import { withReadOnlyDb } from "../../core/sqlite";
import type { ScreenWords } from "../archive/archive-store";
import {
  SCREEN_WORDS_SCHEMA,
  withScreenWordsArchive,
} from "../archive/archive-store";
import { ARCHIVE, archiveDb } from "../archive/archived";

// Screen words (docs/glossary.md): what the owner's front window said, kept beside Screen Time's records and nowhere
// else. No unit, episode, passage or model call is ever made of them: `readScreenWordRows` is for the one read door
// (`memory/search/screen-words-read.ts`), which applies deletions; `scripts/gates/screen-words.test.ts` holds both.

/** One look `life-screen words` gives: the front window's app, title and lines, top to bottom. */
export interface ScreenLook {
  app: string;
  appName: string;
  lines: string[];
  title: string;
}

/**
 * Apps never looked at, by bundle id (its helpers' too), Windows program (with or without `.exe`) or name. Life's own
 * window and the iPhone's mirrored one: Life's words never come back into memory. And password managers, whose windows show secrets no text field hides.
 */
const NEVER_LOOKED_AT = [
  "app.life",
  "life.exe",
  "com.apple.ScreenContinuity",
  "PhoneExperienceHost.exe",
  "com.1password",
  "com.agilebits",
  "com.apple.Passwords",
  "com.apple.keychainaccess",
  "com.bitwarden",
  "com.dashlane",
  "com.lastpass",
  "org.keepassxc",
  "com.hicknhacksoftware.MacPass",
  "in.sinew.Enpass-Desktop",
  "me.proton.pass",
  "com.nordpass",
  "com.siber.roboform",
  "com.markmcguill.strongbox",
  "com.outercorner.Secrets",
  "org.keeweb",
  "1Password",
  "Passwords",
  "Keychain Access",
  "Bitwarden",
  "Dashlane",
  "LastPass",
  "KeePassXC",
  "MacPass",
  "Enpass",
  "Proton Pass",
  "NordPass",
  "RoboForm",
  "Strongbox",
  "Secrets",
  "KeeWeb",
  "KeePass",
  "ProtonPass.exe",
  "iCloudPasswords.exe",
  "CredentialUIBroker.exe",
];
/**
 * Life's own pages in a browser (its window on Windows, setup, the voices), by their title. It ends there (Safari, and
 * Chrome on a Mac), or the browser goes on: " - Google Chrome", " — Mozilla Firefox", and Edge's count of its other
 * tabs (" and 3 more pages - Personal - Microsoft Edge"). Each language words and punctuates that its own way, so any
 * number before Edge's name counts: better to miss a stranger's page than to keep Life's own.
 */
const LIFES_PAGE =
  /(?:· |^Set up )Life\p{Cf}*(?:$| [-–—] | .*\p{N}.*Edge)/u;

/** Every app left out: Life's own list and his (`screen.excludedApps`). */
export const appsLeftOut = (his: readonly string[] = []) => [
  ...NEVER_LOOKED_AT,
  ...his,
];

const isLeftOut = (look: ScreenLook, leftOut: readonly string[]) => {
  const app = look.app.toLowerCase();
  const name = look.appName.toLowerCase();
  return (
    app === "" ||
    LIFES_PAGE.test(look.title) ||
    leftOut
      .map((x) => x.toLowerCase())
      .some((x) => app === x || app.startsWith(`${x}.`) || name === x)
  );
};

const KEY_NAMES = "(?:secret|access|private) key";
/** `redact`'s own words for a secret, and more. */
const NAMES_SECRET = new RegExp(
  `${SECRET_LINE.source}|\\b(?:${KEY_NAMES}\\b|secret["'“”‘’]?\\s*[=:])`,
  "i"
);
/** A line that ends on a secret's name: its value is the line below. */
const SECRET_LABEL = new RegExp(
  `(?:${SECRET_LINE.source.replace(/\.\*\$$/, "")}|\\b(?:${KEY_NAMES}|secret))\\W*$`,
  "i"
);
const AWS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
/** A key block's own first and last line: `redact` takes the block whole by them. */
const KEY_BLOCK_EDGE = /-----(?:BEGIN|END) /;
const ONE_WORD = /^\s*\S+\s*$/;

/**
 * `text` without what looks like a secret. More than `redact` alone, which unit text is hashed after: a screen shows
 * settings files and forms, so a name joined by `_` (`DB_PASSWORD=`), an AWS key id, and one word under a secret's label go too.
 */
function withoutSecrets(text: string) {
  let isUnderLabel = false;
  const lines = text.split("\n").map((line) => {
    const words = line.replaceAll("_", " ");
    const isSecret =
      !KEY_BLOCK_EDGE.test(line) &&
      (NAMES_SECRET.test(words) ||
        AWS_KEY.test(line) ||
        (isUnderLabel && ONE_WORD.test(line)));
    isUnderLabel = SECRET_LABEL.test(words);
    return isSecret ? SECRET_LINE_REMOVED : line;
  });
  return redact(lines.join("\n"));
}

/** A line as the same line read again: its letters and digits alone, since a second reading moves spaces and marks. */
const keyOf = (line: string) =>
  line
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");
/** The same without digits: a clock, a counter or a progress bar only ever changes those. */
const letterKeyOf = (line: string) => keyOf(line).replaceAll(/\p{N}+/gu, "");

/** What `look` says that `kept` (the same app's rows) does not; undefined when that is nothing, or digits alone. */
function newIn(
  look: Pick<ScreenLook, "lines" | "title">,
  kept: readonly Pick<ScreenWords, "title" | "words">[]
) {
  const before = kept.flatMap((k) => [k.title, ...k.words.split("\n")]);
  const keys = new Set(before.map(keyOf));
  const letters = new Set(before.map(letterKeyOf));
  const isNews = (line: string) =>
    letterKeyOf(line) !== "" && !letters.has(letterKeyOf(line));
  const lines = look.lines.filter((l) => {
    const key = keyOf(l);
    const isNew = key !== "" && !keys.has(key);
    keys.add(key);
    return isNew;
  });
  return isNews(look.title) || lines.some(isNews) ? lines : undefined;
}

/**
 * Keeps what `look` adds to what its app showed in the last day; whether it kept anything. A screen seen twice is kept
 * once, a changed one by its new lines alone, and one seen again the day after is kept again: when it was seen is what he
 * looks for. What looks like a secret goes before it is stored.
 *
 * shortcut: a number that changes alone (a price, a score) is kept only once words beside it change; compare digits too if
 * he misses one.
 */
export function keepScreenWords(
  look: ScreenLook,
  {
    dir = ARCHIVE,
    leftOut = appsLeftOut(),
    now,
  }: { dir?: string; leftOut?: readonly string[]; now: Date }
) {
  if (isLeftOut(look, leftOut)) {
    return false;
  }
  const seen = {
    lines: withoutSecrets(look.lines.join("\n")).split("\n"),
    title: withoutSecrets(look.title).replaceAll(/\s+/g, " ").trim(),
  };
  return withScreenWordsArchive(dir, (a) => {
    const since = new Date(now.getTime() - DAY).toISOString();
    const lines = newIn(seen, a.wordsSince(look.app, since));
    if (!lines) {
      return false;
    }
    a.append({
      app: look.app,
      appName: look.appName,
      at: now.toISOString(),
      title: seen.title,
      words: lines.join("\n"),
    });
    return true;
  });
}

export type ScreenWordRow = ScreenWords & { id: number };

/** The rows between two instants (`to` left out), newest first, until `visit` says stop. */
export function readScreenWordRows(
  {
    dir = ARCHIVE,
    from = "",
    id,
    to = "9999",
  }: { dir?: string; from?: string; id?: number; to?: string },
  visit: (row: ScreenWordRow) => "stop" | undefined
) {
  withReadOnlyDb(
    archiveDb("screen", dir),
    (db) => {
      const rows =
        id === undefined
          ? db
              .query<ScreenWordRow, [string, string]>(
                "select id, at, app, appName, title, words from screen_words where at >= ? and at < ? order by at desc, id desc"
              )
              .iterate(from, to)
          : db
              .query<ScreenWordRow, [number]>(
                "select id, at, app, appName, title, words from screen_words where id = ?"
              )
              .iterate(id);
      for (const row of rows) {
        if (visit(row) === "stop") {
          break;
        }
      }
    },
    undefined,
    SCREEN_WORDS_SCHEMA
  );
}
