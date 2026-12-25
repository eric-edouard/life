// The README in each big folder names its parts in their real order: every folder is there, none is made up, a folder
// comes before the ones that import it (`.fallowrc.json`), and each file it points at exists. The repo's own maps point at
// files and sections that exist. So the pages can't go stale.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { z } from "zod";

import { HOST_FOLDERS, MEMORY_FOLDERS } from "../gen/folder-order";
import type { Zone } from "../gen/folder-order";

const SERVER = "apps/server/src/";
/** Each folder with a page. `isOrdered`: its folders are zones, so the list's order is checked against their rules. */
const PAGES: { dir: string; isOrdered?: true; order?: string[] }[] = [
  { dir: SERVER, isOrdered: true },
  { dir: `${SERVER}memory/`, isOrdered: true, order: MEMORY_FOLDERS },
  { dir: `${SERVER}host/`, isOrdered: true, order: HOST_FOLDERS },
  { dir: `${SERVER}agent-service/`, isOrdered: true },
  { dir: `${SERVER}core/` },
  { dir: `${SERVER}records/` },
  { dir: `${SERVER}plugins/` },
  { dir: `${SERVER}agent-service-reads/` },
  { dir: `${SERVER}models/` },
  { dir: `${SERVER}voice-server/` },
  { dir: `${SERVER}phone-push/` },
  { dir: `${SERVER}sources/` },
  { dir: `${SERVER}todo-list/` },
  { dir: "apps/voice-server/src/", isOrdered: true },
  { dir: "apps/ios/Life/" },
];
/** Folders under a zoned tree that intentionally have no Fallow zone. */
const NO_ZONE = ["apps/server/src/test-data/"];
/**
 * Trees whose subfolders must be zoned in `.fallowrc.json`:
 * - `"explicit"`: each subfolder must have its own zone pattern (prevents silent fallback into a catch-all zone).
 * - `"covered"`: each subfolder must be matched by at least one zone pattern (catches unzoned folders when a tree splits).
 */
const ZONED_TREES: { dir: string; mode: "explicit" | "covered" }[] = [
  { dir: "apps/voice-server/src/", mode: "explicit" },
  { dir: SERVER, mode: "explicit" },
  { dir: `${SERVER}memory/`, mode: "explicit" },
  { dir: `${SERVER}host/`, mode: "explicit" },
  { dir: `${SERVER}agent-service/`, mode: "explicit" },
  { dir: `${SERVER}sources/`, mode: "covered" },
  { dir: `${SERVER}models/`, mode: "covered" },
];
const UNZONED_FIX_HINT =
  "has no Fallow zone in .fallowrc.json — add it to scripts/gen/fallowrc.ts and run `bun scripts/gen/fallowrc.ts`";
/** Pictures, no code. */
const PICTURES = /\.(?:icon|xcassets)$/u;
const ROW = /^\| `(?<name>[^`]+)`/gmu;
const CODE = /`(?<path>[\w.+-]+(?:\/[\w.+-]*)*)`/gu;
const IS_PATH = /\/|\.(?:ts|swift|md)$/u;

/** From the page's folder, or from the repository's root. */
const isThere = (dir: string, path: string) =>
  existsSync(join(dir, path)) || existsSync(path);

type Page = (typeof PAGES)[number];
interface Tree {
  folders: string[];
  zones: Zone[];
}

const rowsOf = (text: string) =>
  [...text.matchAll(ROW)].map(({ groups }) => groups?.name ?? "");

/** The zone that holds all of folder `path` (`<folder>/**`), else the zones it is split into. */
const zonesOf = (zones: Zone[], path: string): Zone[] => {
  const whole = zones.filter(([, patterns]) => patterns.includes(`${path}**`));
  return whole.length > 0
    ? whole
    : zones.filter(([, patterns]) => patterns.some((p) => p.startsWith(path)));
};

/** Whether any Fallow zone covers files inside `path` (either explicitly or via a parent glob). */
const isCoveredByZone = (zones: Zone[], path: string): boolean => {
  if (zonesOf(zones, path).length > 0) {
    return true;
  }
  const probe = `${path}__probe__.ts`;
  return zones.some(([, patterns]) =>
    patterns.some((pattern) => new Bun.Glob(pattern).match(probe))
  );
};

