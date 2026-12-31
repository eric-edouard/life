import { DAY } from "../../core/clock";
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
  // Life's own browser, where the owner types his card.
  "com.google.chrome.for.testing",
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
const LIFES_PAGE = /(?:· |^Set up )Life\p{Cf}*(?:$| [-–—] | .*\p{N}.*Edge)/u;

/** Every app left out: Life's own list and his (`screen.excludedApps`). */
export const appsLeftOut = (his: readonly string[] = []) => [
  ...NEVER_LOOKED_AT,
  ...his,
];

/** Known browsers (bundle id, Windows executable, or app name) where private/incognito titles are skipped. */
const BROWSER_APPS = [
  "com.apple.safari",
  "com.google.chrome",
  "org.mozilla.firefox",
  "com.brave.browser",
  "com.microsoft.edgemac",
  "company.thebrowser.browser",
  "company.thebrowser.dia",
  "com.vivaldi.vivaldi",
  "com.operasoftware.opera",
  "org.chromium.chromium",
  "com.duckduckgo.macos.browser",
  "ai.perplexity.comet",
  "chrome.exe",
  "msedge.exe",
  "firefox.exe",
  "brave.exe",
  "opera.exe",
  "vivaldi.exe",
  "arc.exe",
  "waterfox.exe",
  "librewolf.exe",
  "safari",
  "google chrome",
  "chrome",
  "firefox",
  "microsoft edge",
  "brave browser",
  "arc",
  "vivaldi",
  "opera",
  "duckduckgo",
];

/**
 * Localized Chromium/Firefox/Safari private-browsing window title markers (specific phrases, never bare "private").
 * Note: macOS Safari drops "Private Browsing" from kCGWindowName after navigating off its start page.
 */
const PRIVATE_TITLE_MARKERS = [
  "incognito",
  "inprivate",
  "private browsing",
  "private window",
  "private mode",
  "- private",
  "(private)",
  "brave private",
  "navigation privée",
  "navigation privee",
  "inkognito",
  "privater modus",
  "privates fenster",
  "incógnito",
  "navegación privada",
  "navegacion privada",
  "navegação privada",
  "navegacao privada",
  "anônima",
  "anonima",
  "navigazione anonima",
  "無痕",
  "无痕",
  "隐私浏览",
  "隱私瀏覽",
  "シークレット",
  "プライベート",
  "시크릿",
  "사생활 보호",
  "ไม่ระบุตัวตน",
];

const isPrivateBrowserWindow = (look: ScreenLook) => {
  const app = look.app.toLowerCase();
  const name = look.appName.toLowerCase();
  const isBrowser = BROWSER_APPS.some(
    (b) => app === b || app.startsWith(`${b}.`) || name === b
  );
  if (!isBrowser) {
    return false;
  }
  const title = look.title.toLowerCase();
  return PRIVATE_TITLE_MARKERS.some((marker) => title.includes(marker));
};

/** The entry of `leftOut` that leaves this app out, as it is written there. */
export const leftOutAs = (
  look: Pick<ScreenLook, "app" | "appName">,
  leftOut: readonly string[]
) => {
  const app = look.app.toLowerCase();
  const name = look.appName.toLowerCase();
  return leftOut.find((entry) => {
    const x = entry.toLowerCase();
    return app === x || app.startsWith(`${x}.`) || name === x;
  });
};

export const isLeftOut = (look: ScreenLook, leftOut: readonly string[]) =>
  look.app === "" ||
  LIFES_PAGE.test(look.title) ||
  isPrivateBrowserWindow(look) ||
  leftOutAs(look, leftOut) !== undefined;

/** A line as the same line read again: its letters and digits alone, since a second reading moves spaces and marks. */
const keyOf = (line: string) =>
  line
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");
/** The same without digits: used only to recognize volatile counters whose label stayed identical. */
const letterKeyOf = (line: string) => keyOf(line).replaceAll(/\p{N}+/gu, "");

/** Standalone wall-clock timestamps ("12:04", "12:05:33", "3:45 PM") that tick without meaningful screen changes. */
const CLOCK_LINE = /^\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?$/iu;
/** Standalone progress percentages ("42%") and small fractional counters ("3 / 10") with no letters. */
const STANDALONE_VOLATILE_NUMBER = /^(?:\d{1,3}%|\d{1,3}\s*\/\s*\d{1,3})$/u;
/** Small volatile UI counters with stable labels ("3 unread", "5 min ago", "2 notifications") that jitter on idle pages. */
const VOLATILE_COUNTER_LINE =
  /^\d{1,4}\s*(?:unread|new|online|active|notifications?|messages?|alerts?|items?|tabs?|watching|viewers?|typing|s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hr?s?|hours?)(?:\s+ago)?$/iu;
/** Tiny bare integers (1–3 digits alone, e.g. unread badge count or scroll page number) vs substantive codes/prices/IDs. */
const TINY_BARE_NUMBER = /^\d{1,3}$/u;

