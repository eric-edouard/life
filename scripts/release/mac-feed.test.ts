import { describe, expect, it } from "bun:test";
import { readdir, readFile, utimes } from "node:fs/promises";
import { join } from "node:path";

import { DAY, HOUR, MIN } from "@life/server/src/core/clock";
import { takeHostUpdateCheck } from "@life/server/src/host/updates/host-update-status";

import { madeUpWindow } from "../packaging/app-window-fixture";
import type { WindowFaults } from "../packaging/app-window-fixture";
import { CATALYST_EMBED_REL } from "../packaging/catalyst";
import { withScratchDir } from "../shared/script-cli";
import type { FeedFacts, MacFeed, SigningRun } from "./mac-feed";
import {
  builtVersionsOf,
  feedEntryOf,
  feedStep,
  feedStepOf,
  isStarved,
  promotedVersionOf,
  SIGNING_TITLE,
} from "./mac-feed";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const COMMIT = "a".repeat(40);

const facts = (over: Partial<FeedFacts> = {}): FeedFacts => ({
  built: [],
  commit: COMMIT,
  installed: "1.6.0",
  now: NOW,
  offered: "1.6.0",
  published: "1.6.0",
  runs: [],
  starved: [],
  tried: { askedAt: 0, failedAt: 0, failures: 0 },
  version: "1.6.1",
  ...over,
});
const tried = (over: Partial<FeedFacts["tried"]>) => ({
  askedAt: 0,
  failedAt: 0,
  failures: 0,
  ...over,
});
const signing = (over: Partial<SigningRun> = {}): SigningRun => ({
  attempt: 1,
  conclusion: "success",
  startedAt: new Date(NOW - HOUR).toISOString(),
  databaseId: 7,
  displayTitle: SIGNING_TITLE,
  headSha: COMMIT,
  status: "completed",
  ...over,
});
const failed = (databaseId: number) =>
  signing({ conclusion: "failure", databaseId });

