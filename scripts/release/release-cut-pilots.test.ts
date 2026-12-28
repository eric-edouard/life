import { describe, expect, test as it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import { UnsureLaunch } from "./private-agent";
import type { ReleaseIo } from "./release-cut";
import { resumePromotionIfPublished } from "./release-cut";

const VERSION = "v0.15.0";
const COMMIT = "c".repeat(40);

type TriggerIo = Parameters<typeof resumePromotionIfPublished>[0];

/** A tag pushed by release-notes: promotion paused for it, Pilots awaited. */
const pushedRelease = async (common: string): Promise<void> => {
  await mkdir(join(common, "life-release"), { recursive: true });
  await writeFile(
    join(common, "life-release", "pending.json"),
    JSON.stringify({
      awaitingTestFlight: true,
      changesFile: "/tmp/changes.md",
      commit: COMMIT,
      completedAt: "2026-12-21T10:00:00Z",
      header: `Life ${VERSION}`,
      launchedAt: "2026-12-21T09:50:00Z",
      previous: "v0.14.0",
      version: VERSION,
    })
  );
  await writeFile(
    join(common, "life-release", "paused-promotion"),
    JSON.stringify({ version: VERSION })
  );
  await writeFile(join(common, "life-promotion-paused"), "");
};

const triggerIo = (
  common: string,
  overrides: Partial<ReleaseIo> = {}
): {
  enqueued: Parameters<NonNullable<ReleaseIo["enqueuePilots"]>>[0][];
  io: TriggerIo;
  published: string[];
} => {
  const enqueued: Parameters<NonNullable<ReleaseIo["enqueuePilots"]>>[0][] = [];
  const published = ["v0.14.0"];
  const io: TriggerIo = {
    common,
    enqueuePilots: (release) => {
      enqueued.push(release);
      return Promise.resolve();
    },
    launchAgent: () => "thread-fake-1",
    mail: () => true,
    now: () => "2026-12-21T10:05:00Z",
    readIsPrepareSucceeded: () => false,
    readPublished: () => [...published],
    readReleaseRun: () => undefined,
    ...overrides,
  };
  return { enqueued, io, published };
};

const isPaused = (common: string): Promise<boolean> =>
  Bun.file(join(common, "life-promotion-paused")).exists();

describe("Pilots at the approved tag", () => {
  it("waits without recording while the run's prepare has not succeeded or GitHub is unreadable", async () => {
    using dir = testWorkspace();
    await pushedRelease(dir.path);
    const { enqueued, io } = triggerIo(dir.path);
    expect(await resumePromotionIfPublished(io)).toBeUndefined();
    io.readIsPrepareSucceeded = () => {
      throw new Error("Cannot read release runs from GitHub");
    };
    expect(await resumePromotionIfPublished(io)).toBeUndefined();
    expect(enqueued).toEqual([]);
    expect(await isPaused(dir.path)).toBe(true);
  });

  it("enqueues Pilots once at the approved tag, and still lifts the pause only on publication", async () => {
    using dir = testWorkspace();
    await pushedRelease(dir.path);
    const asked: { commit: string; version: string }[] = [];
    const { enqueued, io, published } = triggerIo(dir.path, {
      readIsPrepareSucceeded: (tag) => {
        asked.push(tag);
        return true;
      },
    });
    expect(await resumePromotionIfPublished(io)).toBeUndefined();
    expect(asked).toEqual([{ commit: COMMIT, version: VERSION }]);
    expect(enqueued).toEqual([
      {
        commit: COMMIT,
        isPrepareSucceeded: true,
        previous: "v0.14.0",
        published: ["v0.14.0"],
        version: VERSION,
      },
    ]);
    expect(await isPaused(dir.path)).toBe(true);

    // Same tag again, and then its publication: no second enqueue.
    expect(await resumePromotionIfPublished(io)).toBeUndefined();
    published.push(VERSION);
    expect(await resumePromotionIfPublished(io)).toEqual({
      outcome: "published",
      version: VERSION,
    });
    expect(enqueued).toHaveLength(1);
    expect(await isPaused(dir.path)).toBe(false);
  });

  it("asks again while delivery answers pending", async () => {
    using dir = testWorkspace();
    await pushedRelease(dir.path);
    let calls = 0;
    const { io } = triggerIo(dir.path, {
      enqueuePilots: () => {
        calls += 1;
        return Promise.resolve(calls === 1 ? "pending" : undefined);
      },
      readIsPrepareSucceeded: () => true,
    });
    await resumePromotionIfPublished(io);
    await resumePromotionIfPublished(io);
    await resumePromotionIfPublished(io);
    expect(calls).toBe(2);
  });

  it.each([
    { launcher: "works", launches: 1 },
    { launcher: "never answers", launches: 1 },
    { launcher: "fails", launches: 3 },
  ])(
    "an enqueue that throws starts one agent and sends one mail when the launcher $launcher and mail fails first",
    async ({ launcher, launches }) => {
      using dir = testWorkspace();
      await pushedRelease(dir.path);
      const titles: string[] = [];
      const mails: string[] = [];
      const { io } = triggerIo(dir.path, {
        enqueuePilots: () => Promise.reject(new Error("unreadable record")),
        launchAgent: (_brief, title) => {
          titles.push(title);
          if (launcher === "fails") throw new Error("launcher down");
          if (launcher === "never answers") throw new UnsureLaunch("cut off");
          return "thread-fake-1";
        },
        mail: (_subject, text) => {
          mails.push(text);
          return mails.length > 1;
        },
        readIsPrepareSucceeded: () => true,
      });
      for (let step = 0; step < 5; step += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one promoter step after the other
        await resumePromotionIfPublished(io);
      }
      expect(titles).toEqual(
        Array.from({ length: launches }, () => "TestFlight repair")
      );
      expect(mails).toHaveLength(2);
      expect(mails[1]).toContain(
        launcher === "fails" ? "did not start" : "asked an agent"
      );
    }
  );

  it("keeps the old path: publication alone still enqueues Pilots", async () => {
    using dir = testWorkspace();
    await pushedRelease(dir.path);
    const { enqueued, io, published } = triggerIo(dir.path);
    published.push(VERSION);
    expect(await resumePromotionIfPublished(io)).toEqual({
      outcome: "published",
      version: VERSION,
    });
    expect(enqueued.map((r) => r.isPrepareSucceeded)).toEqual([false]);
  });
});
