import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DELETIONS } from "../memory/deletions";
import { projectMatterLog } from "../memory/matters/matter-events";
import { repairFix3aCloses } from "./migrate";

const baseMatter = (overrides: Record<string, unknown>) => ({
  areas: [],
  at: "2026-12-06T15:00:00.000Z",
  benefit: "high",
  closedAt: "2026-12-06T15:00:00.000Z",
  closingRefs: [],
  deadline: null,
  delayCost: "low",
  delivery: "offer",
  evidence: "strong",
  goal: "Finish the task",
  id: "matter_000000000001",
  impact: "medium",
  madeBy: { model: "test", prompt: "v11", run: "r1" },
  materialChange: "none",
  matterKey: "task-1",
  nextLook: null,
  nextStep: { kind: "do", text: "Do it" },
  people: [],
  policyHash: "0123456789abcdef",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  sources: [
    {
      at: "2026-12-05T10:00:00.000Z",
      sourceRef: "msg:whatsapp|wamid-1",
    },
  ],
  state: "done",
  steps: [
    {
      ending: "done",
      kind: "to_do",
      ref: "obs_000000000001",
    },
  ],
  title: "Task one",
  unknowns: [],
  ...overrides,
});

test("Fix 3A repair: re-closes 6 Dec matters missing from the log with their state, steps and his marks, then skips via done marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-fix3a-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-fix3a-state-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const versions = [
    // 6 Dec done with raw source + feedback + matter-direction correction
    baseMatter({
      feedback: "useful",
      id: "matter_000000000001",
      state: "done",
    }),
    // 6 Dec dismissed with only derived source (obs_), named by his outdated correction
    baseMatter({
      id: "matter_000000000002",
      sources: [
        { at: "2026-12-05T10:00:00.000Z", sourceRef: "obs_000000000002" },
      ],
      state: "dismissed",
      steps: [
        {
          ending: "dismissed",
          kind: "to_do",
          ref: "obs_000000000002",
        },
      ],
    }),
    // 6 Dec closed and already closed in matter-log.jsonl: skipped
    baseMatter({ id: "matter_000000000003", state: "done" }),
    // 5 Dec closed: not Fix 3A, skipped
    baseMatter({
      at: "2026-12-05T15:00:00.000Z",
      closedAt: "2026-12-05T15:00:00.000Z",
      id: "matter_000000000004",
      state: "done",
    }),
    // 6 Dec still open: skipped
    baseMatter({
      closedAt: undefined,
      id: "matter_000000000005",
      state: "open",
    }),
  ];
  writeFileSync(
    join(memory, "matter-versions.jsonl"),
    `${versions.map((v) => JSON.stringify(v)).join("\n")}\n`
  );
  writeFileSync(
    join(memory, "matter-log.jsonl"),
    `${[
      {
        at: "2026-12-06T12:00:00.000Z",
        by: "code",
        goal: "Already logged",
        id: "mev_000000000001",
        kind: "opened",
        matterId: "matter_000000000003",
        origin: "inferred",
        people: [],
        primary: {
          at: "2026-12-05T10:00:00.000Z",
          ref: "msg:whatsapp|wamid-3",
        },
        projects: [],
      },
      {
        at: "2026-12-06T12:30:00.000Z",
        by: "owner",
        ending: "done",
        id: "mev_000000000002",
        kind: "closed",
        matterId: "matter_000000000003",
        refs: [],
      },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n")}\n`
  );
  writeFileSync(
    join(memory, "corrections.jsonl"),
    `${[
      {
        at: "2026-12-06T11:00:00.000Z",
        goal: "His pinned goal",
        kind: "matter-direction",
        matter: "matter_000000000001",
        schemaVersion: 1,
        steps: ["obs_000000000001"],
      },
      {
        at: "2026-12-06T11:30:00.000Z",
        kind: "outdated",
        observations: ["obs_000000000001"],
        schemaVersion: 1,
      },
      {
        at: "2026-12-06T15:00:00.000Z",
        kind: "outdated",
        observations: ["obs_000000000002"],
        outcome: "dropped",
        schemaVersion: 1,
      },
    ]
      .map((c) => JSON.stringify(c))
      .join("\n")}\n`
  );

  const res = await repairFix3aCloses(dir, state);
  expect(res).toEqual({
    appended: 11,
    byAttribution: { code: 0, owner: 2 },
    byKind: {
      closed: 2,
      control: 1,
      opened: 2,
      revised: 2,
      step: 2,
      step_ended: 2,
    },
    matters: 2,
    skippedNoRef: 0,
  });
  expect(existsSync(join(state, "migrations", "fix-3a-closes.done"))).toBe(
    true
  );

  const proj = projectMatterLog(
    NO_DELETIONS,
    undefined,
    join(memory, "matter-log.jsonl")
  );
  expect(proj.refused).toEqual([]);
  const m1 = proj.matters.find((m) => m.id === "matter_000000000001");
  const m2 = proj.matters.find((m) => m.id === "matter_000000000002");
  expect(m1?.lifecycle).toBe("closed");
  expect(m1?.closed?.ending).toBe("done");
  expect(m1?.feedback).toBe("useful");
  // Regression repair-carries-no-pins: his old matter-direction line is never carried; Life keeps its own goal.
  expect(m1?.goal).not.toBe("His pinned goal");
  expect(m1?.steps[0]?.ending).toBe("done");
  expect(m2?.lifecycle).toBe("closed");
  expect(m2?.closed?.ending).toBe("dropped");
  expect(m2?.steps[0]?.ending).toBe("dropped");
  expect(
    proj.matters.find((m) => m.id === "matter_000000000004")
  ).toBeUndefined();
  expect(
    proj.matters.find((m) => m.id === "matter_000000000005")
  ).toBeUndefined();

  // Second run hits the zero-cost done marker without reading matter-versions.jsonl.
  writeFileSync(join(memory, "matter-versions.jsonl"), "{poisoned\n");
  expect(await repairFix3aCloses(dir, state)).toBeUndefined();

  rmSync(dir, { force: true, recursive: true });
  rmSync(state, { force: true, recursive: true });
});

