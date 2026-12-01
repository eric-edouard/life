import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { lexer, type Tokens, walkTokens } from "marked";
import shownFile from "../../../docs/design/shown-kinds.json";
import { type ShownKinds, tabsOf } from "./catalog";

const EXTERNAL_URL = /^(?:[\w+.-]+:|\/\/)/;
const IMPORT_ALIAS = /\s+as\s+/;
const DESIGN_ENTRY =
  /^docs\/design\/(?:\d{4}[^/]+\.html|\d{4}[^/]+\/index\.html)$/;

const design = "docs/design";
const root = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const tracked = (
  await Bun.$`git ls-files -co --exclude-standard`.cwd(root).text()
)
  .trim()
  .split("\n");
const paths = tracked.filter(
  (path) =>
    path.startsWith(`${design}/`) ||
    path.startsWith(".claude/skills/life-design/")
);
const files = new Set(tracked);
const links = new Map<string, Set<string>>();
const issues: string[] = [];
const shown = shownFile as ShownKinds;
const { HTMLRewriter: HtmlReader } = globalThis as typeof globalThis & {
  HTMLRewriter: typeof HTMLRewriter;
};

function checkLink(from: string, href: string) {
  if (!href || EXTERNAL_URL.test(href) || href.includes("${")) {
    return;
  }
  const [url = "", fragment] = href.split("#");
  const path = url.split("?")[0] ?? "";
  const to = path
    ? normalize(join(dirname(from), decodeURIComponent(path)))
    : from;
  const targets = links.get(from) ?? new Set();
  targets.add(to);
  links.set(from, targets);
  if (!(files.has(to) || tracked.some((file) => file.startsWith(`${to}/`)))) {
    issues.push(`${from}: missing ${href}`);
    return;
  }
  if (!fragment) {
    return;
  }
  const source = read(to);
  if (to.endsWith(".md")) {
    const headings = lexer(source)
      .filter((t): t is Tokens.Heading => t.type === "heading")
      .map((t) =>
        t.text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, "")
          .replaceAll(" ", "-")
      );
    if (headings.includes(fragment)) {
      return;
    }
  } else {
    if (
      [...source.matchAll(/\bid=["']([^"']+)["']/g)].some(
        (m) => m[1] === fragment
      )
    ) {
      return;
    }
    // The edge preview selects its example from the address bar. Its accepted keys live in the dispatch.
    if (
      source.includes("location.hash") &&
      [...source.matchAll(/(?:state === |const IN_TURN = \[)([^;\n]+)/g)].some(
        (m) => m[1]?.includes(JSON.stringify(fragment))
      )
    ) {
      return;
    }
  }
  issues.push(`${from}: missing fragment ${href}`);
}

for (const path of paths) {
  if (
    (path.startsWith(".claude/skills/life-design/") && path.endsWith(".md")) ||
    [
      `${design}/README.md`,
      `${design}/sources-of-truth.md`,
      `${design}/philosophy.md`,
    ].includes(path)
  ) {
    const tokens = lexer(read(path));
    for (const { href } of Object.values(tokens.links)) {
      checkLink(path, href);
    }
    walkTokens(tokens, (token) => {
      if (token.type === "link" || token.type === "image") {
        checkLink(path, token.href);
      }
    });
  }
  if (!/\.(html|js|css)$/.test(path)) {
    continue;
  }
  const source = read(path);
  if (path.endsWith(".html")) {
    const elements = new HtmlReader();
    for (const attr of ["href", "src"]) {
      elements.on(`[${attr}]`, {
        element: (el) => checkLink(path, el.getAttribute(attr) ?? ""),
      });
    }
    elements.transform(source);
  }
  // The prototype uses a namespace (L.AskCard); composed pages also use named imports and aliases.
  for (const [
    ,
    binding = "",
    spec = "",
    namespace = "",
    file = "",
  ] of source.matchAll(
    /^\s*(?:import|export)\s+(?:(?:(\w+)\s*(?:,\s*)?)?(?:\{([^}]+)\}|\*\s+as\s+(\w+))?\s*from\s*)?["'](\.[^"']+)["']/gm
  )) {
    checkLink(path, file);
    const target = join(dirname(path), file);
    if (!files.has(target)) {
      continue;
    }
    const { exports } = new Bun.Transpiler({ loader: "js" }).scan(read(target));
    const names = spec
      .split(",")
      .map((word) => word.trim().split(IMPORT_ALIAS)[0] ?? "")
      .filter(Boolean);
    if (binding) {
      names.push("default");
    }
    if (namespace) {
      for (const [, name] of source.matchAll(
        new RegExp(`\\b${namespace}\\.(\\w+)`, "g")
      )) {
        names.push(name ?? "");
      }
    }
    for (const name of new Set(names)) {
      if (!exports.includes(name)) {
        issues.push(`${path}: ${file} has no export ${name}`);
      }
    }
  }
  for (const [, file] of source.matchAll(
    /(?:@import\s+|\burl\(\s*|\bimport\(\s*)["'](\.[^"']+)["']/g
  )) {
    checkLink(path, file ?? "");
  }
}

test("the design index, decisions, assets and module imports resolve", () => {
  for (const state of [
    ...shown.scenes,
    ...Object.values(shown.entries).flatMap((entry) => entry.states ?? []),
  ]) {
    if ("page" in state && typeof state.page === "string") {
      checkLink(`${design}/shown-kinds.json`, state.page);
    }
  }
  expect(issues).toEqual([]);
});

test("each dated design is reachable from the catalog", () => {
  const catalog = tabsOf(read(`${design}/README.md`)).flatMap((tab) =>
    tab.entries.map((e) => join(design, e.path))
  );
  const reachable = new Set(catalog);
  for (const path of reachable) {
    for (const to of links.get(path) ?? []) {
      reachable.add(to);
    }
  }
  // A multi-page design may have supporting files and embedded scenes. Its entry point is index.html.
  const entries = paths.filter((path) => DESIGN_ENTRY.test(path));
  expect(entries.filter((path) => !reachable.has(path))).toEqual([]);
});

test("every secondary example control and cropped part has a target in App v4", () => {
  const page = catalogPrototype();
  const states = [
    ...shown.scenes,
    ...Object.values(shown.entries).flatMap((entry) => entry.states ?? []),
  ];
  const clicks = new Set(
    states.flatMap((state) => state.scene?.slice(1) ?? [])
  );
  const parts = new Set(
    states.flatMap((state) => (state.part ? [state.part] : []))
  );
  // Secondary controls are actual elements in the page. Crops can also target markup made by the script's add(class, html).
  const staticPage = new HtmlReader();
  for (const selector of clicks) {
    staticPage.on(selector, {
      element: () => {
        clicks.delete(selector);
      },
    });
  }
  staticPage.transform(page);
  const classes = [
    ...page.matchAll(/(?:\badd\(\s*|class(?:Name)?\s*=\s*)["']([\w -]+)["']/g),
  ]
    .map(([, names]) => `<div class="${names}"></div>`)
    .join("");
  const drawings = new HtmlReader();
  for (const selector of parts) {
    drawings.on(selector, {
      element: () => {
        parts.delete(selector);
      },
    });
  }
  drawings.transform(page + classes);
  expect([...clicks, ...parts]).toEqual([]);
});

function catalogPrototype() {
  const prototype = tabsOf(read(`${design}/README.md`)).find(
    (tab) => tab.title === "Prototype"
  )?.entries[0];
  if (!prototype) {
    throw new Error("Catalog has no prototype");
  }
  return read(join(design, prototype.path));
}
