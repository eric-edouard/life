import "../../test-data/only-in-tests";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Content-addressed, shared by test workers and subsequent runs. Data paths belong in the fake's environment,
// not its source. Publish atomically so another worker never launches a partially written fake.
const folder = join(tmpdir(), "life-runtime-fakes");
const written = new Map<string, string>();
const configs = new Map<string, string>();
mkdirSync(folder, { recursive: true });

const shellWordOf = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

function writeRuntimeFake(source: string, suffix: string) {
  const key = createHash("sha256").update(source).digest("hex") + suffix;
  const cached = written.get(key);
  if (cached) {
    return cached;
  }
  const file = join(folder, key);
  if (!existsSync(file)) {
    const pending = `${file}.${process.pid}.pending`;
    writeFileSync(pending, source, { mode: suffix === ".sh" ? 0o755 : 0o644 });
    renameSync(pending, file);
  }
  written.set(key, file);
  return file;
}

/** One Bun entry point for every fake; test-specific modules are data, never freshly written scripts. */
export const runtimeFakeCommand = (source: string) => {
  const program = process.execPath;
  return [
    program,
    writeRuntimeFake("await import(process.argv.splice(2, 1)[0]);\n", ".mjs"),
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`,
  ];
};

/** Executable-only APIs use a stable shim; only its parent's made-up settings are written per run. */
export function runtimeFakeShell(
  source: string,
  env: Record<string, string> = {}
) {
  const key = createHash("sha256").update(source).digest("hex");
  const file = join(folder, `${key}.${process.pid}.env`);
  const config = Object.entries(env)
    .map(([name, value]) => `export ${name}=${shellWordOf(value)}`)
    .join("\n");
  if (configs.get(file) !== config) {
    writeFileSync(file, config);
    configs.set(file, config);
  }
  return writeRuntimeFake(
    `#!/bin/sh\n. '${join(folder, key)}.'$PPID'.env'\n${source}\n`,
    ".sh"
  );
}

/** Launch Bun directly where command arrays are accepted; otherwise forward through one cached shim. */
export const runtimeFakeProgram = (
  source: string,
  env: Record<string, string> = {}
) =>
  runtimeFakeShell(
    `exec ${runtimeFakeCommand(source).map(shellWordOf).join(" ")} "$@"`,
    env
  );
