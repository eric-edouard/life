import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readNotes,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import { AGENT_SERVICE_AGENT_FOLDERS, LIFE_STATE_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { writeNotes } from "./assignment-writes";

test("resolveNotesPath rehomes state-internal and external agentsRepo paths across roots", () => {
  expect(
    resolveNotesPath(
      "/Users/old-owner/Library/Application Support/Life/state/desk/agents/assignments/asg_1/NOTES.md",
      { stateDir: "/tmp/new-state" }
    )
  ).toBe("/tmp/new-state/desk/agents/assignments/asg_1/NOTES.md");

  expect(
    resolveNotesPath("/Users/old-owner/agents/assignments/asg_2/NOTES.md", {
      agentsRepo: "/Users/new-owner/agents",
      stateDir: "/tmp/new-state",
    })
  ).toBe("/Users/new-owner/agents/assignments/asg_2/NOTES.md");

  expect(
    resolveNotesPath("assignments/asg_3/NOTES.md", {
      stateDir: "/tmp/new-state",
    })
  ).toBe("/tmp/new-state/desk/agents/assignments/asg_3/NOTES.md");
});

test("resolveNotesPath rejects traversal, dot, and empty path segments across all branches", () => {
  for (const bad of [
    "/old/desk/agents/../../etc/passwd",
    "/old/desk/agents/./assignments/asg_1/NOTES.md",
    "/old/desk/agents//assignments/asg_1/NOTES.md",
    "assignments/../../outside.md",
    "/old/agents/assignments/../NOTES.md",
  ]) {
    expect(() =>
      resolveNotesPath(bad, {
        agentsRepo: "/Users/new-owner/agents",
        stateDir: "/tmp/new-state",
      })
    ).toThrow("invalid assignment notes path");
  }
});

test("writeNotes and readNotes resolve stale old-machine notes_path into the current root", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-notes-rehome-"));
  const prevAgentService = settings().desk;
  const db = openAgentServiceStore(join(dir, "desk.sqlite"));
  const agentService = { db, runtimes: {} } as never;
  try {
    const staleStatePath =
      "/Users/old-machine/Library/Application Support/Life/state/desk/agents/assignments/asg_rehome_1/NOTES.md";
    const row = {
      agent_id: "agt_1",
      closed_at: null,
      id: "asg_rehome_1",
      matter_id: null,
      notes_path: staleStatePath,
      opened_at: "2026-10-25T10:00:00.000Z",
      opened_by: "owner" as const,
      outcome: null,
      said: null,
      wait_events: "[]",
      wait_is_default: 0,
      wait_reason: null,
      wait_until: null,
      why_not_started: null,
    };
    writeNotes(agentService, row, "rehomed state note");
    const expectedState = join(
      AGENT_SERVICE_AGENT_FOLDERS,
      "assignments",
      "asg_rehome_1",
      "NOTES.md"
    );
    expect(readFileSync(expectedState, "utf8")).toBe("rehomed state note");
    expect(readNotes(row)).toBe("rehomed state note");

    const newRepo = join(dir, "agents");
    setSettings({
      desk: {
        ...prevAgentService,
        agentsRepo: newRepo,
        runtimes: prevAgentService?.runtimes ?? {},
      },
    });
    const staleExternal = {
      ...row,
      id: "asg_rehome_2",
      notes_path:
        "/Users/old-machine/Work/agents/assignments/asg_rehome_2/NOTES.md",
    };
    writeNotes(agentService, staleExternal, "rehomed external note");
    expect(
      readFileSync(
        join(newRepo, "assignments", "asg_rehome_2", "NOTES.md"),
        "utf8"
      )
    ).toBe("rehomed external note");
    expect(readNotes(staleExternal)).toBe("rehomed external note");
  } finally {
    db.close();
    setSettings({ desk: prevAgentService ?? null });
    rmSync(
      join(LIFE_STATE_DIR, "desk", "agents", "assignments", "asg_rehome_1"),
      { force: true, recursive: true }
    );
    rmSync(dir, { force: true, recursive: true });
  }
});
