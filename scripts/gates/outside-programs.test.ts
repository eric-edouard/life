import { expect, test } from "bun:test";
import { join } from "node:path";

import { Glob } from "bun";

// "It works on my computer" is often a program Homebrew put there. Every program Life's servers look for by name is here
// with where a new user gets it, or what they lose without it. A new name fails until someone answers that.

const ROOT = join(import.meta.dir, "../..");

/** Where a new user has each program from; `lost`, what does not work without it. */
const PROGRAMS: Record<
  string,
  { from: "Life ships it" | "macOS" | "optional"; lost?: string }
> = {
  afconvert: { from: "macOS", lost: "nothing: ffmpeg comes first" },
  ffmpeg: { from: "Life ships it" },
  "llama-server": { from: "Life ships it" },
  osascript: { from: "macOS", lost: "a PDF's words on Windows" },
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
  /\b(?:Bun\.which|binaryPathOf|resolveBinary)\(\s*"(?<name>[^"]+)"/gu;

test("every outside program Life's servers look for is one a new user has, or says what they lose", async () => {
  const found = new Set<string>();
  for (const dir of ["apps/server/src", "apps/voice-server/src", "packages"]) {
    for await (const file of new Glob("**/*.ts").scan(join(ROOT, dir))) {
      if (/\.test\.ts$|test-support|test-data|node_modules/u.test(file)) {
        continue;
      }
      const source = await Bun.file(join(ROOT, dir, file)).text();
      for (const match of source.matchAll(LOOKED_FOR)) {
        found.add(match.groups?.name ?? "");
      }
    }
  }
  expect([...found].toSorted()).toEqual(Object.keys(PROGRAMS).toSorted());
});
