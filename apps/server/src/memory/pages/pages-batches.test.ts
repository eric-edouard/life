import { expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { OWNER_DATA_DIR } from "../../core/paths";
import type { AskOnceOptions } from "../../models/contract/model-call";
import type { LocalPhotoCall } from "../../models/providers/local-photo";
import type { Observation } from "../../records/observation";
import { madeBy, unit } from "../../test-data/record-fixtures";
import { recordCorrections } from "../corrections/record-corrections";
import {
  EXTRACTED,
  OBSERVATIONS,
  pagePath,
  UNITS,
} from "../store/memory-paths";
import { pages } from "./pages";

const fact = (id: string, area: string): Observation => ({
  area,
  at: "2026-10-20T10:00:00.000Z",
  confidence: 1,
  date: "2026-10-20",
  id,
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
  quote: "q",
  schemaVersion: 1,
  source: { channel: "notes", ref: "n:0" },
  speaker: "person:me",
  subjects: [],
  text: `A fact about ${area}.`,
  type: "news",
  tz: "UTC",
  unit: "unit_000000000001",
  validFrom: null,
  validTo: null,
  when: null,
});

test("pages-written-per-batch: a page is on disk as its batch ends, so a run killed in a later page keeps it and the next run asks only for that page", async () => {
  // The run reports what changed since the data repo's last commit: this copy is a repo for the test.
  Bun.spawnSync(["git", "init", "-q", OWNER_DATA_DIR]);
  const areas = join(OWNER_DATA_DIR, "truth", "areas.yaml");
  writeFileSync(
    areas,
    "schemaVersion: 1\nareas:\n  - { id: garden, name: Garden }\n  - { id: shed, name: Shed }\n"
  );
  mkdirSync(OBSERVATIONS, { recursive: true });
  writeFileSync(
    join(OBSERVATIONS, "2026-10.jsonl"),
    `${[fact("obs_aaaaaaaaaaa1", "garden"), fact("obs_aaaaaaaaaaa2", "shed")].map((o) => JSON.stringify(o)).join("\n")}\n`
  );
  // The unit and the reading the facts stand on.
  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, "2026-10-09.jsonl"),
    `${JSON.stringify(unit({ source: "notes" }))}\n`
  );
  writeFileSync(
    EXTRACTED,
    `${JSON.stringify({ at: "2026-10-20T10:00:00.000Z", observations: 2, prompt: "p", run: "r1", schemaVersion: 1, unit: "unit_000000000001", unitHash: "0123456789abcdef" })}\n`
  );
  const garden = pagePath("area:garden");
  const shed = pagePath("area:shed");
  let gardenOnDisk = false;
  // Resolved by the garden page's own write, never by waiting on turns or time.
  let gardenWritten: () => void = () => undefined;
  const gardenDown = new Promise<void>((r) => {
    gardenWritten = r;
  });
  const files = await import("../../core/files");
  const realWrite = files.writeWhole;
  const write = spyOn(files, "writeWhole").mockImplementation((...args) => {
    realWrite(...args);
    if (args[0] === garden) {
      gardenWritten();
    }
  });
  const llm = await import("../../models/llm");
  const PageInput = z.object({ page: z.object({ ref: z.string() }) });
  function answer(o: LocalPhotoCall): Promise<string>;
  function answer(o: AskOnceOptions, retried?: boolean): Promise<unknown>;
  async function answer(o: AskOnceOptions | LocalPhotoCall): Promise<unknown> {
    if (PageInput.parse(o.input).page.ref === "area:shed") {
      // The shed's call ends after the garden's batch: the run is "killed" here.
      await gardenDown;
      gardenOnDisk = existsSync(garden);
      throw new Error("killed");
    }
    return {};
  }
  const ask = spyOn(llm, "askOnce").mockImplementation(answer);
  try {
    expect(await pages({ recordCorrections })).toMatchObject({
      failed: 1,
      pages: 1,
    });
    expect(gardenOnDisk).toBe(true);
    expect(existsSync(shed)).toBe(false);
    // The next run asks only for the page that failed, then an unchanged run asks nothing and writes nothing.
    ask.mockClear();
    ask.mockResolvedValue({});
    await pages({ recordCorrections });
    expect(ask.mock.calls.map((c) => c[0].input)).toMatchObject([
      { page: { ref: "area:shed" } },
    ]);
    ask.mockClear();
    const before = [readFileSync(garden, "utf8"), readFileSync(shed, "utf8")];
    expect(await pages({ recordCorrections })).toMatchObject({
      calls: 0,
      failed: 0,
    });
    expect([readFileSync(garden, "utf8"), readFileSync(shed, "utf8")]).toEqual(
      before
    );
  } finally {
    ask.mockRestore();
    write.mockRestore();
    writeFileSync(areas, "schemaVersion: 1\nareas: []\n");
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(EXTRACTED, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(garden, { force: true });
    rmSync(shed, { force: true });
    rmSync(join(OWNER_DATA_DIR, ".git"), { force: true, recursive: true });
  }
});
