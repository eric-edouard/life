import { expect, test } from "bun:test";

import type { Observation } from "../../records/observation";
import type { MatterRecords } from "../matters/matter-steps";
import { matterReadingsOf } from "../matters/matter-steps";
import { OWNER } from "./read-truth";

// `hasOwnOpenStep`: an open step he said himself. Made-up people and matters.

const STRANGER = "unknown:stranger@example.test";
const said = (n: number, speaker: string): Observation => ({
  area: null,
  at: "2026-10-10T10:00:00.000Z",
  confidence: 1,
  date: "2026-10-10",
  id: `obs_${String(n).padStart(12, "0")}`,
  importance: 3,
  madeBy: { engine: "codex", model: "m", prompt: "p", run: "r", unitHash: "h" },
  modality: "plan",
  quote: "q",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: `m${n}` },
  speaker,
  subjects: [speaker],
  text: "t",
  type: "to_do",
  tz: "UTC",
  unit: `unit_${String(n).padStart(12, "0")}`,
  validFrom: null,
  validTo: null,
  when: null,
});

const hasOwnOpenStep = (...list: Observation[]) =>
  matterReadingsOf(
    [
      {
        areas: [],
        id: "matter_bbbbbbbbbbbb",
        name: "Test errand",
        projects: [],
        steps: list.map((o) => ({ ref: o.id })),
      },
    ],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: list,
      refOf: (r) => r,
      retired: new Map(),
      todoItems: [],
    } satisfies MatterRecords,
    "2026-10-20"
  )[0]?.hasOwnOpenStep;

test("an open step is his own when he spoke it, never when only an unknown sender did", () => {
  expect(hasOwnOpenStep(said(21, STRANGER))).toBe(false);
  expect(hasOwnOpenStep(said(21, STRANGER), said(22, OWNER))).toBe(true);
});