/** Each subfolder of `dir` that lacks a Fallow zone under `mode`, with a self-teaching fix hint. Pure. */
const unzonedFoldersOf = (
  dir: string,
  folders: string[],
  zones: Zone[],
  mode: "explicit" | "covered"
): string[] =>
  folders
    .map((folder) => `${dir}${folder}/`)
    .filter((path) => !NO_ZONE.includes(path))
    .filter((path) =>
      mode === "explicit"
        ? zonesOf(zones, path).length === 0
        : !isCoveredByZone(zones, path)
    )
    .map((path) => `${path} ${UNZONED_FIX_HINT}`);

/** What is wrong with the page of `dir`, `text`. */
const problemsOf = (
  { dir, isOrdered, order }: Page,
  text: string,
  { folders, zones }: Tree
): string[] => {
  const rows = rowsOf(text)
    .filter((name) => name.endsWith("/"))
    .map((name) => name.slice(0, -1));
  const problems = [
    ...folders.filter((f) => !rows.includes(f)).map((f) => `${f}/ is missing`),
    ...rows.filter((f) => !folders.includes(f)).map((f) => `no folder ${f}/`),
    ...[...text.matchAll(CODE)]
      .map(({ groups }) => groups?.path ?? "")
      .filter((path) => IS_PATH.test(path) && !isThere(dir, path))
      .map((path) => `no file ${path}`),
  ];
  if (order && rows.join(" ") !== order.join(" ")) {
    problems.push("not the order of scripts/gen/folder-order.ts");
  }
  if (isOrdered) {
    for (const [at, row] of rows.entries()) {
      const mine = zonesOf(zones, `${dir}${row}/`);
      if (mine.length === 0 && !NO_ZONE.includes(`${dir}${row}/`)) {
        problems.push(`${row}/ has no zone`);
      }
      for (const later of rows.slice(at + 1)) {
        const above = zonesOf(zones, `${dir}${later}/`).map(([name]) => name);
        if (mine.some((zone) => above.some((name) => zone[2].includes(name)))) {
          problems.push(`${row}/ may import ${later}/, listed after it`);
        }
      }
    }
  }
  return problems;
};

const { boundaries } = z
  .object({
    boundaries: z.object({
      rules: z.array(
        z.object({ allow: z.array(z.string()), from: z.string() })
      ),
      zones: z.array(
        z.object({ name: z.string(), patterns: z.array(z.string()) })
      ),
    }),
  })
  .parse(JSON.parse(readFileSync(".fallowrc.json", "utf8")));
const ZONES = boundaries.zones.map(({ name, patterns }): Zone => [
  name,
  patterns,
  boundaries.rules.find(({ from }) => from === name)?.allow ?? [],
]);
const foldersOf = (dir: string) => [
  ...new Set(
    repoFiles(".", [dir], [""])
      .map((file) => file.slice(dir.length).split("/"))
      .filter((parts) => parts.length > 1)
      .map(([first = ""]) => first)
      .filter((name) => !PICTURES.test(name))
  ),
];

for (const page of PAGES) {
  test(`${page.dir}README.md names every folder, in its order, and only files that exist`, () => {
    expect(
      problemsOf(page, readFileSync(`${page.dir}README.md`, "utf8"), {
        folders: foldersOf(page.dir),
        zones: ZONES,
      })
    ).toEqual([]);
  });
}

/** The maps of the whole repo. */
const MAPS = [
  "README.md",
  "docs/README.md",
  "docs/architecture.md",
  "docs/helpers.md",
];
const POINTER = /\s(?:href|src|srcset)="(?<to>[^"]*)"/gu;
const HEADING = /<h[1-6][^>]*>(?<title>[\s\S]*?)<\/h[1-6]>/gu;
const TABLE_ROW = /^\| `(?<folder>[\w-]+\/)`.*$/gmu;
const CODE_FILE = /`(?<file>[\w./+-]+\.(?:ts|swift))`/gu;
const REPO_FILES = repoFiles(".", ["."], [""]);

/** Each heading's anchor on the page `html`, as GitHub makes it: a repeated one is numbered. */
const anchorsIn = (html: string) => {
  const seen = new Map<string, number>();
  return [...html.matchAll(HEADING)].map(({ groups }) => {
    const anchor = (groups?.title ?? "")
      .replaceAll(/<[^>]*>|&\w+;/gu, "")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replaceAll(/\s/gu, "-");
    const times = seen.get(anchor) ?? 0;
    seen.set(anchor, times + 1);
    return times === 0 ? anchor : `${anchor}-${times}`;
  });
};