const isVolatileDigitNoise = (line: string, letters: ReadonlySet<string>) => {
  const trimmed = line.trim();
  if (
    trimmed === "" ||
    CLOCK_LINE.test(trimmed) ||
    STANDALONE_VOLATILE_NUMBER.test(trimmed) ||
    TINY_BARE_NUMBER.test(trimmed)
  ) {
    return true;
  }
  const lk = letterKeyOf(trimmed);
  return lk !== "" && letters.has(lk) && VOLATILE_COUNTER_LINE.test(trimmed);
};

/** What `look` says that `kept` (the same app's rows) does not; undefined when that is nothing or only ticking clocks/counters. */
function newIn(
  look: Pick<ScreenLook, "lines" | "title">,
  kept: readonly Pick<ScreenWords, "title" | "words">[]
) {
  const before = kept.flatMap((k) => [k.title, ...k.words.split("\n")]);
  const keys = new Set(before.map(keyOf));
  const letters = new Set(before.map(letterKeyOf));
  const isNews = (line: string) => {
    const key = keyOf(line);
    if (key === "" || keys.has(key)) {
      return false;
    }
    return !isVolatileDigitNoise(line, letters);
  };
  const titleIsNews = isNews(look.title);
  const lines = look.lines.filter((l) => {
    const key = keyOf(l);
    const isNew = key !== "" && !keys.has(key);
    keys.add(key);
    return isNew;
  });
  return titleIsNews || lines.some((l) => !isVolatileDigitNoise(l, letters))
    ? lines
    : undefined;
}

/**
 * Keeps what `look` adds to what its app showed in the last day; whether it kept anything. A screen seen twice is kept
 * once, a changed one by its new lines alone, and one seen again the day after is kept again: when it was seen is what he
 * looks for. Substantive numeric changes (prices, order/invoice IDs, codes) are kept while ticking clocks and small
 * status counters are skipped. Lines are kept verbatim on the owner's own device (password managers, secure input, and
 * private browser windows are still skipped; owner ruling of 25 Dec 2026).
 */
export function keepScreenWords(
  look: ScreenLook,
  {
    dir = ARCHIVE,
    leftOut = appsLeftOut(),
    now,
    onKept,
  }: {
    dir?: string;
    leftOut?: readonly string[];
    now: Date;
    onKept?: (row: ScreenWordRow) => void;
  }
) {
  if (isLeftOut(look, leftOut)) {
    return false;
  }
  const seen = {
    lines: look.lines,
    title: look.title.replaceAll(/\s+/g, " ").trim(),
  };
  const kept = withScreenWordsArchive(dir, (a) => {
    const since = new Date(now.getTime() - DAY).toISOString();
    const lines = newIn(seen, a.wordsSince(look.app, since));
    if (!lines) {
      return undefined;
    }
    const row: ScreenWords = {
      app: look.app,
      appName: look.appName,
      at: now.toISOString(),
      title: seen.title,
      words: lines.join("\n"),
    };
    const id = a.append(row);
    return { ...row, id };
  });
  if (!kept) {
    return false;
  }
  onKept?.(kept);
  return true;
}

export type ScreenWordRow = ScreenWords & { id: number };

/** The rows between two instants (`to` left out), newest first (or ascending after `afterId`, or by `id`/`ids`), until `visit` says stop. */
export function readScreenWordRows(
  {
    afterId,
    dir = ARCHIVE,
    from = "",
    id,
    ids,
    to = "9999",
  }: {
    afterId?: number;
    dir?: string;
    from?: string;
    id?: number;
    ids?: readonly number[];
    to?: string;
  },
  visit: (row: ScreenWordRow) => "stop" | undefined
) {
  withReadOnlyDb(
    archiveDb("screen", dir),
    (db) => {
      if (ids !== undefined) {
        if (ids.length === 0) {
          return;
        }
        const placeholders = ids.map(() => "?").join(", ");
        const byId = new Map(
          db
            .query<ScreenWordRow, number[]>(
              `select id, at, app, appName, title, words from screen_words where id in (${placeholders})`
            )
            .all(...ids)
            .map((row) => [row.id, row])
        );
        for (const wanted of ids) {
          const row = byId.get(wanted);
          if (row && visit(row) === "stop") {
            break;
          }
        }
        return;
      }
      let rows: IterableIterator<ScreenWordRow>;
      if (id !== undefined) {
        rows = db
          .query<ScreenWordRow, [number]>(
            "select id, at, app, appName, title, words from screen_words where id = ?"
          )
          .iterate(id);
      } else if (afterId !== undefined) {
        rows = db
          .query<ScreenWordRow, [number]>(
            "select id, at, app, appName, title, words from screen_words where id > ? order by id asc"
          )
          .iterate(afterId);
      } else {
        rows = db
          .query<ScreenWordRow, [string, string]>(
            "select id, at, app, appName, title, words from screen_words where at >= ? and at < ? order by at desc, id desc"
          )
          .iterate(from, to);
      }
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
