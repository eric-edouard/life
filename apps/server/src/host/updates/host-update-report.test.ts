import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reportHostUpdate, reportUnreadableUpdate } from "./host-update-report";

test("host-update-unreadable-reported-once: a journal nobody could read is reported once, whoever moves it aside", () => {
  const dir = mkdtempSync(join(tmpdir(), "unreadable-"));
  const reports: unknown[] = [];
  const host = {
    dir,
    now: () => 0,
    report: (event: unknown) => {
      reports.push(event);
    },
    reported: join(dir, "reported.json"),
  };
  const journal = join(dir, "transaction.json");
  const look = () => {
    reportUnreadableUpdate("transaction.json", dir, host);
    reportUnreadableUpdate("transaction.json.unreadable", dir, host);
  };
  try {
    look();
    expect(reports).toEqual([]);
    writeFileSync(journal, "{");
    reportUnreadableUpdate("transaction.json", dir, host);
    renameSync(journal, `${journal}.unreadable`);
    look();
    look();
    expect(reports).toEqual(["host_update_needs_help"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a failed or rolled-back update is reported with one fixed word for why, never its text", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-cause-"));
  const reports: unknown[][] = [];
  const host = {
    dir,
    now: () => 1_000_000,
    report: (...args: unknown[]) => {
      reports.push(args);
    },
    reported: join(dir, "reported.json"),
  };
  const look = (phase: string, reason?: string) => {
    writeFileSync(
      join(dir, "status.json"),
      JSON.stringify({
        at: 1_000_000,
        attemptId: crypto.randomUUID(),
        current: "1.0.0",
        phase,
        platform: "mac",
        target: "2.0.0",
        ...(reason === undefined ? {} : { reason }),
      })
    );
    reports.length = 0;
    reportHostUpdate(host);
    return reports.at(-1);
  };
  try {
    expect(look("failed", "still_running")).toEqual([
      "host_update_failed",
      "still_running",
    ]);
    expect(look("rolledBack", "signature")).toEqual([
      "host_update_rolled_back",
      "signature",
    ]);
    expect(look("failed", "/Users/someone/secret")).toEqual([
      "host_update_failed",
      "other",
    ]);
    expect(look("failed")).toEqual(["host_update_failed", "other"]);
    expect(look("manual", "watcher")).toEqual([
      "host_update_needs_help",
      undefined,
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
