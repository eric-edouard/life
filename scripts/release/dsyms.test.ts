import { expect, test as it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY } from "@life/server/src/core/clock";

import { deleteOldSymbols } from "./dsyms";

it("dsyms-kept-one-day: a build archived over 24 hours ago goes, a newer or undated one stays", async () => {
  const store = mkdtempSync(join(tmpdir(), "dsyms-"));
  const add = async (name: string, build: object, age = 0) =>
    await Promise.all([
      Bun.write(`${store}/${name}/Life.app.dSYM/x`, "x"),
      Bun.write(
        `${store}/${name}/build.json`,
        JSON.stringify({
          archivedAt: new Date(clock().getTime() - age).toISOString(),
          ...build,
        })
      ),
    ]);
  try {
    await add("OLD", {}, DAY + 60_000);
    await add("NEW", {}, DAY - 60_000);
    await add("UNDATED", { archivedAt: undefined });
    await Bun.write(`${store}/NOTES/x`, "x");
    await deleteOldSymbols(store);
    expect(readdirSync(store).toSorted()).toStrictEqual([
      "NEW",
      "NOTES",
      "UNDATED",
    ]);
  } finally {
    rmSync(store, { force: true, recursive: true });
  }
});
