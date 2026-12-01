import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Life's HTML design system (docs/design/system/): pages compose its components and never restyle them. Each design
// page's own colours, px sizes, <style> lines and rules overriding a library class are capped in CAPS, and a cap only
// goes down: lower it as a page moves onto the library, never raise it. A page dated on or after CUTOVER has none,
// but one layout-only <style> of at most 20 lines. Each component's file mirrors its Swift view's folder and name.
const SYSTEM = "docs/design/system";
const CUTOVER = "2026-12-01";
const APP = "apps/lifelog/apps/ios/Lifelog";
// Components with no Swift view yet: the folder each is planned for. The notification is the system's, drawn from the
// card by iOS.
const newComponents: Record<string, string> = {
  CardNotification: "Notifications",
};

const COLOUR =
  /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?)\(/g;
const PX = /(?:\d*\.)?\d+px\b/g;
const STYLE = /<style[^>]*>([\s\S]*?)<\/style>/g;
const CLASS = /\.([a-zA-Z][\w-]*)/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;
const DATE = /\d{4}-\d{2}-\d{2}/g;
const IMPORT = /@import[^;]*;/g;
const SELECTOR = /([^{};]+)\{/g;
const SWIFT_TYPE = /\b(?:struct|enum|class)\s+([A-Z]\w*)/g;
// A component file is named as its type; index.js and parts.js are not components.
const COMPONENT = /^[A-Z]/;

const read = (path: string) => readFileSync(join(LIFE_CODE_DIR, path), "utf8");

const libraryClasses = new Set(
  [
    ...read(`${SYSTEM}/system.css`)
      .replace(COMMENT, "")
      .replace(IMPORT, "")
      .matchAll(CLASS),
  ].map((m) => m[1])
);

/** A page's counts: raw colours and px anywhere, its <style> blocks and lines, its rules naming a library class. */
const countsOf = (html: string) => {
  const styles = [...html.matchAll(STYLE)].map((m) => m[1] ?? "");
  const selectors = styles.flatMap((s) =>
    [...s.replace(COMMENT, "").matchAll(SELECTOR)].map((m) => m[1] ?? "")
  );
  const counts = {
    colour: html.match(COLOUR)?.length ?? 0,
    overrides: selectors.filter((s) =>
      [...s.matchAll(CLASS)].some((m) => libraryClasses.has(m[1] ?? ""))
    ).length,
    px: html.match(PX)?.length ?? 0,
    styleBlocks: styles.length,
    styleLines: styles.reduce((n, s) => n + s.trim().split("\n").length, 0),
  };
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
};

/** The day a page was made: its file's date, else its folder's. */
const dayOf = (path: string) =>
  basename(path).match(DATE)?.[0] ?? path.match(DATE)?.at(-1) ?? "";

const APP_V4 = "docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html";
/** Components the approved design does not call: each with the reason, so a new one cannot slip in unexamined. */
const notInAppV4: Record<string, string> = {
  CatalogGallery: "the component gallery is a Debug tool opened from Settings",
  WhichPersonBlock:
    "an ask's person question is QuestionBlock's (`kind: person`), which draws it",
};

const CAPS: Record<string, Record<string, number>> = {
  "docs/design/2026-11-23-chat-first/2026-11-25-answer-components.html": {
    colour: 72,
    overrides: 10,
    px: 191,
    styleBlocks: 1,
    styleLines: 98,
  },
  "docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html": {
    colour: 167,
    overrides: 85,
    px: 679,
    styleBlocks: 1,
    styleLines: 477,
  },
  "docs/design/2026-11-23-chat-first/2026-11-25-settings-board.html": {
    colour: 73,
    overrides: 14,
    px: 249,
    styleBlocks: 1,
    styleLines: 93,
  },
  "docs/design/2026-11-23-chat-first/2026-11-26-design-lab/index.html": {
    colour: 21,
    overrides: 4,
    px: 146,
    styleBlocks: 2,
    styleLines: 93,
  },
  "docs/design/2026-11-23-chat-first/2026-11-26-first-screen.html": {
    colour: 34,
    overrides: 42,
    px: 175,
    styleBlocks: 1,
    styleLines: 99,
  },
  "docs/design/2026-11-23-chat-first/2026-11-26-parity-board.html": {
    colour: 24,
    px: 49,
    styleBlocks: 1,
    styleLines: 31,
  },
  "docs/design/2026-11-23-chat-first/2026-11-27-hey-life-turns.html": {
    colour: 16,
    overrides: 2,
    px: 85,
    styleBlocks: 1,
    styleLines: 47,
  },
  "docs/design/2026-11-23-chat-first/2026-11-27-v5-turns.html": {
    colour: 6,
    px: 36,
    styleBlocks: 1,
    styleLines: 15,
  },
  "docs/design/2026-11-28-card-shapes/index.html": {
    colour: 14,
    overrides: 29,
    px: 311,
    styleBlocks: 1,
    styleLines: 197,
  },
  "docs/design/2026-11-28-chat-component/index.html": {
    colour: 55,
    overrides: 11,
    px: 164,
    styleBlocks: 2,
    styleLines: 129,
  },
  "docs/design/2026-11-28-edge-states.html": {
    px: 3,
    styleBlocks: 1,
    styleLines: 13,
  },
  "docs/design/2026-11-28-mini-projects/index.html": {
    colour: 29,
    overrides: 3,
    px: 178,
    styleBlocks: 2,
    styleLines: 106,
  },
  "docs/design/2026-11-28-onboarding/index.html": {
    colour: 48,
    overrides: 19,
    px: 256,
    styleBlocks: 1,
    styleLines: 130,
  },
  "docs/design/2026-11-28-onboarding/phone.html": {
    colour: 14,
    overrides: 5,
    px: 119,
    styleBlocks: 1,
    styleLines: 75,
  },
  "docs/design/2026-11-28-turn-by-turn-v3/index.html": {
    overrides: 1,
    px: 18,
    styleBlocks: 1,
    styleLines: 15,
  },
  "docs/design/2026-11-28-turn-by-turn-v3/turn.html": {
    colour: 4,
    overrides: 13,
    px: 128,
    styleBlocks: 1,
    styleLines: 108,
  },
  "docs/design/2026-11-29-into-the-chat/index.html": {
    colour: 7,
    px: 147,
    styleBlocks: 1,
    styleLines: 101,
  },
  "docs/design/2026-11-29-setup-permissions/index.html": {
    colour: 31,
    overrides: 18,
    px: 163,
    styleBlocks: 1,
    styleLines: 83,
  },
  "docs/design/2026-11-30-tell-life-about-this-v2.html": {
    overrides: 4,
    px: 60,
    styleBlocks: 1,
    styleLines: 34,
  },
  "docs/design/2026-11-30-tell-life-about-this.html": {
    overrides: 5,
    px: 119,
    styleBlocks: 1,
    styleLines: 80,
  },
};

test("a page's counts: colours, px, style lines, and rules naming a library class", () => {
  expect(
    countsOf(
      '<p style="color:#fff8ea">x</p><style>\n.ph{gap:12px}\n.disc{background:rgba(0,0,0,.5)}\n</style>'
    )
  ).toEqual({
    colour: 2,
    overrides: 1,
    px: 1,
    styleBlocks: 1,
    styleLines: 2,
  });
});

const pages = repoFiles(LIFE_CODE_DIR, ["docs/design"], [".html"]).filter(
  (p) => !p.startsWith(`${SYSTEM}/`)
);

test("design pages compose the library: each older page's own styling at its cap", () => {
  const counts = Object.fromEntries(
    pages
      .filter((p) => dayOf(p) < CUTOVER)
      .map((p) => [p, countsOf(read(p))] as const)
      .filter(([, c]) => Object.keys(c).length > 0)
  );
  expect(counts).toEqual(CAPS);
});

test("a page made on or after the cutover restyles nothing: one layout-only <style> of 20 lines at most", () => {
  for (const page of pages.filter((p) => dayOf(p) >= CUTOVER)) {
    const {
      colour = 0,
      overrides = 0,
      styleBlocks = 0,
      styleLines = 0,
    } = countsOf(read(page));
    expect({ colour, overrides, page }).toEqual({
      colour: 0,
      overrides: 0,
      page,
    });
    expect(styleBlocks).toBeLessThanOrEqual(1);
    expect(styleLines).toBeLessThanOrEqual(20);
  }
});

test("the approved design composes the library: every component called, not redrawn", () => {
  const appV4 = read(APP_V4);
  const components = repoFiles(LIFE_CODE_DIR, [SYSTEM], [".js"])
    .filter((f) => COMPONENT.test(basename(f)))
    .map((f) => basename(f, ".js"))
    .sort();
  const notCalled = components.filter(
    (name) => !(appV4.includes(`L.${name}(`) || notInAppV4[name])
  );
  expect(notCalled).toEqual([]);
  // A reason that no longer applies is stale: written out only while its component is still left out.
  expect(
    Object.keys(notInAppV4).filter((name) => appV4.includes(`L.${name}(`))
  ).toEqual([]);
  expect(
    Object.keys(notInAppV4).every((name) => components.includes(name))
  ).toBe(true);
});

test("the designs app draws no colour of its own", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps/design/src"],
    [".ts", ".tsx", ".css"]
  );
  const colours = Object.fromEntries(
    files
      .map((f) => [f, read(f).match(COLOUR)?.length ?? 0] as const)
      .filter(([, n]) => n > 0)
  );
  expect(colours).toEqual({});
});

