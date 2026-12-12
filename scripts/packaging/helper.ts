import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CODEX } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import { parseScriptArgs } from "../shared/script-cli";
import { REPORTING_FLAGS } from "./reporting-flags";

// The app's helper: Life compiled to one binary (`bun build --compile`), and the files it reads at run time (prompts,
// every page's assets, the pinned codex, pi and Life's pi extension) beside it, at the paths the code reads them from, for the app to pass as `LIFE_CODE_DIR`. Usage:
// `bun scripts/packaging/helper.ts [out]` (default dist/helper). `scripts/packaging/windows.ts` builds the same tree for Windows' `life.exe`
// (`buildResources`).

const ROOT = join(import.meta.dir, "../..");
/**
 * How Life is compiled, the Mac's helper and Windows' `life.exe` alike: the binary reads no `.env` or `bunfig.toml`
 * from the folder it starts in (an agent's, where the agent service's sessions and hooks run it), only Life's own settings.
 */
export const COMPILE_FLAGS = [
  "--compile",
  "--minify",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
];
const PI = join("node_modules", "@earendil-works", "pi-coding-agent");
/** Life's own bundles the helper runs as separate processes: the send guard's hook, its pi extension and its Terminal launcher. */
export const BUNDLES = [
  "agent-service/runtimes/send-guard-hook",
  "agent-service/runtimes/pi/pi-extension",
  "agent-service/runtimes/pi/pi-terminal",
];

/**
 * The files `LIFE_CODE_DIR` holds, into `resources`: the bundles above (each built for bun), pi and
 * the jiti it loads Life's extension with, the prompts, the assets and the skills, and the pinned codex at `codex` — the
 * Windows one for `scripts/packaging/windows.ts` — left out only when that other system's build isn't here; this system's must be.
 */
export async function buildResources(resources: string, codex = CODEX) {
  await mkdir(join(resources, "docs"), { recursive: true });
  await Promise.all([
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
  ]);
  if (existsSync(join(ROOT, codex))) {
    await cp(join(ROOT, codex), join(resources, codex));
  } else if (codex === CODEX) {
    throw new Error(`resources: no codex at ${codex}: run bun install`);
  } else {
    // Another system's build (`scripts/packaging/windows.ts`): this install may carry no codex for it.
    console.log(`resources: no codex build at ${codex}, left out`);
  }
  return resources;
}

const SRC = join(ROOT, "apps", "server", "src");

/**
 * Compiles the helper binary into `binaryOut` and builds its runtime `resourcesOut` in parallel.
 * Both `scripts/packaging/app.ts` and the standalone CLI call this.
 */
export const buildHelper = async (
  binaryOut: string,
  resourcesOut: string
): Promise<void> => {
  await mkdir(dirname(binaryOut), { recursive: true });
  await Promise.all([
    execOk(
      [
        "bun",
        "build",
        ...COMPILE_FLAGS,
        ...REPORTING_FLAGS,
        join(SRC, "agent-service", "life-entry.ts"),
        join(SRC, "host", "search", "search-worker.ts"),
        "--outfile",
        binaryOut,
      ],
      { timeout: 300_000 }
    ),
    buildResources(resourcesOut),
  ]);
};

if (import.meta.main) {
  const {
    positionals: [out = join(ROOT, "dist", "helper")],
  } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/packaging/helper.ts [out]",
  });
  const resources = join(out, "resources");
  await rm(out, { force: true, recursive: true });
  await buildHelper(join(out, "life"), resources);
  console.log(`helper: ${join(out, "life")}, resources: ${resources}`);
}
