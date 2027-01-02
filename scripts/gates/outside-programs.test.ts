import { expect, test } from "bun:test";
import { join } from "node:path";

import { Glob } from "bun";

// "It works on my computer" is often a program Homebrew put there. Every program Life's servers look for, or start, by a name written there is here
// with where a new user gets it, or what they lose without it. A new name fails until someone answers that.

const ROOT = join(import.meta.dir, "../..");

/** Where a new user has each program from; `lost`, what does not work without it. */
const PROGRAMS: Record<
  string,
  { from: "Life ships it" | "macOS" | "optional" | "the system"; lost?: string }
> = {
  afconvert: { from: "macOS", lost: "nothing: ffmpeg comes first" },
  diskutil: { from: "macOS", lost: "approval of Mac folder encryption" },
  sysctl: {
    from: "macOS",
    lost: "proof of a restart before deleting the original",
  },
  ffmpeg: { from: "Life ships it" },
  git: { from: "Life ships it" },
  "llama-server": { from: "Life ships it" },
  osascript: { from: "macOS", lost: "a PDF's words on Windows" },
  cat: { from: "the system" },
  du: { from: "the system" },
  explorer: { from: "the system" },
  id: { from: "the system" },
  ioreg: { from: "the system" },
  launchctl: { from: "the system" },
  open: { from: "the system" },
  pbpaste: { from: "the system" },
  ps: { from: "the system" },
  reg: { from: "the system" },
  scutil: { from: "the system" },
  sh: { from: "the system" },
  stty: { from: "the system" },
  sw_vers: { from: "the system" },
  taskkill: { from: "the system" },
  caffeinate: { from: "the system" },
  pgrep: { from: "the system" },
  "sandbox-exec": { from: "the system" },
  security: { from: "the system" },
  system_profiler: { from: "the system" },
  tar: { from: "the system" },
  taskpolicy: { from: "the system" },
  pdftoppm: {
    from: "optional",
    lost: "a scanned PDF's pages after its first",
  },
  pdftotext: { from: "optional", lost: "nothing on a Mac: PDFKit reads it" },
  pi: { from: "Life ships it" },
  restic: { from: "Life ships it" },
  sips: { from: "macOS", lost: "nothing: ffmpeg does it on Windows" },
  textutil: { from: "macOS", lost: "a Word file's words on Windows" },
};

const LOOKED_FOR =
  /\b(?:(?:Bun\.which|binaryPathOf|resolveBinary)\(\s*|(?:exec|execOk|Bun\.spawn|Bun\.spawnSync)\(\s*\[\s*)"(?<name>[^"]+)"/gu;

/** A program's name without its folder or `.exe`. */
const nameOf = (program: string) =>
  program
    .split("/")
    .at(-1)
    ?.replace(/\.exe$/u, "") ?? program;

test("every outside program Life's servers look for is one a new user has, or says what they lose", async () => {
  const found = new Set<string>();
  for (const dir of ["apps/server/src", "apps/voice-server/src", "packages"]) {
    for await (const file of new Glob("**/*.ts").scan(join(ROOT, dir))) {
      if (/\.test\.ts$|test-support|test-data|node_modules/u.test(file)) {
        continue;
      }
      const source = await Bun.file(join(ROOT, dir, file)).text();
      for (const match of source.matchAll(LOOKED_FOR)) {
        found.add(nameOf(match.groups?.name ?? ""));
      }
    }
  }
  expect([...found].toSorted()).toEqual(Object.keys(PROGRAMS).toSorted());
});
