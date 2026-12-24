import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";

import type { Pin } from "@life/server/src/core/pinned";
import { allowlistEnv, execOk } from "@life/server/src/core/proc";

import type { BridgeTarget } from "./bundled-tools";
import { bridgeNotices, bundleBridges } from "./bundled-tools";

// The messaging bridges in the Windows package: Life.app's recipe (`bundleBridges`) with a pinned Go and C compiler, so
// a runner's own tools never reach them. Each is `bridges\<network>.exe`, its licences in `licenses\bridges`.

const GO: Pin = {
  sha256: "d32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847",
  url: "https://go.dev/dl/go1.27.5.windows-amd64.zip",
};
/** GCC for 64-bit Windows, which builds the bridges' SQLite. */
const GCC: Pin = {
  sha256: "3c69305081e4a647144339a936244fcf7d3d9e558319e1ad7be2cd2886d4b6a1",
  url: "https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-23.1.3-14.0.0-ucrt-r3/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r3.zip",
};

/** The licences of what GCC adds to every program, which its archive leaves out (`licenses/`). */
const RUNTIME_LICENCES = "GCC-MinGW-runtime.txt";

/** The bridges' cache, outside the package's folder, which each build empties; workflows keep its `bridges-bin`. */
export const WINDOWS_BRIDGE_CACHE = join(
  import.meta.dir,
  "../../dist/windows-cache"
);

const LINE = "cmd/matrix-line";
/** The library LINE's bridge saves its config with, and the file of it that Life changes on Windows. */
const LINE_LIBRARY = "go.mau.fi/util";
const LINE_CHANGED = join("configupgrade", "upgrade.go");
const WRITES = "\t\t_, err = tempFile.Write(output)\n";
const CLOSES = "\t\t_ = tempFile.Close()\n";

/**
 * `source` closing the file it wrote before it takes the config's place, as the library does since v0.11.1: Windows
 * renames no open file, so LINE's bridge could not be set up. Throws once LINE's own version no longer needs it.
 */
export function closingBeforeRename(source: string) {
  if (source.split(WRITES).length !== 2 || source.includes(CLOSES)) {
    throw new Error(
      `LINE's ${LINE_LIBRARY} changed: remove Life's own change to it, or write it again`
    );
  }
  return source.replace(WRITES, WRITES + CLOSES);
}

const IMPORTED = /DLL Name: (\S+)/gu;
/** The libraries every Windows 10 and later has, among those a Go program with SQLite asks for. */
const WINDOWS_LIBRARY = /^(?:api-ms-win-crt-[a-z]+-l1-1-0|kernel32)\.dll$/iu;

/** The libraries that `objdump -p` says a program needs and Windows does not bring. Throws when it names none at all. */
export function strayLibrariesOf(objdump: string) {
  const needs = [...objdump.matchAll(IMPORTED)].map(([, name = ""]) => name);
  if (needs.length === 0) {
    throw new Error("a bridge's libraries could not be read");
  }
  return needs.filter((name) => !WINDOWS_LIBRARY.test(name));
}

const LICENCE = /^(?:licen[cs]e|copying|notice|patents)/iu;

/** Every licence text at the root of the folders `modules`, each under its folder's name. */
export async function licencesOf(modules: readonly string[]) {
  const texts = await Promise.all(
    modules.map(async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true });
      const files = entries
        .filter((f) => f.isFile() && LICENCE.test(f.name))
        .map((f) => f.name)
        .sort();
      return await Promise.all(
        files.map(
          async (file) =>
            `==== ${basename(dir)}: ${file}\n\n${await readFile(join(dir, file), "utf-8")}\n`
        )
      );
    })
  );
  return texts.flat().join("\n");
}

const licenceFileOf = (program: string) =>
  `${program.replace(/\.partial$/u, "")}.licences.txt`;

/**
 * The bridges for 64-bit Windows, built on Windows. `unpack` puts a pinned archive in a folder; the tools go to
 * `toolsDir`, only when a bridge is not in the cache.
 */
