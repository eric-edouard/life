import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The relay's image installs from its own lockfile (`image/bun.lock`), outside the workspace: one version per package
// still, so the image runs what the tests ran.

const read = (path: string) =>
  readFileSync(join(import.meta.dir, path), "utf8");
const resolved = (lock: string, name: string) =>
  new RegExp(`"${name}": \\["${name}@([^"]+)"`).exec(lock)?.[1];

test("the image's lockfile resolves each package to the workspace's version", () => {
  const workspace = read("../../bun.lock");
  const image = read("image/bun.lock");
  for (const name of ["@number0/iroh", "zod"]) {
    expect(resolved(image, name)).toBeDefined();
    expect(resolved(image, name)).toBe(resolved(workspace, name));
  }
});
