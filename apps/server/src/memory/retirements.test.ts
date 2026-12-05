import { expect, test } from "bun:test";
import type { Correction } from "../records/observation";
import {
  agentReportsRetiredOf,
  isAgentReportSpeaker,
  outdatedBy,
} from "./retirements";

// His yes of 22 Nov 2026: his Reopen of a closed matter lifts the `outdated` before it; a later `outdated` wins again.
test("a matter-reopened after an outdated lifts its retirement, and a later outdated retires it again", () => {
  const line = (kind: string, at: string) =>
    ({
      at,
      kind,
      schemaVersion: 1,
      ...(kind === "outdated"
        ? { observations: ["obs_000000000001"] }
        : { matter: "matter_000000000001", steps: ["obs_000000000001"] }),
    }) as Correction;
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
