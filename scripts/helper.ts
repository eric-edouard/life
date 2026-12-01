import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { CODEX } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";

// The app's helper: Life compiled to one binary (`bun build --compile`), and the files it reads at run time (prompts,
// every page's assets, the pinned codex, the two ACP adapters, pi and Life's pi extension) beside it, at the paths the code reads them from, for the app to pass as `LIFE_CODE_DIR`. Usage:
// `bun scripts/helper.ts [out]` (default dist/helper). `scripts/windows.ts` builds the same tree for Windows' `life.exe`
// (`buildResources`).

const ROOT = join(import.meta.dir, "..");
const PI = join("node_modules", "@earendil-works", "pi-coding-agent");
/** The ACP adapters, each bundled whole for bun at the path `runtime-rows.ts` runs it from. */
const ADAPTERS = ["claude-agent-acp", "codex-acp"];
/** Life's own bundles the helper runs as separate processes: the send guard's hook, its pi extension and its Terminal launcher. */
const BUNDLES = [
  "desk/send-guard-hook",
  "desk/runtimes/pi-extension",
  "desk/runtimes/pi-terminal",
];

/**
 * The files `LIFE_CODE_DIR` holds, into `resources`: the bundles above and the ACP adapters (each built for bun), pi and
 * the jiti it loads Life's extension with, the prompts, the assets and the skills, and the pinned codex at `codex` — the
 * Windows one for `scripts/windows.ts` — left out only when that other system's build isn't here; this system's must be.
 */
export async function buildResources(resources: string, codex = CODEX) {
  await mkdir(join(resources, "docs"), { recursive: true });
  await Promise.all([
    ...ADAPTERS.map((name) => {
      const at = join(
        "node_modules",
        "@agentclientprotocol",
        name,
        "dist",
        "index.js"
      );
      return execOk(
        [
          "bun",
          "build",
          "--target=bun",
          join(ROOT, at),
          "--outfile",
          join(resources, at),
        ],
        { timeout: 300_000 }
      );
    }),
    // pi hands its extensions its own copy of its SDK (a subagent's), so the extension leaves it out.
    ...BUNDLES.map((at) =>
      execOk(
        [
          "bun",
          "build",
          "--target=bun",
          "--external",
          "@earendil-works/pi-coding-agent",
          join(ROOT, "apps", "server", "src", `${at}.ts`),
          "--outfile",
          join(resources, "apps", "server", "src", `${at}.js`),
        ],
        { timeout: 300_000 }
      )
    ),
    // pi ships bundled (its `dist/bundle`, which reads its `package.json`), run by the helper as bun; it loads Life's
    // extension with jiti, which it imports by name. Checked by running the pi runtime's tests from this layout.
    ...[
      join(PI, "package.json"),
      join(PI, "dist", "bundle"),
      join("node_modules", "jiti"),
    ].map((f) => cp(join(ROOT, f), join(resources, f), { recursive: true })),
    cp(join(ROOT, "prompts"), join(resources, "prompts"), { recursive: true }),
    cp(join(ROOT, "assets"), join(resources, "assets"), { recursive: true }),
    // Life's skills for its agents (the engineering playbook): pi lists them, a one-off project's first turn reads its path.
    cp(join(ROOT, "skills"), join(resources, "skills"), { recursive: true }),
  ]);
  if (existsSync(join(ROOT, codex))) {
    await cp(join(ROOT, codex), join(resources, codex));
  } else if (codex === CODEX) {
    throw new Error(`resources: no codex at ${codex}: run bun install`);
  } else {
    // Another system's build (`scripts/windows.ts`): this install may carry no codex for it.
    console.log(`resources: no codex build at ${codex}, left out`);
  }
  return resources;
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(ROOT, "dist", "helper");
  const resources = join(out, "resources");
  await rm(out, { force: true, recursive: true });
  await execOk(
    [
      "bun",
      "build",
      "--compile",
      "--minify",
      join(ROOT, "apps", "server", "src", "desk", "life-entry.ts"),
      join(ROOT, "apps", "server", "src", "memory", "search-worker.ts"),
      "--outfile",
      join(out, "life"),
    ],
    { timeout: 300_000 }
  );
  await buildResources(resources);
  console.log(`helper: ${join(out, "life")}, resources: ${resources}`);
}
