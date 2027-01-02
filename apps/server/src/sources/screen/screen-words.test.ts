import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { withScreenArchive } from "../archive/archive-store";
import type { ScreenLook, ScreenWordRow } from "./screen-words";
import {
  appsLeftOut,
  keepScreenWords,
  readScreenWordRows,
} from "./screen-words";

// Made-up screens throughout.

const AT = Date.parse("2026-12-23T09:00:00.000Z");
const inTemp = (run: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "screen-words-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};
const look = (lines: string[], o: Partial<ScreenLook> = {}): ScreenLook => ({
  app: "com.example.reader",
  appName: "Reader",
  lines,
  title: "Harbour lease",
  ...o,
});
const rowsIn = (dir: string) => {
  const rows: ScreenWordRow[] = [];
  readScreenWordRows({ dir }, (row) => {
    rows.push(row);
    return undefined;
  });
  return rows.toReversed();
};
const keep = (dir: string, l: ScreenLook, afterMs = 0) =>
  keepScreenWords(l, { dir, now: new Date(AT + afterMs) });

test("screen-words-once: the same screen seen twice is kept once, however its spaces and marks were read", () => {
  inTemp((dir) => {
    const page = ["The lease for Marbeck Quay", "is signed on Thursday."];
    expect(keep(dir, look(page))).toBe(true);
    expect(keep(dir, look(page), MIN)).toBe(false);
    expect(
      keep(
        dir,
        look(["the lease for  Marbeck Quay.", "is signed on Thursday"]),
        2 * MIN
      )
    ).toBe(false);
    expect(rowsIn(dir)).toEqual([
      {
        app: "com.example.reader",
        appName: "Reader",
        at: "2026-12-23T09:00:00.000Z",
        id: 1,
        title: "Harbour lease",
        words: page.join("\n"),
      },
    ]);
  });
});

test("screen-words-change: a changed page adds its new lines alone, a clock or a counter adds nothing", () => {
  inTemp((dir) => {
    keep(dir, look(["Order shipped", "12:04", "3 unread", "42%", "3 / 10"]));
    expect(
      keep(
        dir,
        look(["Order shipped", "12:05", "4 unread", "43%", "4 / 10"]),
        MIN
      )
    ).toBe(false);
    expect(
      keep(dir, look(["Order shipped", "12:06", "Courier: Tamsin"]), 2 * MIN)
    ).toBe(true);
    expect(rowsIn(dir).map((r) => r.words)).toEqual([
      "Order shipped\n12:04\n3 unread\n42%\n3 / 10",
      "12:06\nCourier: Tamsin",
    ]);
  });
});

test("screen-words-numbers: substantive numeric changes (prices, IDs, codes) are kept even without adjacent word changes", () => {
  inTemp((dir) => {
    expect(keep(dir, look(["Total: $42.50", "INV-2026-001", "849201"]))).toBe(
      true
    );
    expect(
      keep(dir, look(["Total: $49.99", "INV-2026-001", "849201"]), MIN)
    ).toBe(true);
    expect(
      keep(dir, look(["Total: $49.99", "INV-2026-002", "849201"]), 2 * MIN)
    ).toBe(true);
    expect(
      keep(dir, look(["Total: $49.99", "INV-2026-002", "913405"]), 3 * MIN)
    ).toBe(true);
    expect(rowsIn(dir).map((r) => r.words)).toEqual([
      "Total: $42.50\nINV-2026-001\n849201",
      "Total: $49.99",
      "INV-2026-002",
      "913405",
    ]);
  });
});

test("screen-words-again: another app, or the day after, is seen again and kept", () => {
  inTemp((dir) => {
    keep(dir, look(["Ferry at dawn"]));
    expect(
      keep(dir, look(["Ferry at dawn"], { app: "com.example.mail" }), MIN)
    ).toBe(true);
    expect(keep(dir, look(["Ferry at dawn"]), 25 * HOUR)).toBe(true);
    expect(rowsIn(dir)).toHaveLength(3);
  });
});

test("screen-words-left-out: password managers, Life itself, an app of his own and one with no id leave no words and no store", () => {
  inTemp((dir) => {
    for (const o of [
      { app: "com.1password.1password" },
      { app: "app.life" },
      { app: "com.apple.ScreenContinuity" },
      { app: "com.example.vault", appName: "Bitwarden" },
      { app: "KeePass.exe", appName: "KeePass" },
      { app: "Bitwarden.exe", appName: "Password manager" },
      { app: "com.google.chrome.for.testing" },
      { app: "life.exe", appName: "Life" },
      { app: "PhoneExperienceHost.exe", appName: "Phone Link" },
      { app: "" },
    ]) {
      expect(keep(dir, look(["Zebra-Quartz-9931"], o)), o.app).toBe(false);
    }
    expect(
      keepScreenWords(look(["Diary"], { appName: "Diary App" }), {
        dir,
        leftOut: appsLeftOut(["diary app"]),
        now: new Date(AT),
      })
    ).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

test("screen-words-own-pages: Life's own pages in any browser leave no words; each says it is Life's in its title", () => {
  const src = join(import.meta.dir, "../..");
  const pages = [
    "host/connector/oauth-page.ts",
    "host/status/overview/overview-page.html",
    "host/windows/setup/index.html",
    "../../voice-server/src/voices/index.html",
  ].map(
    (f) =>
      /<title>(.*?)<\/title>/u.exec(readFileSync(join(src, f), "utf8"))?.[1]
  );
  inTemp((dir) => {
    for (const page of [...pages, "Nothing needs you · Life"]) {
      for (const tail of [
        "",
        " - Google Chrome",
        " - Google Chrome (Incognito)",
        " - Personal - Microsoft\u200B Edge",
        " and 1 more page - Personal - Microsoft\u200B Edge",
        " et 2 pages de plus - Personnel - Microsoft\u200B Edge",
        " und 3 weitere Seiten – Persönlich – Microsoft\u200B Edge",
        " 외 페이지 3개 - 개인 - Microsoft\u200B Edge",
        " and 3 more pages - Personal - Microsoft\u200B Edge Beta",
        "\u200E - Personal - Microsoft\u200B Edge",
        " and 3 more pages - Personal - Microsoft\u200B Edge",
        " — Mozilla Firefox",
        " — Mozilla Firefox Private Browsing",
        " — Private Browsing",
      ]) {
        const title = `${page}${tail}`;
        expect(
          keep(dir, look(["Heron"], { app: "msedge.exe", title })),
          title
        ).toBe(false);
      }
    }
    for (const [at, title] of [
      "Still · Lifeboats - Chrome",
      "Set up Life360 on a new phone - Google Chrome",
      "Set up Life360 on 2 new phones - Personal - Microsoft\u200B Edge",
      "Set up Life insurance - Allianz - Google Chrome",
      "Opinion · Life & Style — Mozilla Firefox",
    ].entries()) {
      expect(keep(dir, look([`Heron ${title}`], { title }), at), title).toBe(
        true
      );
    }
  });
});

test("screen-words-verbatim: IDs, file names, and config lines are kept verbatim on the owner's device", () => {
  inTemp((dir) => {
    const page = [
      "Your account",
      "DB_HOST=prod-1234",
      "invoice_2026_12_25.pdf",
      "req_01J9XK2M8N",
    ];
    keep(dir, look(page));
    expect(keep(dir, look(page), MIN)).toBe(false);
    expect(rowsIn(dir)[0]?.words).toBe(page.join("\n"));
  });
});

test("screen-words-migration: a store with Screen Time rows gets the table once, its rows as they were and copied first; the copy restores", () => {
  inTemp((dir) => {
    const event = {
      at: "2026-12-20T08:00:00.000Z",
      bundle: "com.example.reader",
      device: "mac",
      domain: "",
      seenAt: "2026-12-20T08:00:05.000Z",
      starting: 1,
      stream: "app",
      visit: "",
    };
    withScreenArchive(dir, (a) => a.appendEvents([event]));
    const store = join(dir, "screen.sqlite");
    const read = (path: string) => {
      const db = new Database(path, { readonly: true });
      try {
        return {
          events: db.query("select rowid, * from events").all(),
          tables: db
            .query<{ name: string }, []>(
              "select name from sqlite_master where type = 'table' order by name"
            )
            .all()
            .map((t) => t.name),
        };
      } finally {
        db.close();
      }
    };
    const before = read(store);
    // Reading adds nothing.
    expect(rowsIn(dir)).toEqual([]);
    expect(read(store)).toEqual(before);

    keep(dir, look(["Ferry at dawn"]));
    keep(dir, look(["Ferry at noon"]), MIN);
    expect(read(store)).toEqual({
      events: before.events,
      tables: ["events", "screen_words"],
    });
    const copies = readdirSync(dir).filter((f) =>
      f.startsWith("screen-before-words-")
    );
    expect(copies).toHaveLength(1);
    const copy = join(dir, copies[0] ?? "");
    expect(read(copy).tables).toEqual(["events"]);
    expect(read(copy).events).toHaveLength(1);

    // The copy put back is the store as it was, and takes the table again.
    for (const end of ["", "-wal", "-shm"]) {
      rmSync(`${store}${end}`, { force: true });
    }
    copyFileSync(copy, store);
    expect(read(store).events).toHaveLength(1);
    expect(keep(dir, look(["Ferry at dawn"]))).toBe(true);
    // Screen Time's own copier goes on beside it.
    withScreenArchive(dir, (a) =>
      a.appendEvents([event, { ...event, starting: 0 }])
    );
    expect(read(store).events).toHaveLength(2);
    expect(rowsIn(dir)).toHaveLength(1);
  });
});

test("screen-words-fresh: a fresh store has nothing to copy first", () => {
  inTemp((dir) => {
    keep(dir, look(["Ferry at dawn"]));
    expect(existsSync(join(dir, "screen.sqlite"))).toBe(true);
    expect(
      readdirSync(dir).filter((f) => f.startsWith("screen-before-words-"))
    ).toEqual([]);
  });
});

test("screen-words-incognito: private browser windows in any locale are skipped, while normal browser and non-browser titles stay", () => {
  inTemp((dir) => {
    for (const o of [
      {
        app: "com.google.Chrome",
        appName: "Google Chrome",
        title: "New Tab - Google Chrome (Incognito)",
      },
      {
        app: "msedge.exe",
        appName: "Microsoft Edge",
        title: "Search - InPrivate - Microsoft Edge",
      },
      {
        app: "org.mozilla.firefox",
        appName: "Firefox",
        title: "Docs — Navigation privée",
      },
      {
        app: "chrome.exe",
        appName: "Google Chrome",
        title: "Startseite - Inkognito",
      },
      {
        app: "com.brave.Browser",
        appName: "Brave Browser",
        title: "Brave Private",
      },
      {
        app: "chrome.exe",
        appName: "Google Chrome",
        title: "หน้าใหม่ - ไม่ระบุตัวตน",
      },
      {
        app: "com.google.Chrome",
        appName: "Google Chrome",
        title: "新分頁 - 無痕",
      },
    ]) {
      expect(keep(dir, look(["Should not save"], o)), o.title).toBe(false);
    }
    // Allowed: bare "Private" in a normal browser page title, and non-browser app mentioning Incognito.
    expect(
      keep(
        dir,
        look(["Normal browser text"], {
          app: "com.google.Chrome",
          appName: "Google Chrome",
          title: "Private API docs - Google Chrome",
        })
      )
    ).toBe(true);
    expect(
      keep(
        dir,
        look(["Non-browser note"], {
          app: "com.example.notes",
          appName: "Notes",
          title: "Incognito project ideas",
        }),
        MIN
      )
    ).toBe(true);
    expect(rowsIn(dir)).toHaveLength(2);
  });
});
