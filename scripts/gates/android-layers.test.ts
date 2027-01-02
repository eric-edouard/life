import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import declared from "./android-folder-references.json" with { type: "json" };

// The Android app is one Gradle module, so Kotlin lets any package under `com.ericedouard.life` import any other.
// Five locks:
// 1. `connector/` imports no feature packages (only `connector`, `maclink`, root symbols, or std/third-party libs).
// 2. `ui/` imports no feature, shell, or connector packages (only `ui`, root symbols, or std/third-party libs).
// 3. Cross-package edges are declared in `android-folder-references.json` so new coupling is visible in the diff and
//    removed edges are deleted.
// 4. Non-root subpackages may not grow back-imports of root `App` or `Store` beyond `ROOT_IMPORT_CAPS`.
// 5. Full Kotlin package DAG (`com.ericedouard.life.<pkg>`) stays within `PACKAGE_DAG_CAPS` (zero non-root 2-cycles,
//    bounded non-root SCC size and root-importing package count) so cycle balls can never return.
const APP = "apps/android/app/src/main/kotlin/com/ericedouard/life/";
const CONNECTOR = "connector";
const CONNECTOR_ALLOWED = new Set([CONNECTOR, "maclink"]);
const UI = "ui";
const UI_ALLOWED = new Set([UI]);

// Shrinking baselines (registered in `scripts/gates/baselines.ts` with full repo-relative paths for `existedAtBase`):
// zeroed out — `connector/` imports no feature packages and `ui/` is a pure foundation leaf.
const CONNECTOR_FEATURE_EXCEPTIONS: Record<string, string[]> = {};
const UI_FORBIDDEN_EXCEPTIONS: Record<string, string[]> = {};

// Shrinking cap (registered in `scripts/gates/baselines.ts`) on non-root `.kt` files referencing root `App` or `Store`.
const ROOT_IMPORT_CAPS = {
  appFiles: 82,
  storeFiles: 20,
};

// Shrinking cap (registered in `scripts/gates/baselines.ts`) on full Kotlin package-graph cycles and root back-edges.
const PACKAGE_DAG_CAPS = {
  maxNonRootSccSize: 14,
  nonRootTwoCycles: 0,
  rootImportingPackages: 28,
};

const EXTERNAL_MODULES = new Set(["api", "watch"]);
const PACKAGE_DECL = /^\s*package\s+([a-zA-Z0-9_.]+)/mu;
const LIFE_REF =
  /\bcom\.ericedouard\.life\.([a-zA-Z0-9_]+(?:\.(?:[a-zA-Z0-9_]+|\*))*)/gu;

const PACKAGE_LINE = /^\s*package\s+[^\n]*$/gmu;
const LIFE_SUBPACKAGE = /\bcom\.ericedouard\.life\.([a-z][a-z0-9_]*)\./gu;
const ROOT_APP_REF = /\bcom\.ericedouard\.life\.App\b/u;
const ROOT_STORE_REF = /\bcom\.ericedouard\.life\.Store\b/u;

const relOf = (file: string) =>
  file.startsWith(APP) ? file.slice(APP.length) : file;

const folderOf = (file: string) => {
  const rel = relOf(file);
  return rel.includes("/") ? (rel.split("/", 1)[0] ?? "") : "root";
};

/**
 * Strips Kotlin line comments, nested block comments, char literals, and string literal text while preserving
 * `${...}` template expressions so FQN references inside templates remain visible. Pure.
 */
