import { expect, test } from "bun:test";

import type { Correction } from "../../records/correction";
import {
  agentReportsRetiredOf,
  isAgentReportSpeaker,
  outdatedBy,
} from "./status-folds";

// His yes of 22 Nov 2026: his Reopen of a closed matter lifts the `outdated` before it; a later `outdated` wins again.
test("a matter-reopened after an outdated lifts its retirement, and a later outdated retires it again", () => {
  const line = (
    kind: "outdated" | "matter-reopened",
    at: string
  ): Correction =>
    kind === "outdated"
      ? {
          at,
          kind,
          observations: ["obs_000000000001"],
          schemaVersion: 1,
        }
      : {
          at,
          kind,
          matter: "matter_000000000001",
          schemaVersion: 1,
          steps: ["obs_000000000001"],
        };
  const done = line("outdated", "2026-11-20T10:00:00.000Z");
  const reopened = line("matter-reopened", "2026-11-21T10:00:00.000Z");
  expect(outdatedBy([done])).toHaveLength(1);
  expect(outdatedBy([done, reopened])).toEqual([]);
  expect(
    outdatedBy([done, reopened, line("outdated", "2026-11-22T10:00:00.000Z")])
  ).toHaveLength(1);
});

// agent-mail-as-his-step: his agents' report mails (their sender in his settings) were read as to-dos he owed, and their
// your move cards asked him for weeks what the agent itself had reported. His ruling (5 Dec 2026): never his steps.
test("agent-mail-as-his-step: a to-do, promise or wait read from his agents' report is retired; any other speaker's is not", () => {
  const isReport = isAgentReportSpeaker((h) => h === "reports@example.test");
  const at = "2026-11-26T08:00:00.000Z";
  const retired = agentReportsRetiredOf(
    [
      {
        at,
        id: "obs_a",
        speaker: "unknown:reports@example.test",
        type: "to_do",
      },
      { at, id: "obs_b", speaker: "agent:helper", type: "promise" },
      {
        at,
        id: "obs_c",
        speaker: "unknown:reports@example.test",
        type: "news",
      },
      { at, id: "obs_d", speaker: "unknown:bank@example.test", type: "to_do" },
      { at, id: "obs_e", speaker: "person:sam-doe", type: "to_do" },
    ],
    isReport
  );
  expect(retired.map((r) => [r.observation, r.by, r.at])).toEqual([
    ["obs_a", "obs_a", at],
    ["obs_b", "obs_b", at],
  ]);
});

test("observation-only lift: restores its facts, preserves unrelated outdated facts and a later outdated wins", () => {
  const at = "2026-12-01T09:00:00Z";
  const done: Correction = {
    at,
    kind: "outdated",
    observations: ["obs_a", "obs_b"],
    schemaVersion: 1,
  };
  const lift: Correction = {
    at: "2026-12-01T10:00:00Z",
    kind: "observations-restored",
    observations: ["obs_a"],
    schemaVersion: 1,
  };
  expect(outdatedBy([done, lift]).map((r) => r.observation)).toEqual(["obs_b"]);
  expect(
    outdatedBy([
      done,
      lift,
      { ...done, at: "2026-12-01T11:00:00Z", observations: ["obs_a"] },
    ]).map((r) => r.observation)
  ).toEqual(["obs_b", "obs_a"]);
});
