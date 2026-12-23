import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { digest } from "@life/server/src/core/hash";
import {
  cachedDownload,
  MATURIN_WINDOWS,
  RUST_WINDOWS_PARTS,
  SYNAPSE_SOURCE,
  SYNAPSE_VERSION,
  SYNAPSE_WINDOWS_VERSION,
} from "@life/server/src/core/pinned";
import { allowlistEnv, execOk } from "@life/server/src/core/proc";

import { parseScriptArgs } from "../shared/script-cli";

// The bridges' homeserver for Windows. Synapse does not support Windows, so its pinned source takes
// `synapse-windows.patch` and is built, on Windows alone, into the wheel the package carries at `resources\synapse`
// (`homeserverInstallStepsOf` installs it from there), with the patched source and its licence beside it (AGPL v3).
// The Mac's wheel (`bundled-tools.ts`) stays unpatched. A patched source alone, on any system:
// `bun scripts/packaging/windows-synapse.ts <folder>`.
// At each Synapse update: the patch applies, the checks of both systems pass (`synapse-patch` and `packaged-homeserver`
// in `windows-codex.yml`), and a person reads what changed upstream in `synapse/media/filepath.py`.

const ROOT = join(import.meta.dir, "../..");
export const SYNAPSE_PATCH = join(import.meta.dir, "synapse-windows.patch");
/** Built wheels, kept between builds: `windows.ts` empties its own folder each time. */
const BUILT = join(ROOT, "dist", "synapse-windows");
/** The patched source's name in the package. */
const SOURCE_ARCHIVE = "synapse-source.tar.gz";
/** The licence, in Synapse's source and beside the wheel. */
const LICENSE = "LICENSE-AGPL-3.0";
/** maturin's arguments: Synapse's crates are checked against its own `Cargo.lock`. */
const BUILD = ["build", "--release", "--locked", "--strip"];
/** The Rust libraries compiled into the wheel, with each one's licence, beside it. */
const RUST_LICENSES = "RUST-LICENSES";
/** cargo's list of them for this target: name and version, licence, address. */
const CRATES = [
  "tree",
  "--locked",
  "--package=synapse",
  "--edges=normal",
  "--target=x86_64-pc-windows-msvc",
  "--prefix=none",
  "--format={p}|{l}|{r}",
];
const CRATE = /^(\S+) v([^\s|]+)[^|]*\|([^|]*)\|(\S*)/u;
const LICENSE_FILE =
  /(?:^|[\\/])(?:un)?(?:licen[cs]e|copying|copyright|notice)[^\\/]*$/iu;
const CODE_FILE = /\.(?:rs|py|go|c|h)$/iu;

/** Synapse's pinned source in the new folder `dest`, patched: each hunk fits exactly, or the build stops. */
export async function patchedSynapseSource(dest: string, tar = "tar") {
  await mkdir(dest, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), "life-synapse-source-"));
  try {
    const archive = await cachedDownload(SYNAPSE_SOURCE, work);
    await execOk([tar, "-xf", archive, "-C", dest, "--strip-components", "1"], {
      timeout: 300_000,
    });
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  // The ceiling keeps git from finding a repository above, whose own settings would decide what it applies.
  await execOk(["git", "-c", "core.autocrlf=false", "apply", SYNAPSE_PATCH], {
    cwd: dest,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: resolve(dest, "..") },
  });
}

/** Each crate `cargo tree` lists, with the licence texts its own source in `sources` carries. */
export async function rustLicensesOf(tree: string, sources: string) {
  const crates = new Map<string, string>();
  for (const line of tree.split("\n")) {
    const [, name, version, license, url] = CRATE.exec(line) ?? [];
    if (name === undefined || name === "" || name === "synapse") {
      continue;
    }
    const id = `${name}-${version}`;
    const dir = join(sources, id);
    const files = (await readdir(dir, { recursive: true }))
      .filter((file) => LICENSE_FILE.test(file) && !CODE_FILE.test(file))
      .sort();
    const texts = await Promise.all(
      files.map(async (file) =>
        (await stat(join(dir, file))).isFile()
          ? `--- ${file}\n${await readFile(join(dir, file), "utf-8")}`
          : ""
      )
    );
    crates.set(
      id,
      [`=== ${name} ${version}: ${license} ${url}`, ...texts].join("\n")
    );
  }
  if (crates.size === 0) {
    throw new Error("windows: cargo named no library of the messaging server");
  }
  return `The Rust libraries compiled into Synapse's wheel, unchanged, each with its licence as its authors ship it.
Rust's standard library (https://github.com/rust-lang/rust) is in it too, under the Apache License 2.0.

${[...crates.values()].join("\n")}`;
}

