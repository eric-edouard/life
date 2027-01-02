import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS, WINDOWS_SYSTEM } from "@life/server/src/core/platform";
import { exec, execOk } from "@life/server/src/core/proc";

import {
  smokeIsolatedRuntime,
  stageIsolatedRuntime,
} from "./isolated-pi/isolated-package";
import { STRANGERS_POLICY } from "./picture-pdf-tools";

const scripts = {
  bun: "",
  life: "life",
  npm: "npm/bin/npm-cli.js",
  npx: "npm/bin/npx-cli.js",
  pnpm: "pnpm/bin/pnpm.cjs",
};

// Windows needs both shells. Claude runs Git Bash, which doesn't resolve PATHEXT.
export async function writeLaunchers(bin: string, windows: boolean) {
  const bunPrimary = windows ? "../../bun.exe" : "../../../Helpers/bun";
  const bunFallback = windows ? "../../life.exe" : "../../../Helpers/life";
  for (const [name, entry] of Object.entries(scripts)) {
    const target = `../project-tools/node_modules/${entry}`;
    const shell =
      name === "life"
        ? `base=\${0%/*}\nunset BUN_BE_BUN\nexec "$base/${bunFallback}" "$@"`
        : entry
          ? `base=\${0%/*}\nexec "$base/node" "$base/${target}" "$@"`
          : `base=\${0%/*}\nexport BUN_BE_BUN=1\nif [ -n "\${LIFE_BUN:-}" ]; then\n  exec "$LIFE_BUN" "$@"\nelif [ -x "$base/${bunPrimary}" ]; then\n  exec "$base/${bunPrimary}" "$@"\nelse\n  exec "$base/${bunFallback}" "$@"\nfi`;
    await writeFile(join(bin, name), `#!/bin/sh\n${shell}\n`, { mode: 0o755 });
    if (windows) {
      const cmd =
        name === "life"
          ? 'set "BUN_BE_BUN="\r\n"%~dp0..\\..\\life.exe" %*'
          : entry
            ? `"%~dp0node.exe" "%~dp0${target.replaceAll("/", "\\")}" %*`
            : 'set "BUN_BE_BUN=1"\r\nif not defined LIFE_BUN if exist "%~dp0..\\..\\bun.exe" set "LIFE_BUN=%~dp0..\\..\\bun.exe"\r\nif not defined LIFE_BUN set "LIFE_BUN=%~dp0..\\..\\life.exe"\r\n"%LIFE_BUN%" %*';
      await writeFile(
        join(bin, `${name}.cmd`),
        `@echo off\r\nsetlocal\r\n${cmd}\r\n`
      );
    }
  }
}

/** The programs Life ships that a person may have a fuller copy of, in a folder of their own that comes last on the agents' PATH (`t3LaunchOf`). */
export async function writeFallbackLaunchers(dir: string, windows: boolean) {
  const bin = join(dir, "fallback-bin");
  await mkdir(bin, { recursive: true });
  const helpers = windows ? "../.." : "../../../Helpers";
  const ext = windows ? ".exe" : "";
  for (const [name, at] of [
    ["uv", "uv"],
    ["ffmpeg", "tools/bin/ffmpeg"],
    ["magick", windows ? "tools/ImageMagick/magick" : "tools/bin/magick"],
    ["pdfinfo", "tools/bin/pdfinfo"],
    ["pdftoppm", "tools/bin/pdftoppm"],
    ["pdftotext", "tools/bin/pdftotext"],
  ] as const) {
    const target = `${helpers}/${at}${ext}`;
    const shellLimits =
      windows && name === "magick"
        ? `export XDG_CONFIG_HOME="$(CDPATH= cd "\${0%/*}/../../tools" && pwd -W)"\n`
        : "";
    await writeFile(
      join(bin, name),
      `#!/bin/sh\n${shellLimits}exec "\${0%/*}/${target}" "$@"\n`,
      { mode: 0o755 }
    );
    if (windows) {
      // Life's limits hold whatever `policy.xml` is in the folder it runs in (`magickEnv`).
      const limits =
        name === "magick"
          ? 'setlocal\r\nset "XDG_CONFIG_HOME=%~dp0..\\..\\tools"\r\n'
          : "";
      await writeFile(
        join(bin, `${name}.cmd`),
        `@echo off\r\n${limits}"%~dp0${target.replaceAll("/", "\\")}" %*\r\n`
      );
    }
  }
  if (!windows) {
    await writeDeveloperToolsStandIn(dir);
  }
}

/**
 * What agents get on a Mac without Apple's developer tools, where `/usr/bin/python3` and `/usr/bin/git` only open their
 * install window. Those stubs run `$DEVELOPER_DIR/usr/bin/xcrun <tool> <arguments>`, and a login shell puts them before
 * any folder of Life's, so `t3LaunchOf` names this folder there. Python comes from Life's `uv`, git is Life's own.
 */