// Regression fix3a-reclose-keeps-who-closed (#2881, PR 4a): re-closed 6 Dec matters carry `by: "owner"` only when
// a correction of his names the matter; Life-closed and uncorrected raw-ref matters carry `by: "code"`, and
// uncorrected matters with no usable raw ref are skipped rather than attributed to owner.
test("fix3a-reclose-keeps-who-closed: life-closed -> code, correction-named -> owner, never owner otherwise, and half-built matters finish closing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-fix3a-who-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-fix3a-who-state-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const versions = [
    // 1. Life-closed done with distinct raw closing ref -> code
    baseMatter({
      closedBy: "life",
      closingRefs: ["msg:whatsapp|wamid-10-close"],
      id: "matter_000000000011",
      state: "done",
    }),
    // 2. Named by his outdated correction -> owner
    baseMatter({
      id: "matter_000000000012",
      state: "done",
      steps: [{ ending: "done", kind: "to_do", ref: "obs_000000000012" }],
    }),
    // 3. Uncorrected dismissed with raw source ref -> code (never owner)
    baseMatter({
      id: "matter_000000000013",
      state: "dismissed",
      steps: [{ ending: "dismissed", kind: "to_do", ref: "obs_000000000013" }],
    }),
    // 4. Uncorrected with only derived refs -> skipped (no-ref), never owner
    baseMatter({
      id: "matter_000000000014",
      sources: [
        { at: "2026-12-05T10:00:00.000Z", sourceRef: "obs_000000000014" },
      ],
      state: "dismissed",
      steps: [{ ending: "dismissed", kind: "to_do", ref: "obs_000000000014" }],
    }),
    // 5. Uncorrected done with only its raising raw ref -> skipped (no-ref), never owner
    baseMatter({
      id: "matter_000000000015",
      state: "done",
      steps: [{ ending: "done", kind: "to_do", ref: "obs_000000000015" }],
    }),
    // 6. Half-built in matter-log.jsonl (opened only, no closed) -> finishes closing
    baseMatter({
      id: "matter_000000000016",
      state: "dismissed",
      steps: [],
    }),
  ];
  writeFileSync(
    join(memory, "matter-versions.jsonl"),
    `${versions.map((v) => JSON.stringify(v)).join("\n")}\n`
  );
  writeFileSync(
    join(memory, "matter-log.jsonl"),
    `${JSON.stringify({
      at: "2026-12-06T15:00:00.000Z",
      by: "code",
      goal: "Half built",
      id: "mev_000000000016",
      kind: "opened",
      matterId: "matter_000000000016",
      origin: "inferred",
      people: [],
      primary: { at: "2026-12-05T10:00:00.000Z", ref: "msg:whatsapp|wamid-1" },
      projects: [],
    })}\n`
  );
  writeFileSync(
    join(memory, "corrections.jsonl"),
    `${JSON.stringify({
      at: "2026-12-06T15:00:00.000Z",
      kind: "outdated",
      observations: ["obs_000000000012"],
      schemaVersion: 1,
    })}\n`
  );

  const res = await repairFix3aCloses(dir, state);
  expect(res).toMatchObject({
    byAttribution: { code: 3, owner: 1 },
    matters: 4,
    skippedNoRef: 2,
  });

  const proj = projectMatterLog(
    NO_DELETIONS,
    undefined,
    join(memory, "matter-log.jsonl")
  );
  expect(proj.refused).toEqual([]);
  const byId = new Map(proj.matters.map((m) => [m.id, m]));
  expect(byId.get("matter_000000000011")?.closed?.proof).toBe("code");
  expect(byId.get("matter_000000000012")?.closed?.proof).toBe("owner");
  expect(byId.get("matter_000000000013")?.closed?.proof).toBe("code");
  expect(byId.get("matter_000000000014")).toBeUndefined();
  expect(byId.get("matter_000000000015")).toBeUndefined();
  expect(byId.get("matter_000000000016")?.lifecycle).toBe("closed");
  expect(byId.get("matter_000000000016")?.closed?.proof).toBe("code");

  const logLines = readFileSync(join(memory, "matter-log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { by: string; matterId: string });
  for (const nonOwnerId of [
    "matter_000000000011",
    "matter_000000000013",
    "matter_000000000016",
  ]) {
    expect(
      logLines.filter((e) => e.matterId === nonOwnerId && e.by === "owner")
    ).toEqual([]);
  }

  rmSync(dir, { force: true, recursive: true });
  rmSync(state, { force: true, recursive: true });
});