describe("mac-feed", () => {
  it("mac-offered-promoted-version: a promotion is built once, then taken", () => {
    // regression case: mac-offered-promoted-version
    expect(feedStepOf(facts())).toEqual({ do: "ask" });
    expect(feedStepOf(facts({ tried: tried({ askedAt: NOW - MIN }) }))).toEqual(
      { do: "wait" }
    );
    expect(
      feedStepOf(
        facts({ runs: [signing({ conclusion: "", status: "queued" })] })
      )
    ).toEqual({ do: "wait" });
    expect(feedStepOf(facts({ runs: [signing()] }))).toEqual({
      do: "take",
      run: 7,
    });
    expect(feedStepOf(facts({ offered: "1.6.1" }))).toEqual({ do: "nothing" });
    expect(feedStepOf(facts({ installed: "1.6.1" }))).toEqual({
      do: "nothing",
    });
  });

  it("waits for production's tag and never builds a public version", () => {
    expect(promotedVersionOf([])).toBeUndefined();
    expect(promotedVersionOf(["v1.7.0", "v1.7.0-rc.0a1b2c3d"])).toBeUndefined();
    expect(promotedVersionOf(["v1.6.9", "v1.6.10", "v1.7.0"])).toBe("1.6.10");
    expect(feedStepOf(facts({ version: undefined }))).toEqual({
      do: "nothing",
    });
  });

  it("a public release takes the place of what it overtook", () => {
    expect(feedStepOf(facts({ offered: "1.6.1", published: "1.7.0" }))).toEqual(
      { do: "public" }
    );
    expect(feedStepOf(facts({ offered: "1.7.0", published: "1.7.0" }))).toEqual(
      { do: "nothing" }
    );
  });

  it("only takes a build of this very commit, while GitHub keeps it", () => {
    for (const other of [
      signing({ headSha: "b".repeat(40) }),
      signing({ displayTitle: "Rehearse macOS and Windows packages" }),
      signing({ startedAt: new Date(NOW - 24 * HOUR).toISOString() }),
    ]) {
      expect(feedStepOf(facts({ runs: [other] }))).toEqual({ do: "ask" });
    }
  });

  it("asks again after a failure, three builds at most", () => {
    expect(feedStepOf(facts({ runs: [failed(1), failed(2)] }))).toEqual({
      do: "ask",
    });
    expect(
      feedStepOf(facts({ runs: [failed(1), failed(2), failed(3)] }))
    ).toEqual({ do: "give-up" });
    // Given up on: six hours later the old failures no longer count, so a new build is asked for.
    const gaveUp = tried({ failedAt: NOW - 7 * HOUR, failures: 3 });
    const old = [1, 2, 3].map((id) => ({
      ...failed(id),
      startedAt: new Date(NOW - 8 * HOUR).toISOString(),
    }));
    expect(feedStepOf(facts({ runs: old, tried: gaveUp }))).toEqual({
      do: "ask",
    });
    expect(
      feedStepOf(facts({ runs: [failed(4), ...old], tried: gaveUp }))
    ).toEqual({ do: "ask" });
  });

  it("mac-feed-no-mac-is-no-failure: a build GitHub had no Mac for runs again and never counts", () => {
    // regression case: mac-feed-no-mac-is-no-failure
    const job = (conclusion: string, steps: number) => ({
      conclusion,
      steps: Array.from({ length: steps }, () => ({})),
    });
    const answer = (...jobs: ReturnType<typeof job>[]) =>
      JSON.stringify({ jobs });
    expect(
      isStarved(
        answer(job("success", 9), job("skipped", 0), job("cancelled", 0))
      )
    ).toBe(true);
    for (const real of [
      answer(job("success", 9), job("failure", 7)),
      answer(job("cancelled", 0), job("failure", 7)),
      answer(job("cancelled", 12)),
      answer(job("success", 9)),
    ]) {
      expect(isStarved(real)).toBe(false);
    }
    const runs = [failed(3), failed(2), failed(1)];
    expect(feedStepOf(facts({ runs, starved: [3] }))).toEqual({
      do: "rerun",
      run: 3,
    });
    // One left behind counts for nothing either: two real failures are two.
    expect(feedStepOf(facts({ runs, starved: [1] }))).toEqual({ do: "ask" });
    expect(feedStepOf(facts({ runs }))).toEqual({ do: "give-up" });
    // GitHub reruns one run 50 times at most: then a new one.
    const worn = { ...failed(3), attempt: 50 };
    expect(feedStepOf(facts({ runs: [worn], starved: [3] }))).toEqual({
      do: "ask",
    });
    // Already running again, or built since: nothing more to ask.
    expect(
      feedStepOf(
        facts({ runs: [signing({ conclusion: "", status: "queued" })] })
      )
    ).toEqual({ do: "wait" });
    expect(
      feedStepOf(facts({ installed: "1.6.1", runs, starved: [3] }))
    ).toEqual({
      do: "nothing",
    });
  });

  it("mac-feed-offers-overtaken-build: a finished build is offered while a newer version is built", () => {
    // regression case: mac-feed-offers-overtaken-build
    const built = (version: string, run = 5) => ({
      commit: "b".repeat(40),
      run,
      version,
    });
    const waiting = {
      runs: [signing({ conclusion: "", status: "in_progress" })],
      version: "1.6.4",
    };
    const stepWith = (over: Partial<FeedFacts>) =>
      feedStepOf(facts({ ...waiting, ...over }));
    expect(
      stepWith({
        built: [built("1.6.2", 4), built("1.6.3"), built("1.6.1", 3)],
      })
    ).toEqual({ do: "take-overtaken", ...built("1.6.3") });
    // Never one that is offered, installed, tried or older than any of these, nor than a public release.
    for (const over of [
      { offered: "1.6.3" },
      { installed: "1.6.3" },
      { published: "1.6.3" },
      { tried: { ...tried({}), overtaken: "1.6.3" } },
    ]) {
      expect(
        stepWith({ built: [built("1.6.3"), built("1.6.2")], ...over })
      ).toEqual({ do: "wait" });
    }
    // The newest version's own step comes first: asked for before, taken when built, and nothing once offered.
    expect(stepWith({ built: [built("1.6.3")], runs: [] }).do).toBe("ask");
    expect(stepWith({ built: [built("1.6.3")], runs: [signing()] }).do).toBe(
      "take"
    );
    expect(stepWith({ built: [built("1.6.3")], offered: "1.6.4" }).do).toBe(
      "nothing"
    );
  });

  it("knows a finished build's version by its commit's tag alone", () => {
    const older = signing({ databaseId: 5, headSha: "b".repeat(40) });
    const tagged = [
      `${"b".repeat(40)} v1.6.3`,
      `${"c".repeat(40)} v1.7.0`,
      `${COMMIT} v1.6.4`,
    ];
    const read = (...runs: SigningRun[]) =>
      builtVersionsOf(runs, tagged, COMMIT, NOW);
    expect(read(older, signing())).toEqual([
      { commit: "b".repeat(40), run: 5, version: "1.6.3" },
    ]);
    expect(
      read(
        { ...older, conclusion: "failure" },
        { ...older, conclusion: "", status: "in_progress" },
        { ...older, displayTitle: "Rehearse macOS and Windows packages" },
        { ...older, startedAt: new Date(NOW - 24 * HOUR).toISOString() },
        // A public release's own commit, and one no tag names.
        { ...older, headSha: "c".repeat(40) },
        { ...older, headSha: "d".repeat(40) }
      )
    ).toEqual([]);
  });

  it("changes where the archive comes from and never its signature", () => {
    const appcast = `<rss xmlns:sparkle="x"><channel><item>
  <sparkle:version>1.6.1</sparkle:version>
  <sparkle:shortVersionString>1.6.1</sparkle:shortVersionString>
  <enclosure url="https://github.com/o/r/releases/download/v1.6.1/Life-1.6.1.zip" length="13" type="application/octet-stream" sparkle:edSignature="c2ln"/>
</item></channel></rss>`;
    const entry = {
      changes: ["Faster <search> (#12)"],
      origin: "https://my-mac.tailnet.ts.net:8445",
      shape: "f".repeat(64),
      version: "1.6.1",
    };
    const feed = feedEntryOf(appcast, entry);
    expect(feed).toContain(
      '<enclosure url="https://my-mac.tailnet.ts.net:8445/mac/Life-1.6.1.zip" length="13" type="application/octet-stream" sparkle:edSignature="c2ln"/>'
    );
    expect(feed).toContain(
      `<sparkle:rollbackShape>${entry.shape}</sparkle:rollbackShape>`
    );
    expect(feed).toContain("- Faster &lt;search&gt; (#12)");
    expect(feed).not.toContain("github.com");
    expect(() =>
      feedEntryOf(appcast, { ...entry, version: "1.6.2" })
    ).toThrow();
  });

  it("tries a failed version again, less often after the third time", () => {
    const after = (failures: number, minutes: number) =>
      feedStepOf(
        facts({
          runs: [signing()],
          tried: tried({ failedAt: NOW - minutes * MIN, failures }),
        })
      ).do;
    expect(after(1, 5)).toBe("wait");
    expect(after(1, 20)).toBe("take");
    expect(after(3, 20)).toBe("wait");
    expect(after(3, 7 * 60)).toBe("take");
    // A public release never waits for the private one's next try.
    expect(
      feedStepOf(
        facts({
          published: "1.7.0",
          tried: tried({ failedAt: NOW, failures: 3 }),
        })
      )
    ).toEqual({ do: "public" });
  });
});