test("each component's file mirrors its Swift view's folder and type", async () => {
  const components = repoFiles(LIFE_CODE_DIR, [SYSTEM], [".js"])
    .filter((f) => COMPONENT.test(basename(f)))
    .sort();
  // A component sits in its folder, never directly under system/.
  expect(components.filter((f) => f === `${SYSTEM}/${basename(f)}`)).toEqual(
    []
  );
  const swift = new Map(
    repoFiles(LIFE_CODE_DIR, [APP], [".swift"]).map(
      (f) => [f, [...read(f).matchAll(SWIFT_TYPE)].map((m) => m[1])] as const
    )
  );
  for (const file of components) {
    const [folder = "", name = ""] = file.slice(SYSTEM.length + 1).split("/");
    const type = basename(name, ".js");
    const planned = newComponents[type];
    if (planned) {
      expect(folder).toBe(planned);
      // Listed as new only while it has no Swift type: once one appears, it moves to the rule.
      expect([...swift.values()].flat()).not.toContain(type);
      continue;
    }
    expect(swift.get(`${APP}/${folder}/${type}.swift`)).toContain(type);
  }
  const index = await import(join(LIFE_CODE_DIR, SYSTEM, "index.js"));
  expect(Object.keys(index).sort()).toEqual(
    components.map((f) => basename(f, ".js")).sort()
  );
});

