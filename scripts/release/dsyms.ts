// The dSYM store: every build installed on the phone or the Watch keeps its dSYMs here, outside any
// worktree, as <STORE>/<binary UUID>/<name>.dSYM beside a build.json (commit, date, UUIDs, and the Life work it carries
// on the phone: `life-work-live.ts` tells him once the phone runs it). install-phone.ts and the OTA build fill it;
// symbolicate.ts and Life's agent service read it.

import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { clock } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { exec } from "@life/server/src/core/proc";
import { Glob } from "bun";

const STORE = `${homedir()}/Library/Application Support/Life/voice/dsyms`;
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
    bundles.length > 0
      ? (await exec(["dwarfdump", "--uuid", ...bundles])).stdout
      : "";
  return new Map<string, Dwarf>(
    [...out.matchAll(UUID_LINE)].map(([, uuid = "", arch = "", file = ""]) => [
      uuid,
      { arch, bundle: file.slice(0, file.indexOf(".dSYM/") + 5), file },
    ])
  );
}

// The Life work a build of the checkout `tree` carries on the phone: read from that tree, the one built, never the
// installer's own (`life-work-shipped.json`, absent before it existed).
export function phoneLifeWorkIn(tree: string) {
  const file = `${tree}/apps/server/src/agent-service/t3/life-work-shipped.json`;
  const shipped: Record<string, string[]> = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  return Object.entries(shipped)
    .filter(([, where]) => where.includes("phone"))
    .map(([id]) => id);
}

// Copies every dSYM under `dir` (pattern relative to it), built from checkout `tree`, into the store, and says what it kept.
export async function archive(
  dir: string,
  pattern: string,
  commit: string,
  tree: string
) {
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
    lifeWork: phoneLifeWorkIn(tree),
  };
  await Promise.all(
    [...found].map(async ([uuid, { bundle }]) => {
      const into = `${STORE}/${uuid}`;
      await mkdir(into, { recursive: true });
      await cp(bundle, `${into}/${basename(bundle)}`, { recursive: true });
      await Bun.write(
        `${into}/build.json`,
        `${JSON.stringify(build, null, 2)}\n`
      );
    })
  );
  return build;
}

// The DWARF file of each UUID the store has.
export async function findDwarfs(uuids: Iterable<string>) {
  const sources = await Promise.all(
    [...uuids].map((uuid) => dwarfsIn(`${STORE}/${uuid}`, "*.dSYM"))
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