const appcastOf = (version: string, signature: string) =>
  `<rss xmlns:sparkle="x"><channel><item>
  <sparkle:version>${version}</sparkle:version>
  <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
  <enclosure url="https://github.com/o/r/releases/download/v${version}/Life-${version}.zip" length="13" sparkle:edSignature="${signature}"/>
</item></channel></rss>`;

/** What stands between a build and the feed: each one alone must keep it out. */
interface Faults {
  builtAs?: string;
  download?: boolean;
  failing?: "codesign" | "spctl" | "stapler";
  otherSigner?: boolean;
  signature?: string;
  window?: WindowFaults;
}

/** A whole feed on made-up tools: `run` answers for git, gh and Apple's checks. */
const madeUpFeed = async (root: string, faults: Faults) => {
  const pair = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]);
  const publicKey = Buffer.from(
    await crypto.subtle.exportKey("raw", pair.publicKey)
  ).toString("base64");
  const archive = new TextEncoder().encode("a made-up app");
  const signature =
    faults.signature ??
    Buffer.from(
      await crypto.subtle.sign("Ed25519", pair.privateKey, archive)
    ).toString("base64");
  const dir = join(root, "mac");
  const state = {
    clock: NOW,
    installed: "1.6.0",
    jobs: "",
    published: appcastOf("1.6.0", "old"),
    runs: [signing()],
    tagged: "",
    tags: "v1.6.1\n",
  };
  await Bun.write(join(dir, "appcast.xml"), appcastOf("1.6.0", "old"));
  await Bun.write(join(dir, "Life-1.6.0.zip"), "offered before");
  const infoOf = (key: string, app: string) => {
    if (key === "SUPublicEDKey") {
      return publicKey;
    }
    return app === "/installed" ? state.installed : (faults.builtAs ?? "1.6.1");
  };
  const asked: string[] = [];
  let answerForWindow: Awaited<ReturnType<typeof madeUpWindow>> | undefined;
  const run = async (cmd: string[]): Promise<string> => {
    const line = cmd.join(" ");
    asked.push(line);
    if (faults.failing !== undefined && line.includes(faults.failing)) {
      throw new Error(`${faults.failing} said no`);
    }
    if (line.startsWith("gh release download")) {
      return state.published;
    }
    if (line.startsWith("git tag")) {
      return state.tags;
    }
    if (line.startsWith("git for-each-ref")) {
      return state.tagged;
    }
    if (line.startsWith("gh run list")) {
      return JSON.stringify(state.runs);
    }
    if (line.startsWith("gh run view 7 ")) {
      return state.jobs;
    }
    if (line.startsWith("gh run view")) {
      return JSON.stringify({ jobs: [{ conclusion: "failure", steps: [{}] }] });
    }
    if (line.startsWith("git log")) {
      return "Faster search (#12)\n";
    }
    const at = cmd.at(-1) ?? "";
    if (line.startsWith("gh run download")) {
      if (faults.download === false) {
        throw new Error("connection reset");
      }
      await Bun.write(join(at, "Life-1.6.1.zip"), archive);
      await Bun.write(
        join(at, "updates", "appcast.xml"),
        appcastOf("1.6.1", signature)
      );
      return "";
    }
    if (cmd[0] === "ditto") {
      await Bun.write(
        join(at, "Life.app/Contents/Resources/rollback-shape.txt"),
        "shape-of-the-build\n"
      );
      answerForWindow = await madeUpWindow(join(at, "Life.app"), faults.window);
      return "";
    }
    const isOfWindow =
      line.includes(CATALYST_EMBED_REL) ||
      line.includes("subject.OU") ||
      (line.includes("PlistBuddy") &&
        /BundleIdentifier|MinimumSystem/u.test(line));
    if (answerForWindow !== undefined && isOfWindow) {
      return await answerForWindow(cmd);
    }
    if (line.includes("PlistBuddy")) {
      return infoOf(
        cmd[2]?.replace("Print :", "") ?? "",
        at.replace("/Contents/Info.plist", "")
      );
    }
    if (line.includes("--requirements")) {
      return "designated => made-up signer\n";
    }
    if (line.includes("-R=") && faults.otherSigner === true) {
      throw new Error("does not satisfy its designated Requirement");
    }
    return "";
  };
  const feed: MacFeed = {
    dir,
    installed: "/installed",
    now: () => state.clock,
    origin: "https://my-mac.tailnet.ts.net:8445",
    run,
    updateDir: join(root, "host-update"),
  };
  return {
    asked,
    feed,
    offered: () => readFile(join(dir, "appcast.xml"), "utf-8"),
    files: async () => (await readdir(dir)).sort(),
    state,
  };
};

