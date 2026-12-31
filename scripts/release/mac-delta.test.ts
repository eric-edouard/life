import { expect, it } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import { addMacDelta } from "./mac-delta";

const setUp = async (dir: string) => {
  const updates = join(dir, "updates");
  await Bun.write(join(updates, "appcast.xml"), "whole");
  await Bun.write(join(dir, "Life-1.8.0.zip"), "old");
  await Bun.write(join(dir, "Life-1.9.0.zip"), "new");
  return {
    previousZip: join(dir, "Life-1.8.0.zip"),
    signingKey: "made-up-key",
    updates,
    urlPrefix: "https://example.test/",
    zip: join(dir, "Life-1.9.0.zip"),
  };
};

it("the feed gains the small download and the file it names", async () => {
  using dir = testWorkspace();
  const feed = await setUp(dir.path);
  const made = await addMacDelta(feed, async (cmd, options) => {
    const folder = cmd.at(-1) ?? "";
    expect((await readdir(folder)).toSorted()).toStrictEqual([
      "Life-1.8.0.zip",
      "Life-1.9.0.zip",
    ]);
    expect(options?.stdin).toBe("made-up-key");
    expect(cmd).not.toContain("made-up-key");
    await Bun.write(join(folder, "Life1.9.0-1.8.0.delta"), "changes");
    await Bun.write(join(folder, "appcast.xml"), "with changes");
    return "";
  });
  expect(made).toBe("Life1.9.0-1.8.0.delta");
  expect((await readdir(feed.updates)).toSorted()).toStrictEqual([
    "Life1.9.0-1.8.0.delta",
    "appcast.xml",
  ]);
  expect(await Bun.file(join(feed.updates, "appcast.xml")).text()).toBe(
    "with changes"
  );
});

it("without one, the release keeps the feed it had", async () => {
  using dir = testWorkspace();
  const feed = await setUp(dir.path);
  const failures = [
    () => Promise.reject(new Error("out of memory")),
    async (cmd: string[]) => {
      await Bun.write(join(cmd.at(-1) ?? "", "appcast.xml"), "no changes made");
      return "Could not create delta update";
    },
    async (cmd: string[]) => {
      await Bun.write(join(cmd.at(-1) ?? "", "Life1.9.0-1.8.0.delta"), "alone");
      return "";
    },
  ];
  for (const run of failures) {
    expect(await addMacDelta(feed, run)).toBeUndefined();
    expect(await readdir(feed.updates)).toStrictEqual(["appcast.xml"]);
    expect(await Bun.file(join(feed.updates, "appcast.xml")).text()).toBe(
      "whole"
    );
  }
});