function windowsBridges(
  toolsDir: string,
  unpack: (pin: Pin, dest: string) => Promise<unknown>
): BridgeTarget {
  const goRoot = join(toolsDir, "go");
  const go = join(goRoot, "bin", "go.exe");
  const gccBin = join(toolsDir, "mingw64", "bin");
  const env = allowlistEnv(
    ["LOCALAPPDATA", "PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE"],
    {
      CC: join(gccBin, "gcc.exe"),
      CGO_ENABLED: "1",
      GOARCH: "amd64",
      GOENV: "off",
      GOFLAGS: "-mod=readonly",
      GOOS: "windows",
      GOTOOLCHAIN: "local",
      GOWORK: "off",
    }
  );
  const library = join(toolsDir, "line-library");
  return {
    check: async (file, { cmd, src }) => {
      const stray = strayLibrariesOf(
        await execOk([join(gccBin, "objdump.exe"), "-p", file])
      );
      if (stray.length > 0) {
        throw new Error(`${cmd} needs ${stray.join(", ")}`);
      }
      const modules = await execOk(
        [
          ...[go, "list", "-deps", "-tags", "goolm"],
          ...["-f", "{{with .Module}}{{.Dir}}{{end}}", `./${cmd}`],
        ],
        { cwd: src, env, timeout: 300_000 }
      );
      const dirs = new Set(modules.split(/\r?\n/u).filter(Boolean));
      dirs.delete(src);
      const licences = await licencesOf([src, goRoot, ...dirs]);
      await writeFile(
        licenceFileOf(file),
        cmd === LINE
          ? `${licences}\n==== ${LINE_LIBRARY}: ${LINE_CHANGED}, as Life changed it (one line, so Windows can save the config)\n\n${await readFile(join(library, LINE_CHANGED), "utf-8")}`
          : licences
      );
    },
    exe: ".exe",
    flags: async ({ cmd, src }) => {
      if (cmd !== LINE) {
        return [];
      }
      const options = { cwd: src, env, timeout: 300_000 };
      await execOk([go, "mod", "download", LINE_LIBRARY], options);
      const original = await execOk(
        [go, "list", "-m", "-f", "{{.Dir}}", LINE_LIBRARY],
        options
      );
      await cp(original.trim(), library, { recursive: true });
      // Go's own copies are read-only.
      const file = join(library, LINE_CHANGED);
      await chmod(file, 0o644);
      await writeFile(file, closingBeforeRename(await readFile(file, "utf-8")));
      const mod = join(toolsDir, "line.mod");
      await writeFile(
        mod,
        `${await readFile(join(src, "go.mod"), "utf-8")}\nreplace ${LINE_LIBRARY} => ${JSON.stringify(library)}\n`
      );
      await copyFile(join(src, "go.sum"), join(toolsDir, "line.sum"));
      return [`-modfile=${mod}`];
    },
    key: () => Promise.resolve([GO, GCC, CLOSES]),
    tools: async () => {
      await unpack(GO, toolsDir);
      await unpack(GCC, toolsDir);
      return { env, go };
    },
  };
}

/** The six bridges, their licences and where their sources are, in the package `app`. Any that is missing or fails stops the package. */
export async function stageWindowsBridges(
  app: string,
  toolsDir: string,
  unpack: (pin: Pin, dest: string) => Promise<unknown>
) {
  const licences = join(app, "licenses", "bridges");
  await mkdir(licences, { recursive: true });
  const built = await bundleBridges(
    join(app, "bridges"),
    WINDOWS_BRIDGE_CACHE,
    {
      target: windowsBridges(toolsDir, unpack),
    }
  );
  await Promise.all([
    ...built.map(({ cachedBin, name }) =>
      copyFile(licenceFileOf(cachedBin), join(licences, `${name}.txt`))
    ),
    writeFile(
      join(licences, "NOTICE.txt"),
      `${bridgeNotices({ line: `with one line changed in its library ${LINE_LIBRARY} (MPL 2.0; the changed file ends line.txt),` }).join("\n")}\nEach also carries parts of GCC and MinGW-w64: ${RUNTIME_LICENCES}.\n`
    ),
    copyFile(
      join(import.meta.dir, "../../licenses", RUNTIME_LICENCES),
      join(licences, RUNTIME_LICENCES)
    ),
  ]);
}
