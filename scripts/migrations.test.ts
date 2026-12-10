import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// Under the rebuild ruling (docs/plans/2026-12-10-rebuild-data-changes.md), live-data release migrations are gone.
test("architecture-migration-legacy-ratchet: retired host/migrate.ts does not return", () => {
  expect(
    existsSync(join(LIFE_CODE_DIR, "apps/server/src/host/migrate.ts"))
  ).toBe(false);
});