async function writeDeveloperToolsStandIn(dir: string) {
  const bin = join(dir, "developer-tools", "usr", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "xcrun"),
    `#!/bin/sh
helpers="\${0%/*}/../../../../../Helpers"
tool=$1
shift
case $tool in
  python3) exec "$helpers/uv" run -q --managed-python --no-project python "$@" ;;
  git) exec "$helpers/tools/bin/git" "$@" ;;
esac
if [ -x /Library/Developer/CommandLineTools/usr/bin/xcrun ]; then
  unset DEVELOPER_DIR
  exec /usr/bin/xcrun "$tool" "$@"
fi
echo "$tool needs Apple's developer tools, which this Mac doesn't have. For a Python package: uv run --managed-python --no-project --with <package> python" >&2
exit 127
`,
    { mode: 0o755 }
  );
}

/** Stage after the pinned T3 copy. Never mutate the verified cache or install into the builder's workspace. */
export async function stageProjectTools(dir: string, windows: boolean) {
  const temp = await mkdtemp(join(tmpdir(), "life-project-tools-"));
  const bin = join(dir, "bin");
  const modules = join(temp, "node_modules");
  const target = windows ? "win32-x64" : `darwin-${process.arch}`;
  try {
    for (const file of ["package.json", "bun.lock"]) {
      await copyFile(
        join(import.meta.dir, "project-tools", file),
        join(temp, file)
      );
    }
    await execOk(
      [
        "bun",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        "--linker",
        "hoisted",
        "--omit=optional",
        "--backend=copyfile",
      ],
      { cwd: temp, timeout: 180_000 }
    );
    const desktop = join(modules, "agent-desktop", "bin");
    const programs = windows
      ? ["agent-desktop"]
      : ["agent-desktop", "agent-desktop-macos-helper"];
    for (const name of programs) {
      const ext = windows ? ".exe" : "";
      const dest = join(bin, name + ext);
      await copyFile(join(desktop, `${name}-${target}${ext}`), dest);
      await chmod(dest, 0o755);
    }
    await rm(desktop, { recursive: true });
    await rm(join(modules, ".bin"), { recursive: true, force: true });
    const dist = join(modules, "pnpm", "dist");
    for (const file of await readdir(dist)) {
      if (file.endsWith(".node") && !file.includes(target)) {
        await rm(join(dist, file));
      }
    }
    const dest = join(dir, "project-tools");
    await mkdir(dest, { recursive: true });
    await cp(modules, join(dest, "node_modules"), { recursive: true });
    await writeLaunchers(bin, windows);
    await writeFallbackLaunchers(dir, windows);
    await stageIsolatedRuntime(dir, windows);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** Run after the helper and the bundled tools have landed, before sealing the installer. */
export async function smokeProjectTools(dir: string, helper: string) {
  const bin = join(dir, "bin");
  const fallback = join(dir, "fallback-bin");
  const git = join(dir, "..", "tools", "git");
  const scratch = await mkdtemp(join(tmpdir(), "life-smoke-tools-"));
  await writeFile(join(scratch, "policy.xml"), STRANGERS_POLICY);
  await writeFile(join(scratch, "words.txt"), "private words");
  const env = {
    DO_NOT_TRACK: "1",
    HOME: scratch,
    LIFE_BUN: helper,
    LIFE_OWNER_DATA_DIR: join(scratch, "data"),
    LIFE_STATE_DIR: join(scratch, "state"),
    PATH: WINDOWS
      ? [bin, join(git, "usr", "bin"), WINDOWS_SYSTEM, fallback].join(";")
      : `${bin}:/usr/bin:/bin:${fallback}`,
    ...(WINDOWS && {
      LOCALAPPDATA: scratch,
      PATHEXT: ".EXE;.CMD",
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: scratch,
    }),
  };
  const names = [
    "node",
    ...Object.keys(scripts).filter((name) => name !== "life"),
    "agent-desktop",
    "uv",
  ];
  const commands = [
    ...names.map((name) => `${name} --version`),
    "ffmpeg -version",
    "magick -version",
    ...["pdfinfo", "pdftoppm", "pdftotext"].map((name) => `${name} -v`),
    "life browser status",
  ].join(" && ");
  const shells = WINDOWS
    ? [
        [join(WINDOWS_SYSTEM, "cmd.exe"), "/d", "/c"],
        [join(git, "bin", "bash.exe"), "--noprofile", "--norc", "-c"],
      ]
    : [["/bin/sh", "-c"]];
  try {
    for (const shell of shells) {
      await execOk([...shell, commands], { cwd: bin, env, timeout: 60_000 });
      // As an agent at work in a stranger's folder runs it.
      const o = { cwd: scratch, env, timeout: 60_000 };
      await execOk([...shell, "magick -size 9x9 xc:red made.png"], o);
      const refused = await exec(
        [...shell, "magick text:words.txt stolen.png"],
        o
      );
      if (
        refused.code === 0 ||
        !existsSync(join(scratch, "made.png")) ||
        existsSync(join(scratch, "stolen.png"))
      ) {
        throw new Error("magick does not keep to Life's policy");
      }
    }
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
  await smokeIsolatedRuntime(
    dir,
    join(bin, WINDOWS ? "node.exe" : "node"),
    WINDOWS
  );
}
