import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { deletionsNow } from "../../memory/corrections/corrections";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import { stage } from "./export";
import { restore } from "./restore";

test("a fresh restore knows only deletions present at snapshot time and cannot replace newer memory", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-history-"));
  const id = "matter_00000000beef";
  const goal = "Return the library books";
  const earlier = join(root, "earlier");
  const source = {
    archive: join(root, "archive"),
    data: OWNER_DATA_DIR,
    state: LIFE_STATE_DIR,
  };
  try {
    appendMatterEvent({
      at: "2026-12-02T10:00:00.000Z",
      by: "owner",
      goal,
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: "2026-12-02T09:00:00.000Z", ref: "msg:whatsapp|books" },
      projects: [],
    });
    expect(readMatterById(id)?.goal).toBe(goal);
    await stage(earlier, source.archive);
    const ask = { refs: [id], said: "Forget the library errand" };
    const host = { addOnShownDerivedOf: () => Promise.resolve([]) };
    const preview = await deleteFromMemory(ask, host);
    if (!("confirm" in preview)) throw new Error("Missing deletion preview");
    await deleteFromMemory({ ...ask, confirm: preview.confirm }, host);
    expect(readMatterById(id)).toBeFalsy();
    const newer = readFileSync(CORRECTIONS);
    await expect(restore(earlier, source)).rejects.toThrow("not empty");
    expect(readFileSync(CORRECTIONS)).toEqual(newer);
    const fresh = {
      archive: join(root, "restored"),
      data: join(root, "data"),
      state: join(root, "state"),
    };
    await restore(earlier, fresh);
    const restored = (file: string) =>
      join(fresh.data, relative(OWNER_DATA_DIR, file));
    expect(
      readMatterById(
        id,
        deletionsNow(restored(CORRECTIONS)),
        restored(MATTER_LOG),
        join(fresh.state, "index.sqlite")
      )?.goal
    ).toBe(goal);
    expect(readMatterById(id)).toBeFalsy();
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}, 30_000);
