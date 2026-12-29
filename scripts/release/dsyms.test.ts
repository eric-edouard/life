import { expect, test as it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY } from "@life/server/src/core/clock";

import { deleteOldSymbols } from "./dsyms";

const uuid = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;

it("dsyms-kept-one-day: a build archived over 24 hours ago goes, a newer, undated or foreign one stays", async () => {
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
    await add(uuid(1), {}, DAY + 60_000);
    await add(uuid(2), {}, DAY - 60_000);
    await add(uuid(3), { archivedAt: undefined });
    await add("NOTES", {}, DAY + 60_000);
    await deleteOldSymbols(store);
    expect(readdirSync(store).toSorted()).toStrictEqual([
      uuid(2),
      uuid(3),
      "NOTES",
    ]);
  } finally {
    rmSync(store, { force: true, recursive: true });
  }
});