// The rule's other direction: no app view lands without its design. A top-level `struct <Name>: View` (no `private`,
// so a file's own helper pieces are free) needs `docs/design/system/<Folder>/<Name>.js` beside its file, unless it is
// listed in NOT_DESIGNED; that list only shrinks, so its paths must stay exact.
const NOT_DESIGNED = "docs/design/not-designed-yet.json";
const launchHosts: Record<string, string> = {
  "DesignSystem/Catalog.swift": "CatalogView",
  "DesignSystem/ComponentLinkView.swift": "ComponentLinkView",
};
const APP_VIEW = /^struct\s+([A-Z]\w*)(?:<[^>]*>)?\s*:[^{]*\bView\b/gm;

test("every app view has its library component, or is listed as not designed yet", () => {
  // Entries keep the file's order, so a key out of place in the list fails too.
  const listed = Object.entries(
    JSON.parse(read(NOT_DESIGNED)) as Record<string, string>
  );
  const undesigned = repoFiles(LIFE_CODE_DIR, [APP], [".swift"])
    .flatMap((file) => {
      const path = file.slice(APP.length + 1);
      const folder = path.split("/")[0] ?? "";
      // Swift format indents file-scope declarations inside a build condition.
      const source = read(file).replace(
        /^#if [^\n]+\n[\s\S]*?^#endif/gm,
        (block) => block.replace(/^ {4}/gm, "")
      );
      return (
        [...source.matchAll(APP_VIEW)]
          .map((m) => m[1] ?? "")
          // The two pre-existing Debug launch hosts mount components from the library.
          .filter((name) => launchHosts[path] !== name)
          .filter(
            (name) =>
              !existsSync(join(LIFE_CODE_DIR, SYSTEM, folder, `${name}.js`))
          )
          .map((name) => [name, path] as const)
      );
    })
    .sort(([a], [b]) => (a < b ? -1 : 1));
  expect(undesigned).toEqual(listed);
});

test("the not-designed-yet list only shrinks", () => {
  // Against the default branch's list: an entry may leave, never arrive (a new view gets its component instead).
  const main = Bun.spawnSync(["git", "show", `origin/main:${NOT_DESIGNED}`], {
    cwd: LIFE_CODE_DIR,
  });
  // The list's first landing.
  if (!main.success) {
    return;
  }
  const before = new Set(Object.keys(JSON.parse(main.stdout.toString())));
  const added = Object.keys(JSON.parse(read(NOT_DESIGNED))).filter(
    (name) => !before.has(name)
  );
  expect(added).toEqual([]);
});