describe("mac-feed from a build to an offer", () => {
  it("offers a good build with its own stored shape, and keeps the archive offered before", async () => {
    await withScratchDir("mac-feed-test-", async (root) => {
      const { feed, files, offered, state } = await madeUpFeed(root, {});
      await Bun.write(
        join(feed.updateDir, "status.json"),
        JSON.stringify({
          at: feed.now(),
          current: state.installed,
          phase: "current",
          platform: "mac",
        })
      );
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "OFFERED 1.6.1" });
      expect(takeHostUpdateCheck(feed.updateDir, feed.now())).toBe(true);
      const now = await offered();
      expect(now).toContain("<sparkle:version>1.6.1</sparkle:version>");
      expect(now).toContain(
        "<sparkle:rollbackShape>shape-of-the-build</sparkle:rollbackShape>"
      );
      expect(now).toContain("/mac/Life-1.6.1.zip");
      expect(await files()).toEqual([
        "Life-1.6.0.zip",
        "Life-1.6.1.zip",
        "appcast-1.6.1.xml",
        "appcast.xml",
      ]);
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
      expect(takeHostUpdateCheck(feed.updateDir, feed.now())).toBe(false);

      // A public release that changed nothing on the Mac carries the older app: what is offered stays.
      state.published = appcastOf("1.6.0", "carried");
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
      state.published = appcastOf("1.7.0", "public");
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "OFFERED 1.7.0" });
      expect(await offered()).toBe(state.published);
      // A helper whose host still runs 1.6.1 finds it, and the public version too.
      expect(await readFile(join(feed.dir, "appcast-1.6.1.xml"), "utf-8")).toBe(
        now
      );
      expect(await readFile(join(feed.dir, "appcast-1.7.0.xml"), "utf-8")).toBe(
        state.published
      );
      expect(await files()).toContain("Life-1.6.1.zip");

      // Weeks later, only what the host runs and what is offered are left.
      state.installed = "1.6.1";
      const old = new Date(NOW - 8 * DAY);
      for (const name of await files()) {
        await utimes(join(feed.dir, name), old, old);
      }
      state.published = appcastOf("1.8.0", "public");
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "OFFERED 1.8.0" });
      expect(await files()).toEqual([
        "Life-1.6.1.zip",
        "appcast-1.6.1.xml",
        "appcast-1.8.0.xml",
        "appcast.xml",
      ]);
    });
  });

  /** Production moved on to 1.6.2, still being built, once 1.6.1's build was done. */
  const overtake = (state: Awaited<ReturnType<typeof madeUpFeed>>["state"]) => {
    const older = "b".repeat(40);
    state.tags = "v1.6.2\n";
    state.tagged = `${older} v1.6.1\n${COMMIT} v1.6.2\n`;
    state.runs = [
      signing({ conclusion: "", databaseId: 8, status: "in_progress" }),
      signing({ headSha: older }),
    ];
    return older;
  };

  it("offers an overtaken build as its own version and commit", async () => {
    await withScratchDir("mac-feed-test-", async (root) => {
      const { asked, feed, offered, state } = await madeUpFeed(root, {
        // The window names the commit it was built from: the older one, not production's newest.
        window: { stamp: "bbbbbbbbbb" },
      });
      const older = overtake(state);
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "OFFERED 1.6.1" });
      expect(await offered()).toContain("/mac/Life-1.6.1.zip");
      expect(asked.find((line) => line.startsWith("git log"))).toEndWith(
        `v1.6.0..${older}`
      );
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
    });
  });

  it("tries a bad overtaken build once, and never counts it against the newest version", async () => {
    await withScratchDir("mac-feed-test-", async (root) => {
      const { asked, feed, offered, state } = await madeUpFeed(root, {
        failing: "codesign",
      });
      overtake(state);
      const newest = { askedAt: NOW - HOUR, failedAt: NOW - HOUR, failures: 2 };
      await Bun.write(
        join(feed.dir, "tried.json"),
        JSON.stringify({ ...newest, version: "1.6.2" })
      );
      const { run } = feed;
      let atDownload: unknown;
      feed.run = async (cmd) => {
        if (cmd.join(" ").startsWith("gh run download")) {
          atDownload = await Bun.file(join(feed.dir, "tried.json")).json();
        }
        return await run(cmd);
      };
      const { failures, said } = await feedStep(feed, COMMIT);
      // Kept before the download: a try the lane's time limit ends is not started again.
      expect(atDownload).toEqual({
        ...newest,
        overtaken: "1.6.1",
        version: "1.6.2",
      });
      expect(failures).toBeUndefined();
      expect(said).toStartWith("1.6.1, overtaken, not offered: ");
      expect(await offered()).toBe(appcastOf("1.6.0", "old"));
      const before = asked.length;
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
      // Still remembered once production moves on again and that version is asked for.
      state.tags = "v1.6.3\n";
      state.runs = state.runs.slice(1);
      expect(await feedStep(feed, COMMIT)).toEqual({
        said: "asked for 1.6.3",
      });
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
      expect(
        asked.slice(before).some((line) => line.includes("run download"))
      ).toBe(false);
    });
  });

  it("reruns the build GitHub had no Mac for, and offers it once built", async () => {
    await withScratchDir("mac-feed-test-", async (root) => {
      const { asked, feed, files, state } = await madeUpFeed(root, {});
      const old = (id: number) => ({
        ...failed(id),
        startedAt: new Date(NOW - 5 * HOUR).toISOString(),
      });
      state.jobs = JSON.stringify({
        jobs: [
          { conclusion: "success", steps: [{}] },
          { conclusion: "cancelled", steps: [] },
        ],
      });
      // However long GitHub has none, and after real failures too: the same run again, and no failure counted.
      for (const hours of [0, 22, 24, 48]) {
        state.clock = NOW + hours * HOUR;
        state.runs = hours === 0 ? [failed(7)] : [failed(7), old(6), old(5)];
        expect((await feedStep(feed, COMMIT)).failures).toBeUndefined();
        expect(asked.at(-1)).toBe("gh run rerun 7 --failed");
        expect(await files()).not.toContain("tried.json");
      }
      state.clock = NOW;
      state.runs = [signing()];
      expect(await feedStep(feed, COMMIT)).toEqual({ said: "OFFERED 1.6.1" });
    });
  });

  it("mac-feed-refuses-bad-build: any failed check leaves the feed as it was, and is told after three", async () => {
    // regression case: mac-feed-refuses-bad-build
    const bad: Faults[] = [
      { builtAs: "1.6.2" },
      { signature: Buffer.alloc(64).toString("base64") },
      { otherSigner: true },
      { failing: "codesign" },
      { failing: "spctl" },
      { failing: "stapler" },
      { download: false },
      // Regression case: mac-release-without-its-window. An app without it is never offered.
      { window: { missing: true } },
      { window: { stamp: "bbbbbbbbbb" } },
    ];
    await Promise.all(
      bad.map((faults) =>
        withScratchDir("mac-feed-test-", async (root) => {
          const { asked, feed, files, offered, state } = await madeUpFeed(
            root,
            faults
          );
          for (const failures of [1, 2, 3]) {
            expect((await feedStep(feed, COMMIT)).failures).toBe(failures);
            const before = asked.length;
            // Not again at the next tick.
            expect(await feedStep(feed, COMMIT)).toEqual({ said: "" });
            expect(
              asked.slice(before).some((line) => line.includes("run download"))
            ).toBe(false);
            state.clock += 20 * MIN;
          }
          expect(await offered()).toBe(appcastOf("1.6.0", "old"));
          expect(await files()).toEqual([
            "Life-1.6.0.zip",
            "appcast.xml",
            "tried.json",
          ]);
        })
      )
    );
  });
});
