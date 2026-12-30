import { expect, spyOn, test } from "bun:test";

import { z } from "zod";

import * as visibility from "../../../memory/reads/hidden-visibility";
import { seedMatterEvents } from "../../../test-data/test-matters";
import * as matters from "../../matters/matter-rows";
import { withinBudgetOf } from "../mcp-tool";
import { MATTER_TOOLS } from "./matter-tools";

const Result = z.object({
  total: z.number(),
  show: z.string().optional(),
  version: z.string(),
  matters: z.array(z.looseObject({ id: z.string() })),
});
const read = async (args: object, isMainSession = true) => {
  const tool = MATTER_TOOLS.find((t) => t.name === "read_matters");
  if (!tool) throw new Error("Missing read_matters");
  return Result.parse(
    await Reflect.apply(tool.run, undefined, [
      { view: "compact", ...args },
      { server: { isMainSession } },
    ])
  );
};

test("compact list fits a large book and exposes the selector only to main", async () => {
  const rows = Array.from({ length: 138 }, (_, i) => ({
    id: `matter_${String(i).padStart(12, "0")}`,
    name: `Order replacement garden supplies ${i}`,
    needsYou: false,
    areas: ["Home"],
    projects: ["Garden"],
    status: "moving",
  }));
  const list = spyOn(matters, "readMatterList").mockResolvedValue(rows);
  try {
    const result = await read({ state: "open", project: "Garden" });
    expect(result.total).toBe(138);
    expect(result.show).toContain(
      '{"matters":{"project":"Garden","state":"open"}}'
    );
    expect(
      Result.parse(JSON.parse(withinBudgetOf(result, 29900))).matters
    ).toHaveLength(138);
    expect((await read({}, false)).show).toBeUndefined();
    expect(list).toHaveBeenLastCalledWith({ state: "running" });
    await expect(read({ state: "closed" })).rejects.toThrow();
    await expect(read({ includeHidden: true })).rejects.toThrow();
  } finally {
    list.mockRestore();
  }
});

test("compact reads report an unknown filter before offering a fence", async () => {
  await expect(read({ project: "unknown-project" })).rejects.toThrow(
    /project/i
  );
});

test("hidden subjects stay out of list counts and links", async () => {
  const id = "matter_aabbccddeeff";
  seedMatterEvents([
    {
      id,
      matterKey: id,
      title: "Repair the latch",
      goal: "Latch works",
      at: new Date().toISOString(),
    },
  ]);
  expect((await read({ state: "open" })).matters.map((m) => m.id)).toContain(
    id
  );
  const current = await visibility.readHiddenSubjectsNow();
  const hidden = spyOn(visibility, "readHiddenSubjectsNow").mockResolvedValue({
    ...current,
    isMatterHidden: () => true,
  });
  try {
    const result = await read({ state: "open" });
    expect(result.total).toBe(0);
    expect(hidden).toHaveBeenCalledWith(undefined, undefined, {
      mustBeCurrent: true,
    });
  } finally {
    hidden.mockRestore();
  }
});
