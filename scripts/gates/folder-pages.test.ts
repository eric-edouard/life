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
  { dir: `${SERVER}models/` },
  { dir: `${SERVER}voice-server/` },
  { dir: `${SERVER}phone-push/` },
  { dir: `${SERVER}sources/` },
  { dir: `${SERVER}todo-list/` },
  { dir: "apps/voice-server/src/", isOrdered: true },
  { dir: "apps/ios/Life/" },
];
/** Folders of an ordered page that no zone holds: nothing checks what they import. */
const NO_ZONE = [
  "apps/server/src/test-data/",
  // shortcut: the wake model's files have no zone; one needs four rows in `exemptions.json`, for the zones that import it.
  "apps/voice-server/src/wake/",
];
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
const MAPS = ["README.md", "docs/README.md", "docs/architecture.md"];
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