// Regression case: repair-reject-close-control (#2905): repairFix3aCloses carries rejectedClosures and feedback as
// `control` events (`reject_close`, `feedback`), never `kind: "pin"`, and both fold onto MatterNow.
test("repair-reject-close-control: rejectedClosures and feedback are carried as control events, never pin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-fix3a-reject-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-fix3a-reject-state-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const versions = [
    baseMatter({
      closedBy: "life",
      closingRefs: ["msg:whatsapp|wamid-99-close"],
      feedback: "not_useful",
      id: "matter_000000000099",
      rejectedClosures: [
        "msg:whatsapp|wamid-99-bad1",
        "msg:whatsapp|wamid-99-bad2",
      ],
      state: "done",
    }),
  ];
  writeFileSync(
    join(memory, "matter-versions.jsonl"),
    `${versions.map((v) => JSON.stringify(v)).join("\n")}\n`
  );
  writeFileSync(join(memory, "matter-log.jsonl"), "");
  try {
    await repairFix3aCloses(dir, state);
    const events = readFileSync(join(memory, "matter-log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.filter((e) => e.kind === "pin")).toEqual([]);
    expect(
      events.find((e) => e.kind === "control" && e.action === "reject_close")
    ).toMatchObject({
      action: "reject_close",
      by: "owner",
      kind: "control",
      rejectedRefs: [
        "msg:whatsapp|wamid-99-bad1",
        "msg:whatsapp|wamid-99-bad2",
      ],
    });
    expect(
      events.find((e) => e.kind === "control" && e.action === "feedback")
    ).toMatchObject({
      action: "feedback",
      by: "owner",
      feedback: "not_useful",
      kind: "control",
    });
    const proj = projectMatterLog(
      NO_DELETIONS,
      undefined,
      join(memory, "matter-log.jsonl")
    );
    const m = proj.matters.find((x) => x.id === "matter_000000000099");
    expect(m?.feedback).toBe("not_useful");
    expect(m?.rejectedClosures).toEqual([
      "msg:whatsapp|wamid-99-bad1",
      "msg:whatsapp|wamid-99-bad2",
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
    rmSync(state, { force: true, recursive: true });
  }
});