/** Each link or picture of map `file` that reaches no file or section, and each code file it names that isn't there. */
const deadPointersOf = (file: string, text: string): string[] => {
  const html = Bun.markdown.html(text);
  return [
    ...[...html.matchAll(POINTER)].flatMap(({ groups }) => {
      const to = groups?.to ?? "";
      if (/^[a-z]+:/iu.test(to)) {
        return [];
      }
      const [path = "", section] = to.split("#");
      const target =
        path === "" ? file : join(dirname(file), decodeURIComponent(path));
      if (!existsSync(target)) {
        return [`no file ${target}`];
      }
      if (section === undefined || !target.endsWith(".md")) {
        return [];
      }
      const page =
        target === file
          ? html
          : Bun.markdown.html(readFileSync(target, "utf8"));
      return anchorsIn(page).includes(decodeURIComponent(section))
        ? []
        : [`no section ${target}#${section}`];
    }),
    ...[...text.matchAll(CODE_FILE)]
      .map(({ groups }) => groups?.file ?? "")
      .filter(
        (name) => !REPO_FILES.some((path) => `/${path}`.endsWith(`/${name}`))
      )
      .map((name) => `no file ${name}`),
    // A bare name in a server folder's row is a file of that folder.
    ...[...text.matchAll(TABLE_ROW)].flatMap(([row, folder = ""]) => {
      const files = REPO_FILES.filter((path) =>
        path.startsWith(`${SERVER}${folder}`)
      );
      return files.length === 0
        ? []
        : [...row.matchAll(CODE_FILE)]
            .map(({ groups }) => groups?.file ?? "")
            .filter(
              (name) =>
                !name.includes("/") &&
                !files.some((path) => path.endsWith(`/${name}`))
            )
            .map((name) => `${name} is not in ${folder}`);
    }),
  ];
};

for (const map of MAPS) {
  test(`${map} points only at files and sections that exist`, () => {
    expect(deadPointersOf(map, readFileSync(map, "utf8"))).toEqual([]);
  });
}

test("docs/README.md links every page of docs/ and docs/use/", () => {
  const index = readFileSync("docs/README.md", "utf8");
  expect(
    REPO_FILES.filter((path) => /^docs\/(?:use\/)?[\w-]+\.md$/u.test(path))
      .map((path) => path.slice("docs/".length))
      .filter((path) => path !== "README.md" && !index.includes(`](${path}`))
  ).toEqual([]);
});

test("a map's dead pointer is refused, in Markdown or HTML", () => {
  const dead = (text: string) => deadPointersOf("docs/README.md", text);
  expect(
    dead(`[a](gone.md) [b](gone.md "title") <a href="gone.md">c</a> [d][r] ![e](gone.png)

[r]: gone.md`)
  ).toEqual([
    "no file docs/gone.md",
    "no file docs/gone.md",
    "no file docs/gone.md",
    "no file docs/gone.md",
    "no file docs/gone.png",
  ]);
  expect(dead("[a](../AGENTS.md#gone)\n\n```\n# b\n```\n[b](#b)")).toEqual([
    "no section AGENTS.md#gone",
    "no section docs/README.md#b",
  ]);
  expect(dead("`core/gone.ts`\n\n| `core/` | `life-thread.ts` |")).toEqual([
    "no file core/gone.ts",
    "life-thread.ts is not in core/",
  ]);
});

test("a map's ordinary Markdown is no dead pointer", () => {
  expect(
    deadPointersOf(
      "docs/README.md",
      `# A
# A
# See [the doc](<../LICENSE>), What's foo's & bar?
[a](#a-1) [b](#see-the-doc-whats-foos--bar) [c](https://example.com/x#y) [d](../AGENTS.md#invariants) \`[e](gone.md)\`

\`\`\`
[f](gone.md)
\`\`\`
| \`core/\` | \`clock.ts\` |
`
    )
  ).toEqual([]);
});

test("a folder with no zone is listed only while it has none", () => {
  expect(NO_ZONE.filter((path) => zonesOf(ZONES, path).length > 0)).toEqual([]);
});