function kotlinCodeOf(text: string): string {
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  const scanString = (raw: boolean) => {
    i += raw ? 3 : 1;
    while (i < n) {
      if (raw && text.startsWith('"""', i)) {
        i += 3;
        return;
      }
      if (!raw && text[i] === "\\") {
        i += 2;
        continue;
      }
      if (!raw && text[i] === '"') {
        i += 1;
        return;
      }
      if (text[i] === "$" && text[i + 1] === "{") {
        i += 2;
        out.push(" ");
        let depth = 1;
        while (i < n && depth > 0) {
          if (text[i] === "{") {
            depth += 1;
            out.push("{");
            i += 1;
          } else if (text[i] === "}") {
            depth -= 1;
            if (depth > 0) {
              out.push("}");
            }
            i += 1;
          } else if (text.startsWith('"""', i)) {
            scanString(true);
          } else if (text[i] === '"') {
            scanString(false);
          } else if (text[i] === "'") {
            i += text[i + 1] === "\\" ? 4 : 3;
          } else {
            out.push(text[i] ?? "");
            i += 1;
          }
        }
        out.push(" ");
        continue;
      }
      if (text[i] === "\n") {
        out.push("\n");
      }
      i += 1;
    }
  };

  while (i < n) {
    if (text[i] === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < n && text[i] !== "\n") {
        i += 1;
      }
    } else if (text[i] === "/" && text[i + 1] === "*") {
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (text[i] === "\n") {
            out.push("\n");
          }
          i += 1;
        }
      }
      out.push(" ");
    } else if (text.startsWith('"""', i)) {
      scanString(true);
      out.push(" ");
    } else if (text[i] === '"') {
      scanString(false);
      out.push(" ");
    } else if (text[i] === "'") {
      i += 1;
      while (i < n && text[i] !== "'" && text[i] !== "\n") {
        i += text[i] === "\\" ? 2 : 1;
      }
      if (text[i] === "'") {
        i += 1;
      }
      out.push(" ");
    } else {
      out.push(text[i] ?? "");
      i += 1;
    }
  }
  return out.join("");
}

interface Reference {
  file: string;
  from: string;
  to: string;
}

/** Each cross-package reference a Kotlin file makes under `com.ericedouard.life.<pkg>.`, via import or FQN. Pure. */
function referencesOf(sources: Record<string, string>): Reference[] {
  const knownFolders = new Set(
    Object.keys(sources)
      .filter((file) => relOf(file).includes("/"))
      .map(folderOf)
  );
  const refs: Reference[] = [];
  for (const [file, text] of Object.entries(sources)) {
    const from = folderOf(file);
    const cleaned = kotlinCodeOf(text).replace(PACKAGE_LINE, "");
    const targets = new Set<string>();
    for (const [, to = ""] of cleaned.matchAll(LIFE_SUBPACKAGE)) {
      if (to !== from && knownFolders.has(to)) {
        targets.add(to);
      }
    }
    for (const to of [...targets].toSorted()) {
      refs.push({ file, from, to });
    }
  }
  return refs;
}

/** Feature packages referenced by `connector/` files (anything outside `connector` and `maclink`). Pure. */
function connectorFeatureImportsOf(
  references: Reference[]
): Record<string, string[]> {
  const byFile: Record<string, string[]> = {};
  for (const { file, from, to } of references) {
    if (from === CONNECTOR && !CONNECTOR_ALLOWED.has(to)) {
      byFile[file] = [...new Set([...(byFile[file] ?? []), to])].toSorted();
    }
  }
  return Object.fromEntries(
    Object.entries(byFile).toSorted(([a], [b]) => a.localeCompare(b))
  );
}

/** Non-`ui` packages referenced by `ui/` files. Pure. */
function uiForbiddenImportsOf(
  references: Reference[]
): Record<string, string[]> {
  const byFile: Record<string, string[]> = {};
  for (const { file, from, to } of references) {
    if (from === UI && !UI_ALLOWED.has(to)) {
      byFile[file] = [...new Set([...(byFile[file] ?? []), to])].toSorted();
    }
  }
  return Object.fromEntries(
    Object.entries(byFile).toSorted(([a], [b]) => a.localeCompare(b))
  );
}

/** Which packages each package references. Pure. */
function foldersNamedOf(references: Reference[]): Record<string, string[]> {
  const named: Record<string, Set<string>> = {};
  for (const { from, to } of references) {
    (named[from] ??= new Set()).add(to);
  }
  return Object.fromEntries(
    Object.entries(named)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([from, targets]) => [from, [...targets].toSorted()])
  );
}

