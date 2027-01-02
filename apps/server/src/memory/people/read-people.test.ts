import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { AGENT_WORD } from "../../core/life-names";
import { LedgerEntry } from "../../records/ledger-entry";
import { Unresolved } from "../../records/unresolved";
import { action } from "../../test-data/record-fixtures";
import { LEDGER, UNRESOLVED } from "../store/memory-paths";
import { readAgent } from "../units/agent-source";
import { messageUnits } from "../units/build-units";
import { readUnresolvedPeople } from "./read-people";

afterAll(() => {
  rmSync(LEDGER, { force: true });
  rmSync(UNRESOLVED, { force: true });
});

test("an agent's own name opening its report is no unresolved person; other names and other units keep their row", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  rmSync(LEDGER, { force: true });
  rmSync(UNRESOLVED, { force: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { agent: "Orbit", confidence: "high" },
      id: "entry_aaaaaaaaaaaa",
      instruction: {
        at: "2026-10-20T14:50:00.000Z",
        quote: "find it",
        ref: "j:1",
      },
      kind: "ask",
      target: AGENT_WORD,
      via: "watch",
    }),
    action({
      after: { outcome: "found", state: "done" },
      at: "2026-10-20T14:55:00.000Z",
      id: "entry_bbbbbbbbbbbb",
      kind: "update",
      target: "entry_aaaaaaaaaaaa",
      via: "connector",
    }),
  ]);
  const [report] = readAgent(new Date(0));
  if (!report) {
    throw new Error("expected agent report");
  }
  const agentUnit = messageUnits([report], () => null)[0]?.unit.id;
  if (agentUnit === undefined) {
    throw new Error("expected agent unit id");
  }
  const row = (unit: string, nameAsWritten: string) => ({
    at: "2026-10-21T10:00:00.000Z",
    date: "2026-10-20",
    nameAsWritten,
    observation: "obs_000000000001",
    schemaVersion: 1 as const,
    unit,
    via: "model" as const,
  });
  appendJsonl(UNRESOLVED, Unresolved, [
    row(agentUnit, "orbit"),
    row(agentUnit, "Mira"),
    row("unit_000000000009", "Orbit"),
  ]);
  return readUnresolvedPeople().then((rows) =>
    expect(rows.map((r) => [r.unit, r.nameAsWritten])).toEqual([
      [agentUnit, "Mira"],
      ["unit_000000000009", "Orbit"],
    ])
  );
});
