import { expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reportUnreadableUpdate } from "./host-update-report";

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
