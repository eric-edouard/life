import { describe, expect, it } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { HOUR, MIN } from "@life/server/src/core/clock";

import { withScratchDir } from "../shared/script-cli";
import type { FeedFacts, SigningRun } from "./mac-feed";
import {
  feedEntryOf,
  feedStepOf,
  promotedVersionOf,
  publish,
  SIGNING_TITLE,
} from "./mac-feed";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const COMMIT = "a".repeat(40);

const facts = (over: Partial<FeedFacts> = {}): FeedFacts => ({
  askedAt: 0,
  commit: COMMIT,
  installed: "1.6.0",
  now: NOW,
  offered: "1.6.0",
  published: "1.6.0",
  runs: [],
  version: "1.6.1",
  ...over,
});
const signing = (over: Partial<SigningRun> = {}): SigningRun => ({
  conclusion: "success",
  createdAt: new Date(NOW - HOUR).toISOString(),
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
    expect(feedStepOf(facts({ askedAt: NOW - MIN }))).toEqual({ do: "wait" });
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
      signing({ createdAt: new Date(NOW - 24 * HOUR).toISOString() }),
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

  it("publishes the archive with its feed and drops the one before", async () => {
    await withScratchDir("mac-feed-test-", async (dir) => {
      const feed = join(dir, "mac");
      const put = async (version: string) => {
        const zip = join(dir, `Life-${version}.zip`);
        await writeFile(zip, version);
        await publish(feed, `feed ${version}`, zip);
      };
      await put("1.6.1");
      await put("1.6.2");
      expect((await readdir(feed)).sort()).toEqual([
        "Life-1.6.2.zip",
        "appcast.xml",
      ]);
      expect(await readFile(join(feed, "appcast.xml"), "utf-8")).toBe(
        "feed 1.6.2"
      );
    });
  });
});
