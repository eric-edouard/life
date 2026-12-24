import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeJson } from "../../core/files";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import {
  deliveriesFileOf,
  recordShownWithoutAgents,
} from "../../memory/matters/matter-delivery";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { readMatterTalk } from "./matter-talk-read";
import { openWatchesOf, recordWaitMatches } from "./matter-waits";

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
  rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
});

const contents = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8") : undefined;

// matter-versions-never-written (#2443, E2b-2): the log is matters' one live store; the versions file is never written.
test("matter-versions-never-written: opening, delivery mark, wait, his controls and the read write the log alone", () => {
  const before = contents(join(dirname(MATTER_LOG), "matter-versions.jsonl"));
  const ask = "Can you send the signed contract by tomorrow?";
  const at = "2026-12-02T10:00:00.000Z";
  const id = "matter_111111111111";
  writeJson(deliveriesFileOf(MATTER_LOG), {});

  appendMatterEvent(
    {
      at,
      by: "model",
      deadline: "2026-12-03T18:00:00.000Z",
      delivery: "offer",
      evidence: "strong",
      goal: "Send signed contract to P One",
      impact: "high",
      kind: "opened",
      materialChange: "none",
      matterId: id,
      matterKey: "contract:p-one",
      nextLook: "2026-12-02T18:00:00.000Z",
      origin: "inferred",
      people: ["person:p-one"],
      primary: { at, channel: "whatsapp", quote: ask, ref: "msg:whatsapp|m1" },
      projects: [],
      title: "Signed contract",
    },
    { evidence: new Map([["msg:whatsapp|m1", { text: ask }]]) }
  );
  const [opened] = readOpenMatters();
  expect(opened?.title).toBe("Signed contract");

  // The open requests's delivery mark, a wait (`set_assignment_wake_conditions`'s event), its `until` passing, his take and his drop.
  expect(recordShownWithoutAgents(new Date("2026-12-02T10:30:00.000Z"))).toBe(
    1
  );
  appendMatterEvent({
    at: "2026-12-02T11:00:00.000Z",
    by: "code",
    kind: "watch",
    matterId: id,
    watch: {
      ends: false,
      expects: "P One's countersigned copy",
      triggers: [{ person: "person:p-one" }],
      until: "2026-12-02T12:00:00.000Z",
    },
  });
  const { wakes } = recordWaitMatches(
    new Map(),
    openWatchesOf(readOpenMatters()),
    {},
    new Date("2026-12-02T12:30:00.000Z")
  );
  expect(wakes.map((w) => w.matter)).toEqual([id]);
  recordMatterControl(
    id,
    { kind: "take" },
    { now: new Date("2026-12-02T13:00:00.000Z") }
  );
  recordMatterControl(
    id,
    { kind: "dismiss" },
    { now: new Date("2026-12-02T14:00:00.000Z") }
  );
  expect(readMatterTalk(id)).toMatchObject({ lifecycle: "closed" });

  expect(contents(MATTER_LOG)?.trim().split("\n").length).toBeGreaterThan(3);
  expect(contents(join(dirname(MATTER_LOG), "matter-versions.jsonl"))).toBe(
    before
  );
});
