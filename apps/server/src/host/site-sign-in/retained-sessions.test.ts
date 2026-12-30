import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowserProfileStore } from "../platform/browser-profiles";
import { openRetainedSession } from "./retained-session";
import {
  listRetainedSessions,
  revokeRetainedSession,
} from "./sign-in-by-his-word";

describe("D05 retained sign-in sessions", () => {
  test("listRetainedSessions and revokeRetainedSession expose opaque metadata and wipe the profile directory", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-sessions-"));
    try {
      const store = new BrowserProfileStore({ baseDir });
      const record = await store.enroll(
        "https://portal.example.com/login",
        "alex@example.com"
      );
      const lease = await store.acquireLease(record.id);
      await writeFile(join(lease.dir, "Cookies"), "synthetic-cookie-data");
      lease.release();

      const listed = await listRetainedSessions(store);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.origin).toBe("https://portal.example.com");
      expect(listed[0]?.account).toBe("alex@example.com");
      expect(listed[0]?.id).toMatch(/^prof_[0-9a-f]{24}$/u);
      expect(JSON.stringify(listed)).not.toContain(lease.dir);

      const outcome = await revokeRetainedSession(listed[0]?.id ?? "", store);
      expect(outcome).toBe("revoked");
      expect(existsSync(lease.dir)).toBe(false);
      expect(await listRetainedSessions(store)).toEqual([]);
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });

  test("openRetainedSession refuses non-https URLs before launching any browser", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "life-retained-http-"));
    try {
      await expect(
        openRetainedSession({
          profileDir: baseDir,
          url: "http://portal.example.com/bills",
        })
      ).rejects.toThrow("https");
    } finally {
      await rm(baseDir, { force: true, recursive: true });
    }
  });
});
