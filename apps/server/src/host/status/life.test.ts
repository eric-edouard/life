import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { DAY } from "../../core/clock";
import { systemZone } from "../../core/platform";
import { voiceServer } from "../../test-data/store-fixtures";
import { lifeStatus } from "./life";

test("the status reads only read: no write, log, model call, action or send", async () => {
  const source = (
    await Promise.all(
      [
        "../../memory/reads/changes.ts",
        "../../memory/runs/run-log.ts",
        "life.ts",
      ].map((f) => Bun.file(join(import.meta.dir, f)).text())
    )
  ).join("\n");
  for (const banned of [
    "Bun.write",
    "appendFile",
    "writeFile",
    "log(",
    "askOnce",
    "changeAskedTodoItem",
    "sendReport",
    "Bun.spawn",
    "locked(",
  ]) {
    expect(source).not.toContain(banned);
  }
  // git only reads: log and show.
  for (const m of source.matchAll(/git\(\w+, \[\s*"([a-z-]+)"/g)) {
    expect(["log", "show"]).toContain(m[1] as string);
  }
});

test("the status's time zone is the Mac's read now, never the process's own (a long-running server keeps the zone it started in)", async () => {
  const was = process.env.TZ;
  // The process in another zone than the Mac's, as a server started before a move is.
  process.env.TZ =
    systemZone() === "Pacific/Kiritimati"
      ? "Africa/Lagos"
      : "Pacific/Kiritimati";
  try {
    expect((await lifeStatus(new Date())).timeZone).toBe(systemZone() ?? "UTC");
  } finally {
    if (was === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = was;
    }
  }
});

// Regression case: status-phone-uploads.
test("status-phone-uploads: the status passes on each phone's upload report from the voice server's /status/live, as data", async () => {
  const uploads = {
    failedJobs: 2,
    failing: true,
    heardThrough: "2026-03-02T09:00:00.000Z",
    heavyWorkAllowed: false,
    lastErrorStatus: 503,
    storedThrough: "2026-03-02T10:00:00.000Z",
    unsentSeconds: 640,
  };
  const server = voiceServer({
    "/status/live": () => ({
      phoneHeartbeats: [
        {
          build: { device: "Pixel 9" },
          observedAt: "2026-03-02T10:02:00.000Z",
        },
        {
          backlog: { pages: 12 },
          build: { device: "iPhone18,3" },
          focus: true,
          observedAt: "2026-03-02T10:01:00.000Z",
          uploads,
        },
      ],
    }),
  });
  // Past the voice server's cached status, which other reads may have filled.
  const timer = spyOn(performance, "now").mockReturnValue(
    performance.now() + DAY
  );
  try {
    expect((await lifeStatus(new Date())).capture.phones).toEqual([
      {
        backlog: null,
        model: "Pixel 9",
        observedAt: "2026-03-02T10:02:00.000Z",
        uploads: null,
      },
      {
        backlog: { pages: 12 },
        model: "iPhone18,3",
        observedAt: "2026-03-02T10:01:00.000Z",
        uploads,
      },
    ]);
  } finally {
    timer.mockRestore();
    server.close();
  }
});
