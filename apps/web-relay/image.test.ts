import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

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

const DepsManifest = z.object({
  dependencies: z.record(z.string(), z.string()),
});
const WorkspaceManifest = z.object({
  workspaces: z.object({ catalog: z.record(z.string(), z.string()) }),
});

describe("hygiene regressions", () => {
  it("relay-image-catalog-parity: standalone pins equal the catalog's installed resolution", () => {
    const workspace = WorkspaceManifest.parse(
      JSON.parse(read("../../package.json"))
    );
    const image = DepsManifest.parse(JSON.parse(read("image/package.json")));
    const relay = DepsManifest.parse(JSON.parse(read("package.json")));
    expect(
      Object.keys(image.dependencies).toSorted((a, b) => a.localeCompare(b))
    ).toStrictEqual(
      Object.keys(relay.dependencies).toSorted((a, b) => a.localeCompare(b))
    );
    for (const [name, pin] of Object.entries(image.dependencies)) {
      expect(relay.dependencies[name]).toBe("catalog:");
      const catalogRange = workspace.workspaces.catalog[name] ?? "";
      expect(Bun.semver.satisfies(pin, catalogRange)).toBe(true);
      expect(pin).toBe(resolved(read("../../bun.lock"), name) ?? "");
    }
  });
});
