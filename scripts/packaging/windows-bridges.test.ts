import { expect, test as it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  closingBeforeRename,
  licencesOf,
  strayLibrariesOf,
} from "./windows-bridges";

const imports = (...names: string[]) =>
  names.map((name) => `\tDLL Name: ${name}\n`).join("");

it("a bridge may need Windows' own libraries, and no other", () => {
  expect(
    strayLibrariesOf(imports("KERNEL32.dll", "api-ms-win-crt-heap-l1-1-0.dll"))
  ).toEqual([]);
  expect(
    strayLibrariesOf(
      imports("KERNEL32.dll", "libwinpthread-1.dll", "libgcc_s_seh-1.dll")
    )
  ).toEqual(["libwinpthread-1.dll", "libgcc_s_seh-1.dll"]);
  expect(() => strayLibrariesOf("")).toThrow("could not be read");
});

it("a bridge carries every licence text of what it is made of", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bridge-licences-"));
  try {
    const [bridge, library] = [join(dir, "bridge"), join(dir, "library@v1")];
    await Promise.all([mkdir(bridge), mkdir(library)]);
    await Promise.all([
      writeFile(join(bridge, "LICENSE"), "bridge terms"),
      writeFile(join(bridge, "LICENSE.exceptions"), "its exceptions"),
      writeFile(join(bridge, "main.go"), "code"),
      writeFile(join(library, "COPYING"), "library terms"),
    ]);
    const text = await licencesOf([bridge, library]);
    expect(text).toContain("==== bridge: LICENSE\n\nbridge terms");
    expect(text).toContain("its exceptions");
    expect(text).toContain("==== library@v1: COPYING\n\nlibrary terms");
    expect(text).not.toContain("code");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

it("LINE closes its config before Windows renames it, and says when that is no longer needed", () => {
  const write = "\t\t_, err = tempFile.Write(output)\n";
  const fixed = closingBeforeRename(`before\n${write}after\n`);
  expect(fixed).toBe(`before\n${write}\t\t_ = tempFile.Close()\nafter\n`);
  expect(() => closingBeforeRename(fixed)).toThrow("remove Life's own change");
  expect(() => closingBeforeRename("another file")).toThrow(
    "remove Life's own change"
  );
});
