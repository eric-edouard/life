import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../../core/files";
import { MatterEvent } from "../../records/matter-event";
import { MATTER_LOG } from "../memory-files";
import { readMatterByIdIndexed } from "./matter-index-reads";
import { writeWaitChecks } from "./matter-sweep";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("matter-wait-checks-current-state: closed matters remain, absent next looks are null and watch deadlines count", async () => {
  const id = "matter_00000000c901";
  const at = "2026-12-01T10:00:00.000Z";
  appendJsonl(MATTER_LOG, MatterEvent, [
    MatterEvent.parse({
      at,
      by: "owner",
      delivery: "offer",
      evidence: "strong",
      goal: "Answer the repair shop",
      id: "mev_00000000c901",
      impact: "medium",
      kind: "opened",
      materialChange: "none",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at, channel: "gmail", ref: "msg:gmail|repair" },
      projects: [],
      title: "Repair",
    }),
    MatterEvent.parse({
      at,
      by: "owner",
      ending: "dropped",
      id: "mev_00000000c902",
      kind: "closed",
      matterId: id,
      refs: [],
    }),
  ]);
  const closed = readMatterByIdIndexed(id);
  if (!closed) {
    throw new Error("missing closed fixture");
  }
  const until = "2026-12-20T10:00:00.000Z";
  const live = [
    {
      ...closed,
      closed: undefined,
      delivered: undefined,
      id: "matter_00000000c903",
      lifecycle: "open" as const,
    },
    {
      ...closed,
      closed: undefined,
      delivered: undefined,
      id: "matter_00000000c904",
      lifecycle: "open" as const,
      watch: {
        ends: false,
        expects: "The shop replies",
        since: at,
        triggers: [{ channels: ["gmail"] }],
        until,
      },
    },
  ];
  const clock = await import("../../core/clock");
  const delivery = await import("./matter-delivery");
  const measured = spyOn(clock, "isMeasuredCopy").mockReturnValue(true);
  // The stored matter is closed, so the sweep has no observer work; it is absent from the live gate read.
  const gateRead = spyOn(delivery, "readGateMatters").mockReturnValue(live);
  const dir = mkdtempSync(join(tmpdir(), "life-wait-checks-"));
  dirs.push(dir);
  try {
    const out = join(dir, "checks.json");
    expect(await writeWaitChecks(out, [id, ...live.map((m) => m.id)])).toEqual({
      failed: 0,
    });
    const report = JSON.parse(readFileSync(out, "utf8"));
    expect(
      report.matters.map((m: { nextLook: string | null; state: string }) => [
        m.state,
        m.nextLook,
      ])
    ).toEqual([
      ["closed", null],
      ["open", null],
      ["open", until],
    ]);
    expect(report.open).toBe(2);
    expect(report.openWithoutNextLook).toBe(1);
  } finally {
    measured.mockRestore();
    gateRead.mockRestore();
  }
});
