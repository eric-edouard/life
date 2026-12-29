import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { parseScriptArgs } from "../shared/script-cli";
import { REPORTING_FLAGS } from "./reporting-flags";

// The app's helper: Life compiled to one binary (`bun build --compile`), and the files it reads at run time (prompts,
// every page's assets, the send guard's hook) beside it, at the paths the code reads them from, for the app to pass as `LIFE_CODE_DIR`. Usage:
// `bun scripts/packaging/helper.ts [out]` (default dist/helper). `scripts/packaging/windows.ts` builds the same tree for Windows' `life.exe`
// (`buildResources`).

/** Both signing inputs live outside Life.app, including on the first build. */
export const writeEntitlements = async (
  out: string,
  helper: string,
  app: string
): Promise<{ appEntitlements: string; entitlements: string }> => {
  await mkdir(out, { recursive: true });
  const entitlements = join(out, "helper.entitlements");
  const appEntitlements = join(out, "app.entitlements");
  await Promise.all([
    writeFile(entitlements, helper),
    writeFile(appEntitlements, app),
  ]);
  return { appEntitlements, entitlements };
};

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
/**
 * Native-host compile flags (`--aot` compiles JS/TS ahead of time; Bun 1.5 does not support cross-compiling `--aot`).
 */
export const NATIVE_COMPILE_FLAGS = [...COMPILE_FLAGS, "--aot"];
/** Life's own bundles the helper runs as separate processes: the send guard's hook. */
export const BUNDLES = ["agent-service/runtimes/send-guard-hook"];

/**
 * The files `LIFE_CODE_DIR` holds, into `resources`: the bundle above (built for bun), prompts, assets and skills.
 * Codex installs separately.
 */
export async function buildResources(resources: string) {
  await mkdir(join(resources, "docs"), { recursive: true });
  await Promise.all([
    ...BUNDLES.map((at) =>
      execOk(
        [
          "bun",
          "build",
          "--target=bun",
          join(ROOT, "apps", "server", "src", `${at}.ts`),
          "--outfile",
          join(resources, "apps", "server", "src", `${at}.js`),
        ],
        { timeout: 300_000 }
      )
    ),
    cp(
      join(
        ROOT,
        "apps",
        "server",
        "src",
        "agent-service",
        "runtimes",
        "send-guard-bunfig.toml"
      ),
      join(
        resources,
        "apps",
        "server",
        "src",
        "agent-service",
        "runtimes",
        "send-guard-bunfig.toml"
      )
    ),
    cp(join(ROOT, "docs", "brand.md"), join(resources, "docs", "brand.md")),
    cp(join(ROOT, "prompts"), join(resources, "prompts"), { recursive: true }),
    cp(join(ROOT, "assets"), join(resources, "assets"), { recursive: true }),
  ]);
  return resources;
}

const SRC = join(ROOT, "apps", "server", "src");

/**
 * Compiles the helper binary into `binaryOut` and builds its runtime `resourcesOut` in parallel.
 * Both `scripts/packaging/app.ts` and the standalone CLI call this.
 */
export const buildHelper = async (
  binaryOut: string,
  resourcesOut: string,
  version: string
): Promise<void> => {
  const publicMac = process.env.LIFE_PUBLIC_MAC_VERSION ?? "";
  await mkdir(dirname(binaryOut), { recursive: true });
  await Promise.all([
    execOk(
      [
        "bun",
        "build",
        ...NATIVE_COMPILE_FLAGS,
        ...REPORTING_FLAGS,
        // How the helper tells an update's new version from the one it replaced (`startup-admission.ts`).
        "--define",
        `process.env.LIFE_VERSION=${JSON.stringify(version)}`,
        // The Mac version the public feed holds, for a promoted build only (`release-platforms.ts`); else its own.
        "--define",
        `process.env.LIFE_PUBLIC_MAC_VERSION=${JSON.stringify(publicMac === "" ? version : publicMac)}`,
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
  await buildHelper(
    join(out, "life"),
    resources,
    process.env.LIFE_VERSION ?? "0.1.0"
  );
  await cp(
    process.execPath,
    join(out, process.platform === "win32" ? "bun.exe" : "bun")
  );
  console.log(`helper: ${join(out, "life")}, resources: ${resources}`);
}
