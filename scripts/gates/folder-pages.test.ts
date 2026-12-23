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
const LINK = /\]\((?<path>[^)#\s:]*)(?:#(?<section>[^)\s]+))?\)/gu;
const TABLE_ROW = /^\| `(?<folder>[\w-]+\/)`.*$/gmu;
const BARE_FILE = /`(?<file>[\w.-]+\.ts)`/gu;

/** A heading's anchor, as GitHub makes it. */
const anchorOf = (heading: string) =>
  heading
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replaceAll(/\s/gu, "-");
const anchorsIn = (text: string) =>
  [...text.matchAll(/^#+ (?<heading>.+)$/gmu)].map(({ groups }) =>
    anchorOf(groups?.heading ?? "")
  );

/** Each link of map `file` to a file or section that isn't there, and each file a server folder's row names wrongly. */
const deadPointersOf = (file: string, text: string): string[] => [
  ...[...text.matchAll(LINK)].flatMap(({ groups }) => {
    const { path = "", section } = groups ?? {};
    const target = path === "" ? file : join(dirname(file), path);
    if (!existsSync(target)) {
      return [`no file ${target}`];
    }
    return section !== undefined &&
      target.endsWith(".md") &&
      !anchorsIn(
        target === file ? text : readFileSync(target, "utf8")
      ).includes(section)
      ? [`no section ${target}#${section}`]
      : [];
  }),
  ...[...text.matchAll(TABLE_ROW)].flatMap(([row, folder = ""]) => {
    const files = repoFiles(".", [`${SERVER}${folder}`], [".ts"]);
    return files.length === 0
      ? []
      : [...row.matchAll(BARE_FILE)]
          .map(({ groups }) => groups?.file ?? "")
          .filter((name) => !files.some((path) => path.endsWith(`/${name}`)))
          .map((name) => `no file ${name} in ${folder}`);
  }),
];

for (const map of MAPS) {
  test(`${map} points only at files and sections that exist`, () => {
    expect(deadPointersOf(map, readFileSync(map, "utf8"))).toEqual([]);
  });
}

test("a map's dead file, dead section and misplaced file are each refused", () => {
  const text = `# Here
[a](#here) [b](../AGENTS.md#invariants) [c](https://example.com/x#y)
[d](made-up.md) [e](../AGENTS.md#made-up) [f](#gone)
| \`core/\` | \`clock.ts\`, \`made-up.ts\` |
`;
  expect(deadPointersOf("docs/README.md", text)).toEqual([
    "no file docs/made-up.md",
    "no section AGENTS.md#made-up",
    "no section docs/README.md#gone",
    "no file made-up.ts in core/",
  ]);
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