test("every subfolder of voice-server/src and server/src zoned trees has a Fallow zone", () => {
  const unzoned = ZONED_TREES.flatMap(({ dir, mode }) =>
    unzonedFoldersOf(dir, foldersOf(dir), ZONES, mode)
  );
  expect(unzoned).toEqual([]);
});

test("a new unzoned subfolder is refused with instructions to update scripts/gen/fallowrc.ts", () => {
  const zones: Zone[] = [
    ["voice-shared", ["apps/voice-server/src/shared/**"], []],
    ["agent-service", ["apps/server/src/agent-service/**"], []],
    ["sources", ["apps/server/src/sources/**"], []],
  ];
  expect(
    unzonedFoldersOf(
      "apps/voice-server/src/",
      ["shared", "rogue"],
      zones,
      "explicit"
    )
  ).toEqual([`apps/voice-server/src/rogue/ ${UNZONED_FIX_HINT}`]);
  // Even under a catch-all zone like `agent-service/**`, explicit mode catches a new unzoned subfolder.
  expect(
    unzonedFoldersOf(
      "apps/server/src/agent-service/",
      ["rogue"],
      zones,
      "explicit"
    )
  ).toEqual([`apps/server/src/agent-service/rogue/ ${UNZONED_FIX_HINT}`]);
  expect(
    unzonedFoldersOf("apps/server/src/sources/", ["shared"], zones, "covered")
  ).toEqual([]);
  expect(
    unzonedFoldersOf("apps/server/src/models/", ["rogue"], zones, "covered")
  ).toEqual([`apps/server/src/models/rogue/ ${UNZONED_FIX_HINT}`]);
  expect(
    unzonedFoldersOf("apps/server/src/", ["test-data"], zones, "explicit")
  ).toEqual([]);
});

test("a page that lost a folder, made one up, or put one after what imports it is refused", () => {
  const dir = `${SERVER}memory/`;
  const zones: Zone[] = [
    ["low", [`${dir}store/**`], []],
    ["high", [`${dir}time/**`], ["low"]],
  ];
  const wrong = (text: string, folders = ["store", "time"]) =>
    problemsOf({ dir, isOrdered: true }, text, { folders, zones });
  const store = "| `store/` | Paths. |\n";
  const time = "| `time/` | Days. |\n";
  expect(wrong(store + time)).toEqual([]);
  expect(wrong(time + store)).toEqual([
    "time/ may import store/, listed after it",
  ]);
  expect(wrong(store)).toEqual(["time/ is missing"]);
  expect(wrong(`${store}${time}| \`made-up/\` | ? |`)).toEqual([
    "no folder made-up/",
    "no file made-up/",
    "made-up/ has no zone",
  ]);
  expect(wrong(`${store}${time}Start at \`store/made-up.ts\`.`)).toEqual([
    "no file store/made-up.ts",
  ]);
  expect(
    problemsOf({ dir, order: ["time", "store"] }, store + time, {
      folders: ["store", "time"],
      zones,
    })
  ).toEqual(["not the order of scripts/gen/folder-order.ts"]);
});

const RULE_FILES = [
  "AGENTS.md",
  ...REPO_FILES.filter((path) => /^\.claude\/rules\/[^/]+\.md$/u.test(path)),
];
const REPO_PREFIX = /^(?:apps|scripts|packages|docs|\.claude)\//u;
const INLINE_CODE = /`(?<raw>[^`\n]+)`/gu;

/** Strip fenced code blocks so example snippets never trigger path checks. */
const withoutFences = (text: string): string => {
  const out: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      out.push(line);
    }
  }
  return out.join("\n");
};

/** Backticked repo paths or `.ts`/`.swift` code files in a rule doc that don't exist in the repo. */
const deadRulePathsOf = (text: string): string[] => {
  const dead: string[] = [];
  for (const { groups } of withoutFences(text).matchAll(INLINE_CODE)) {
    const raw = groups?.raw?.trim() ?? "";
    if (raw === "" || /[*<>{}\s]/u.test(raw)) {
      continue;
    }
    if (REPO_PREFIX.test(raw)) {
      const clean = raw.split("#")[0]?.replace(/:[\d-]+$/u, "") ?? "";
      if (clean !== "" && !existsSync(clean)) {
        dead.push(raw);
      }
      continue;
    }
    if (
      /^[\w./+-]+\.(?:ts|swift)$/u.test(raw) &&
      !REPO_FILES.some((path) => `/${path}`.endsWith(`/${raw}`))
    ) {
      dead.push(raw);
    }
  }
  return dead;
};

test("AGENTS.md and .claude/rules/*.md point only at repo paths that exist", () => {
  const dead = RULE_FILES.flatMap((file) =>
    deadRulePathsOf(readFileSync(file, "utf8")).map(
      (path) => `${file}: ${path}`
    )
  );
  expect(dead).toEqual([]);
});

test("stale repo or code paths in rule docs are refused while globs, placeholders and fences pass", () => {
  expect(
    deadRulePathsOf(
      [
        "See `apps/server/src/gone.ts`, `docs/missing.md#sec`, and `host/http/oauth.ts`.",
        "Ignore `apps/server/**`, `docs/<name>.md`, `packages/{a,b}`, and `apps/server/src/core/clock.ts`.",
        "```ts",
        "`apps/server/src/example-only.ts` `host/http/fake.ts`",
        "```",
      ].join("\n")
    )
  ).toEqual([
    "apps/server/src/gone.ts",
    "docs/missing.md#sec",
    "host/http/oauth.ts",
  ]);
});