/** Non-root `.kt` files referencing root `App` or `Store` (via import or FQN). Pure. */
function rootImportCountsOf(sources: Record<string, string>): {
  appFiles: number;
  storeFiles: number;
} {
  let appFiles = 0;
  let storeFiles = 0;
  for (const [file, text] of Object.entries(sources)) {
    if (!relOf(file).includes("/")) {
      continue;
    }
    const cleaned = kotlinCodeOf(text).replace(PACKAGE_LINE, "");
    if (ROOT_APP_REF.test(cleaned)) {
      appFiles += 1;
    }
    if (ROOT_STORE_REF.test(cleaned)) {
      storeFiles += 1;
    }
  }
  return { appFiles, storeFiles };
}

interface PackageDagMetrics {
  maxNonRootSccSize: number;
  nonRootTwoCycles: number;
  rootImportingPackages: number;
}

/**
 * Full Kotlin package-level dependency metrics (including nested packages like `settings.phone`):
 * counts non-root 2-cycles, largest non-root strongly connected component (Tarjan), and packages importing `(root)`.
 * Excludes generated `R`, `BuildConfig`, and separate Gradle modules (`api`, `watch`). Pure.
 */
function packageDagMetricsOf(
  sources: Record<string, string>
): PackageDagMetrics {
  const pkgOf = (text: string) => {
    const match = PACKAGE_DECL.exec(text);
    const full = match?.[1] ?? "com.ericedouard.life";
    return full === "com.ericedouard.life"
      ? "(root)"
      : full.replace(/^com\.ericedouard\.life\./u, "");
  };
  const allPkgs = new Set<string>();
  const filePkg = new Map<string, string>();
  const cleanedByFile = new Map<string, string>();
  for (const [file, text] of Object.entries(sources)) {
    const cleaned = kotlinCodeOf(text);
    const pkg = pkgOf(cleaned);
    allPkgs.add(pkg);
    filePkg.set(file, pkg);
    cleanedByFile.set(file, cleaned);
  }
  const edges = new Map<string, Set<string>>();
  for (const pkg of allPkgs) {
    edges.set(pkg, new Set());
  }
  for (const [file, cleaned] of cleanedByFile) {
    const from = filePkg.get(file) ?? "(root)";
    const body = cleaned.replace(PACKAGE_LINE, "");
    for (const [, rest = ""] of body.matchAll(LIFE_REF)) {
      if (
        rest === "R" ||
        rest.startsWith("R.") ||
        rest === "BuildConfig" ||
        rest.startsWith("BuildConfig.")
      ) {
        continue;
      }
      const parts = rest.split(".");
      if (EXTERNAL_MODULES.has(parts[0] ?? "")) {
        continue;
      }
      let matched: string | undefined;
      for (let i = parts.length - 1; i >= 1; i -= 1) {
        const candidate = parts.slice(0, i).join(".");
        if (allPkgs.has(candidate)) {
          matched = candidate;
          break;
        }
      }
      const to = matched ?? "(root)";
      if (to !== from) {
        edges.get(from)?.add(to);
      }
    }
  }
  const nonRootPkgs = [...allPkgs].filter((pkg) => pkg !== "(root)").toSorted();
  let nonRootTwoCycles = 0;
  for (let i = 0; i < nonRootPkgs.length; i += 1) {
    for (let j = i + 1; j < nonRootPkgs.length; j += 1) {
      const a = nonRootPkgs[i] ?? "";
      const b = nonRootPkgs[j] ?? "";
      if (edges.get(a)?.has(b) === true && edges.get(b)?.has(a) === true) {
        nonRootTwoCycles += 1;
      }
    }
  }
  let rootImportingPackages = 0;
  for (const pkg of nonRootPkgs) {
    if (edges.get(pkg)?.has("(root)") === true) {
      rootImportingPackages += 1;
    }
  }
  let nextIdx = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  let maxNonRootSccSize = nonRootPkgs.length > 0 ? 1 : 0;
  const strongConnect = (v: string) => {
    index.set(v, nextIdx);
    low.set(v, nextIdx);
    nextIdx += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (w === "(root)") {
        continue;
      }
      if (!index.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if (low.get(v) === index.get(v)) {
      let size = 0;
      while (stack.length > 0) {
        const w = stack.pop() ?? "";
        onStack.delete(w);
        size += 1;
        if (w === v) {
          break;
        }
      }
      if (size > maxNonRootSccSize) {
        maxNonRootSccSize = size;
      }
    }
  };
  for (const pkg of nonRootPkgs) {
    if (!index.has(pkg)) {
      strongConnect(pkg);
    }
  }
  return { maxNonRootSccSize, nonRootTwoCycles, rootImportingPackages };
}

const sources = Object.fromEntries(
  repoFiles(LIFE_CODE_DIR, [APP], [".kt"]).map((file) => [
    file,
    readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
  ])
);
const references = referencesOf(sources);

test("android-connector-imports-no-feature: connector/ only imports connector, maclink, or std/third-party libs", () => {
  const actual = connectorFeatureImportsOf(references);
  expect(
    actual,
    "connector/ must not import feature packages (only connector, maclink, root symbols, or std/third-party libs). Move the helper to its feature package or pass plain values. If you removed one of the listed exceptions, delete it from CONNECTOR_FEATURE_EXCEPTIONS in scripts/gates/android-layers.test.ts."
  ).toEqual(CONNECTOR_FEATURE_EXCEPTIONS);
});

test("android-ui-imports-no-feature: ui/ only imports ui, root symbols, or std/third-party libs", () => {
  const actual = uiForbiddenImportsOf(references);
  expect(
    actual,
    "ui/ must not import feature, shell, or connector packages (only ui, root symbols, or std/third-party libs). Move the coupled helper to its owning package or pass plain values/callbacks. If you removed one of the listed exceptions, delete it from UI_FORBIDDEN_EXCEPTIONS in scripts/gates/android-layers.test.ts."
  ).toEqual(UI_FORBIDDEN_EXCEPTIONS);
});

test("android-folder-references: cross-package references match scripts/gates/android-folder-references.json", () => {
  const actual = foldersNamedOf(references);
  expect(
    actual,
    "Android cross-package references changed. Remove accidental new coupling, or if intentional declare it in scripts/gates/android-folder-references.json (and delete removed edges)."
  ).toEqual(declared);
});

test("android-root-imports: subpackage back-imports of root App and Store stay within ROOT_IMPORT_CAPS", () => {
  const actual = rootImportCountsOf(sources);
  expect(
    actual,
    "Subpackage back-imports of root `App`/`Store` changed. Pass narrow stores/callbacks instead of `App`/`Store`, or tighten ROOT_IMPORT_CAPS in scripts/gates/android-layers.test.ts if you reduced them."
  ).toEqual(ROOT_IMPORT_CAPS);
});

test("android-package-dag: full Kotlin package graph stays within PACKAGE_DAG_CAPS (zero non-root 2-cycles)", () => {
  const actual = packageDagMetricsOf(sources);
  expect(
    actual,
    "Android Kotlin package DAG regressed (or improved without tightening PACKAGE_DAG_CAPS). Break the cycle or root back-import, or tighten PACKAGE_DAG_CAPS in scripts/gates/android-layers.test.ts."
  ).toEqual(PACKAGE_DAG_CAPS);
});

test("a made-up wrong Android package reference is caught, and comments/strings/char literals/root symbols are handled", () => {
  const found = referencesOf({
    "answers/Wire.kt":
      "package com.ericedouard.life.answers\ninterface WireWord",
    "maclink/HeldAnswer.kt":
      "package com.ericedouard.life.maclink\nclass HeldAnswer",
    "connector/Good.kt": [
      "package com.ericedouard.life.connector",
      "import com.ericedouard.life.BuildConfig",
      "import com.ericedouard.life.MacLinkAddress",
      "import com.ericedouard.life.maclink.HeldAnswer",
      "val q = '\"'",
      "// import com.ericedouard.life.answers.WireWord",
      'val label = "com.ericedouard.life.answers.WireWord"',
    ].join("\n"),
    "connector/Bad.kt": [
      "package com.ericedouard.life.connector",
      "import com.ericedouard.life.answers.WireWord",
    ].join("\n"),
    "connector/BadFqn.kt": [
      "package com.ericedouard.life.connector",
      'val x = log("err\\n", com.ericedouard.life.thread.ToldStore(), "done")',
    ].join("\n"),
    "connector/BadTemplate.kt": [
      "package com.ericedouard.life.connector",
      ['val s = "$', '{com.ericedouard.life.answers.WireWord}"'].join(""),
    ].join("\n"),
    "thread/ToldStore.kt": [
      "package com.ericedouard.life.thread",
      "import com.ericedouard.life.connector.LifeAPI",
    ].join("\n"),
    "ui/Good.kt": [
      "package com.ericedouard.life.ui",
      "import com.ericedouard.life.R",
    ].join("\n"),
    "ui/Bad.kt": [
      "package com.ericedouard.life.ui",
      "import com.ericedouard.life.connector.LifeAPI",
    ].join("\n"),
  });
  expect(connectorFeatureImportsOf(found)).toEqual({
    "connector/Bad.kt": ["answers"],
    "connector/BadFqn.kt": ["thread"],
    "connector/BadTemplate.kt": ["answers"],
  });
  expect(uiForbiddenImportsOf(found)).toEqual({
    "ui/Bad.kt": ["connector"],
  });
  expect(foldersNamedOf(found)).toEqual({
    connector: ["answers", "maclink", "thread"],
    thread: ["connector"],
    ui: ["connector"],
  });
});

test("root App and Store back-imports are detected in subpackages while comments, strings, and root files are ignored", () => {
  const counts = rootImportCountsOf({
    "App.kt": "package com.ericedouard.life\nclass App",
    "MainActivity.kt": [
      "package com.ericedouard.life",
      "val s = com.ericedouard.life.Store.of(this)",
      "val a: com.ericedouard.life.App? = null",
    ].join("\n"),
    "thread/ImportsApp.kt": [
      "package com.ericedouard.life.thread",
      "import com.ericedouard.life.App",
    ].join("\n"),
    "pendant/UsesStoreFqn.kt": [
      "package com.ericedouard.life.pendant",
      "val s = com.ericedouard.life.Store.of(ctx)",
    ].join("\n"),
    "settings/UsesBothInTemplate.kt": [
      "package com.ericedouard.life.settings",
      "import com.ericedouard.life.App",
      ['val x = "$', '{com.ericedouard.life.Store.of(ctx)}"'].join(""),
    ].join("\n"),
    "ui/CommentsAndStringsOnly.kt": [
      "package com.ericedouard.life.ui",
      "// import com.ericedouard.life.App",
      "/* com.ericedouard.life.Store.of(ctx) */",
      'val a = "com.ericedouard.life.App"',
      'val b = """com.ericedouard.life.Store"""',
      "val c = '\"'",
    ].join("\n"),
  });
  expect(counts).toEqual({ appFiles: 2, storeFiles: 2 });
});

test("package DAG gate catches synthetic 2-cycles, 3-cycles, inline FQNs, and root back-imports while ignoring R and BuildConfig", () => {
  const metrics = packageDagMetricsOf({
    "App.kt": "package com.ericedouard.life\nclass App",
    "a/A.kt": [
      "package com.ericedouard.life.a",
      "import com.ericedouard.life.R",
      "import com.ericedouard.life.BuildConfig",
      "val debug = com.ericedouard.life.BuildConfig.DEBUG",
      "import com.ericedouard.life.b.B",
    ].join("\n"),
    "b/B.kt": [
      "package com.ericedouard.life.b",
      "val a = com.ericedouard.life.a.A()",
      "import com.ericedouard.life.c.C",
    ].join("\n"),
    "c/C.kt": [
      "package com.ericedouard.life.c",
      "import com.ericedouard.life.a.A",
      "val app: com.ericedouard.life.App? = null",
    ].join("\n"),
  });
  expect(metrics).toEqual({
    maxNonRootSccSize: 3,
    nonRootTwoCycles: 1,
    rootImportingPackages: 1,
  });
});