/** The folder of the built wheel, its patched source and licences, made once per source, patch, tools and build line. */
async function builtWindowsSynapse(tar: string) {
  const key = digest(
    "sha256",
    JSON.stringify([
      [SYNAPSE_SOURCE, MATURIN_WINDOWS, ...RUST_WINDOWS_PARTS],
      [BUILD, CRATES],
      await readFile(SYNAPSE_PATCH, "utf-8"),
    ]),
    16
  );
  const built = join(BUILT, key);
  if (existsSync(built)) {
    return built;
  }
  const partial = `${built}.partial`;
  // Never in Temp: that is in the user's home, and cargo obeys a `.cargo` in any folder above the one it builds.
  const work = await mkdtemp(
    join(process.env.ProgramData ?? "C:\\ProgramData", "life-synapse-")
  );
  try {
    const name = `matrix_synapse-${SYNAPSE_WINDOWS_VERSION}`;
    const src = join(work, name);
    const rust = join(work, "rust");
    await rm(partial, { force: true, recursive: true });
    await mkdir(partial, { recursive: true });
    await mkdir(join(rust, "bin"), { recursive: true });
    await patchedSynapseSource(src, tar);
    // Before the build, which leaves its own files in the source.
    await execOk([tar, "-czf", join(partial, SOURCE_ARCHIVE), name], {
      cwd: work,
      timeout: 300_000,
    });
    await copyFile(join(src, LICENSE), join(partial, LICENSE));
    // Unpacked in turn: Rust's parts share one folder.
    for (const [pin, dir, strip] of [
      [MATURIN_WINDOWS, join(rust, "bin"), "0"],
      ...RUST_WINDOWS_PARTS.map((part) => [part, rust, "2"] as const),
    ] as const) {
      const file = await cachedDownload(pin, work);
      await execOk([tar, "-xf", file, "-C", dir, "--strip-components", strip], {
        timeout: 600_000,
      });
    }
    // Only what Windows and its C++ tools need, so no key, flag or other Rust of the machine reaches the build.
    const system = process.env.SystemRoot ?? "C:\\Windows";
    const env = allowlistEnv(
      [
        "ProgramData",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "SystemDrive",
        "SystemRoot",
      ],
      {
        CARGO_HOME: join(work, "cargo"),
        PATH: `${join(rust, "bin")};${join(system, "System32")}`,
        TEMP: work,
        TMP: work,
        USERPROFILE: work,
      }
    );
    await execOk(
      [join(rust, "bin", "maturin.exe"), ...BUILD, "--out", partial],
      { cwd: src, env, timeout: 1_800_000 }
    );
    const tree = await execOk([join(rust, "bin", "cargo.exe"), ...CRATES], {
      cwd: src,
      env,
      timeout: 300_000,
    });
    // cargo keeps what it downloaded under one folder per registry, and Synapse uses crates.io alone.
    const registries = join(work, "cargo", "registry", "src");
    const [registry = ""] = await readdir(registries);
    await writeFile(
      join(partial, RUST_LICENSES),
      await rustLicensesOf(tree, join(registries, registry))
    );
    const wheels = (await readdir(partial)).filter((f) => f.endsWith(".whl"));
    if (wheels.length !== 1 || wheels[0]?.startsWith(`${name}-`) !== true) {
      throw new Error(
        `windows: expected one ${name} wheel, built ${wheels.join(", ") || "none"}`
      );
    }
    await rename(partial, built);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  return built;
}

/** What changed and where its source is, in the words the licence asks for. */
export const synapseNotice = () =>
  `Synapse ${SYNAPSE_WINDOWS_VERSION}, GNU Affero General Public License v3 (${LICENSE}).
Changed by Life from Synapse ${SYNAPSE_VERSION} (${SYNAPSE_SOURCE.url}) so that it runs on Windows.
Its complete changed source is ${SOURCE_ARCHIVE}, beside this file. Each changed file says so and when, near its top.
The Rust libraries compiled into it, with their licences, are in ${RUST_LICENSES}.
Built with maturin (${MATURIN_WINDOWS.url})
and Rust (${RUST_WINDOWS_PARTS[0]?.url}): maturin ${BUILD.join(" ")}
`;

/** The wheel, its patched source, licence and notice, in the package's `resources\synapse`. */
export async function stageWindowsSynapse(app: string, tar: string) {
  const built = await builtWindowsSynapse(tar);
  const dest = join(app, "resources", "synapse");
  await mkdir(dest, { recursive: true });
  for (const name of await readdir(built)) {
    await copyFile(join(built, name), join(dest, name));
  }
  await writeFile(join(dest, "NOTICE"), synapseNotice());
}

if (import.meta.main) {
  const {
    positionals: [dest],
  } = parseScriptArgs({ allowPositionals: true });
  if (dest === undefined || dest === "" || existsSync(dest)) {
    throw new Error(
      "usage: bun scripts/packaging/windows-synapse.ts <new folder for the patched source>"
    );
  }
  await patchedSynapseSource(resolve(dest));
}
