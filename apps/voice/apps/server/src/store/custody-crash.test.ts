import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@voice/db";
import { rawPages, transcriptionJobs, transcripts } from "@voice/db/schema";
import { diskAudioStore } from "./audio-store";

const crash = new URL("../test-support/custody-crash.ts", import.meta.url)
  .pathname;
async function run(dir: string, phase: string, kind: string) {
  const child = Bun.spawn([process.execPath, crash, dir, phase, kind], {
    stderr: "pipe",
    stdout: "ignore",
  });
  const error = await new Response(child.stderr).text();
  const code = await child.exited;
  expect({ code, error }).toEqual({
    code: phase === "resume" ? 0 : 73,
    error: "",
  });
}

test.each(["before-audio", "after-audio", "after-row"])(
  "voice-a-polish-durable-custody: page restart at %s never acknowledges missing custody",
  async (phase) => {
    const dir = await mkdtemp(join(tmpdir(), "voice-custody-"));
    try {
      await run(dir, phase, "pages");
      expect(existsSync(join(dir, "ack"))).toBe(false);
      const db = connect(join(dir, "archive.sqlite"));
      try {
        const rows = db.select().from(rawPages).all();
        expect(rows).toHaveLength(phase === "after-row" ? 1 : 0);
        for (const row of rows) {
          expect(
            // biome-ignore lint/performance/noAwaitInLoops: check the object before closing its archive.
            await diskAudioStore(join(dir, "audio")).get(row.objectKey)
          ).toEqual(new Uint8Array([1, 2, 3]));
        }
      } finally {
        db.$client.close(true);
      }
      await run(dir, "resume", "pages");
      expect(
        JSON.parse(await readFile(join(dir, "ack"), "utf8"))
      ).toMatchObject({ highestPage: 1 });
      const reopened = connect(join(dir, "archive.sqlite"));
      try {
        expect(reopened.select().from(rawPages).all()).toHaveLength(1);
      } finally {
        reopened.$client.close(true);
      }
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }
);

test.each(["before-mark", "after-mark", "after-result"] as const)(
  "voice-a-polish-durable-custody: paid restart at %s sends at most once and retains accepted results",
  async (phase) => {
    const dir = await mkdtemp(join(tmpdir(), "voice-paid-crash-"));
    try {
      await run(dir, phase, "paid");
      const db = connect(join(dir, "archive.sqlite"));
      try {
        expect(db.select().from(transcriptionJobs).get()?.state).toBe(
          (
            {
              "after-mark": "submitted",
              "after-result": "completed",
              "before-mark": "queued",
            } as const
          )[phase]
        );
        expect(db.select().from(transcripts).all()).toHaveLength(
          phase === "after-result" ? 1 : 0
        );
      } finally {
        db.$client.close(true);
      }
      await run(dir, "resume", "paid");
      expect(
        (await readFile(join(dir, "paid"), "utf8")).trim().split("\n")
      ).toEqual(["send"]);
      const reopened = connect(join(dir, "archive.sqlite"));
      try {
        expect(reopened.select().from(transcripts).all()).toHaveLength(
          phase === "after-mark" ? 0 : 1
        );
      } finally {
        reopened.$client.close(true);
      }
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }
);
