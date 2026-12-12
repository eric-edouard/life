import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import type { PausedImport } from "../../host/integrations/paused-imports";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  openAgentServiceStore,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { seeding } from "../test-support/test-agent-service";
import { receivePausedImports } from "./complaint-intake";

// The caretaker's intake of an export Life cannot read: one event per paused import, ever, its payload facts only.

const fake = fakeRuntime();
let agentService: AgentService;

/** A made-up paused import: a shape report with no words of his in it. */
const PAUSED: PausedImport = {
  at: "2026-01-02T03:04:05.000Z",
  digest: "abc123def456",
  report: {
    counts: { lines: 12 },
    files: ["<12 hex>.txt"],
    format: "whatsapp-export",
    keys: ["messages"],
  },
  source: "whatsapp",
};

/** The agent service's event rows, oldest first. */
const events = () =>
  agentService.db
    .query<{ event_id: string; name: string; payload: string }, []>(
      "select event_id, name, payload from event order by rowid"
    )
    .all();

beforeAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({ desk: { runtimes: {} } });
  agentService = {
    db: openAgentServiceStore(),
    runtimes: { pi: fake.runtime },
  };
});

afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({ desk: null });
});

test("a paused import queues one event on the caretaker's assignment, its payload the shape report and source only", async () => {
  const spy = spyOn(
    await import("../../host/integrations/paused-imports"),
    "pausedImportsNow"
  ).mockResolvedValue([PAUSED]);
  try {
    await receivePausedImports(agentService);
    const rows = events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_id: "import-paused:abc123def456",
      name: "import.paused",
    });
    const payload = JSON.parse(rows[0]?.payload ?? "{}");
    expect(Object.keys(payload).sort()).toEqual(["report", "source"]);
    expect(payload).toEqual({ report: PAUSED.report, source: "whatsapp" });
    // Received once ever: the next tick queues nothing more.
    await receivePausedImports(agentService);
    expect(events()).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

test("a paused import its caretaker never read is given back when the assignment closes, and received again", async () => {
  const spy = spyOn(
    await import("../../host/integrations/paused-imports"),
    "pausedImportsNow"
  ).mockResolvedValue([PAUSED]);
  try {
    const assignment = agentService.db
      .query<{ assignment_id: string }, []>(
        "select assignment_id from event where name = 'import.paused'"
      )
      .get()?.assignment_id as string;
    closeOpenAssignment(agentService.db, assignment, { outcome: "done" });
    expect(events()).toHaveLength(0);
    await receivePausedImports(agentService);
    expect(events().map((e) => e.event_id)).toEqual([
      "import-paused:abc123def456",
    ]);
  } finally {
    spy.mockRestore();
  }
});

test("a stopped caretaker leaves a paused import for a later tick", async () => {
  const stopped = agentService.db
    .query<{ id: string }, []>(
      "select id from agent where role = 'caretaker' and status = 'active'"
    )
    .get();
  if (stopped) {
    seeding(agentService.db).run(
      "update agent set status = 'stopped' where id = ?",
      [stopped.id]
    );
  }
  const spy = spyOn(
    await import("../../host/integrations/paused-imports"),
    "pausedImportsNow"
  ).mockResolvedValue([{ ...PAUSED, digest: "fedcba654321" }]);
  try {
    await receivePausedImports(agentService);
    expect(events()).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});