const HELPER_FILE_EXT = /\.(?:ts|swift|json)$/u;
const IDENT_PARTS = /[A-Za-z_]\w*/gu;

/** Resolve a file or directory reference from `docs/helpers.md` against tracked repo files. */
const resolveHelperRefs = (ref: string, files: readonly string[]): string[] => {
  if (ref.endsWith("/")) {
    return files.filter((p) => p.startsWith(ref) || p.includes(`/${ref}`));
  }
  if (files.includes(ref)) {
    return [ref];
  }
  return files.filter((p) => `/${p}`.endsWith(`/${ref}`));
};

/** Backticked symbols in `docs/helpers.md` table rows that do not appear in any of the row's cited files. */
const missingHelperSymbolsOf = (
  text: string,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
  files: readonly string[] = REPO_FILES
): string[] => {
  const cache = new Map<string, string>();
  const readCached = (path: string) => {
    const hit = cache.get(path);
    if (hit !== undefined) {
      return hit;
    }
    const content = read(path);
    cache.set(path, content);
    return content;
  };
  const missing: string[] = [];
  for (const line of text.split("\n")) {
    if (
      !line.startsWith("| ") ||
      line.startsWith("| Need ") ||
      line.startsWith("| ---")
    ) {
      continue;
    }
    const cols = line
      .split("|")
      .map((c) => c.trim())
      .slice(1, -1);
    const [, helperCol = "", fileCol = ""] = cols;
    const syms = [...helperCol.matchAll(INLINE_CODE)].map(
      ({ groups }) => groups?.raw?.trim() ?? ""
    );
    const fileRefs = [...fileCol.matchAll(INLINE_CODE)].map(
      ({ groups }) => groups?.raw?.trim() ?? ""
    );
    const resolved = fileRefs.flatMap((ref) => resolveHelperRefs(ref, files));
    const corpus = resolved.map(readCached).join("\n");
    for (const raw of syms) {
      if (raw === "" || HELPER_FILE_EXT.test(raw)) {
        continue;
      }
      const parts = [...raw.matchAll(IDENT_PARTS)].map(([part]) => part);
      if (
        parts.length > 0 &&
        !parts.every((part) => new RegExp(`\\b${part}\\b`, "u").test(corpus))
      ) {
        missing.push(`${raw} not in ${fileRefs.join(", ")}`);
      }
    }
  }
  return missing;
};

test("docs/helpers.md cites only symbols that exist in their named file", () => {
  expect(
    missingHelperSymbolsOf(readFileSync("docs/helpers.md", "utf8"))
  ).toEqual([]);
});

test("drifted or missing helper symbols in docs/helpers.md are refused", () => {
  const sample = [
    "| Need | Helper | File |",
    "| --- | --- | --- |",
    "| Good | `realHelper`, `Box.open` | `core/real.ts` |",
    "| Drifted | `ghostHelper`, `Box.gone` | `core/real.ts` |",
  ].join("\n");
  expect(
    missingHelperSymbolsOf(
      sample,
      () =>
        "export const realHelper = 1; export interface Box { open(): void }",
      ["apps/server/src/core/real.ts"]
    )
  ).toEqual([
    "ghostHelper not in core/real.ts",
    "Box.gone not in core/real.ts",
  ]);
});
