// The dSYM store: every build installed on the phone or the Watch keeps its dSYMs here, outside any
// worktree, as <STORE>/<binary UUID>/<name>.dSYM beside build.json (commit, date and UUIDs).
// The installers and OTA build fill it for symbolicate.ts. Kept one day (the owner, 29 Dec 2026: 5 GB a day filled the
// disk); rebuilding a commit gives the same UUIDs, so an older build's come back (docs/voice/providers.md).

import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname } from "node:path";

import { clock, DAY } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";
import { Glob } from "bun";
import { z } from "zod";

import { releaseOutputDir } from "./release-output";

const KEPT_BUILD = z.object({ archivedAt: z.string().default("") });
const BUILD_FILE = /^[0-9A-F-]{36}\/build\.json$/;
const UUID_LINE = /^UUID: ([0-9A-F-]{36}) \((\w+)\) (.+)$/gm;

interface Dwarf {
  arch: string;
  bundle: string;
  file: string;
}

// Binary UUID to its DWARF file, for every dSYM bundle `pattern` matches under `dir`.
async function dwarfsIn(dir: string, pattern: string) {
  const bundles = existsSync(dir)
    ? [
        ...new Glob(pattern).scanSync({
          absolute: true,
          cwd: dir,
          onlyFiles: false,
        }),
      ]
    : [];
  const out =
    bundles.length > 0 ? await execOk(["dwarfdump", "--uuid", ...bundles]) : "";
  return new Map<string, Dwarf>(
    [...out.matchAll(UUID_LINE)].map(([, uuid = "", arch = "", file = ""]) => [
      uuid,
      { arch, bundle: file.slice(0, file.indexOf(".dSYM/") + 5), file },
    ])
  );
}

// A successful command may still list only an extension or a subset of the app's architectures.
export const verifyAppSymbols = async (
  binary: string,
  binaries: Record<string, string>
): Promise<void> => {
  const output = await execOk(["dwarfdump", "--uuid", binary]);
  const rows = [...output.matchAll(UUID_LINE)];
  if (
    rows.length === 0 ||
    rows.some(
      ([, uuid]) =>
        !(uuid !== undefined && uuid !== "" && Object.hasOwn(binaries, uuid))
    )
  ) {
    throw new Error("Missing symbols for the archived application");
  }
};

/** Deletes the binaries archived over a day ago. Anything not named by a UUID, or undated, stays. */
export async function deleteOldSymbols(store = releaseOutputDir("dsyms")) {
  const builds = [...new Glob("*/build.json").scanSync(store)].filter((file) =>
    BUILD_FILE.test(file)
  );
  await Promise.all(
    builds.map(async (file) => {
      const { archivedAt } = KEPT_BUILD.parse(
        await Bun.file(`${store}/${file}`).json()
      );
      if (clock().getTime() - Date.parse(archivedAt) > DAY) {
        await rm(`${store}/${dirname(file)}`, { force: true, recursive: true });
      }
    })
  );
}

// Keep each binary's debug symbols by UUID.
export async function archive(dir: string, pattern: string, commit: string) {
  const store = releaseOutputDir("dsyms");
  const found = await dwarfsIn(dir, pattern);
  if (found.size === 0) {
    throw new Error(`no dSYMs under ${dir}`);
  }
  const build = {
    archivedAt: clock().toISOString(),
    binaries: Object.fromEntries(
      [...found].map(([uuid, d]) => [uuid, basename(d.bundle)])
    ),
    commit,
  };
  await Promise.all(
    [...found].map(async ([uuid, { bundle }]) => {
      const into = `${store}/${uuid}`;
      await mkdir(into, { recursive: true });
      // Dated first: another build's cleanup must not take a framework both share while it is copied here.
      await Bun.write(
        `${into}/build.json`,
        `${JSON.stringify(build, null, 2)}\n`
      );
      await cp(bundle, `${into}/${basename(bundle)}`, { recursive: true });
    })
  );
  // Housekeeping never fails a release.
  await deleteOldSymbols(store).catch((error: unknown) => {
    process.stderr.write(`old dSYMs stay: ${String(error)}\n`);
  });
  return build;
}

// The DWARF file of each UUID the store has.
export async function findDwarfs(uuids: Iterable<string>) {
  const store = releaseOutputDir("dsyms");
  const sources = await Promise.all(
    [...uuids].map((uuid) => dwarfsIn(`${store}/${uuid}`, "*.dSYM"))
  );
  return new Map(sources.flatMap((source) => [...source]));
}

// The root checkout (the worktrees' common parent) and this one.
export function checkouts() {
  const common = gitOut(".", [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const top = gitOut(".", ["rev-parse", "--show-toplevel"]);
  return [...new Set([dirname(common), top])];
}
