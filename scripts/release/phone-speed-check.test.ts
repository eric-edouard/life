import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { withScratchDir } from "../shared/script-cli";
import { chatSlowdown, checkChatSpeed } from "./phone-speed-check";

test("only three measured slow runs block the phone build", async () => {
  const check = (...counts: number[]) =>
    chatSlowdown((run) => {
      const instructions = counts[run - 1];
      if (instructions === undefined) {
        throw new Error("UI test timed out");
      }
      return Promise.resolve({ instructions, sample: `profile ${run}` });
    });
  const slow = 900_000_000_000;
  let runs = 0;
  expect(
    await chatSlowdown(() =>
      Promise.resolve({
        instructions: ++runs === 1 ? slow : 332_000_000_000,
        sample: "",
      })
    )
  ).toBeUndefined();
  expect(runs).toBe(2);
  const failure = await check(slow, slow - 1, slow);
  expect(failure).toContain("899999999999");
  expect(failure).toContain("profile 2");
  expect(await check(slow, 0, slow)).toBeUndefined();
  expect(await check(slow, slow)).toBeUndefined();
});

test.each(["deadline", "release stop"])(
  "%s reaps the build group before scratch removal",
  async (mode) => {
    const folder = await withScratchDir("chat-abort-", async (scratch) => {
      const stop = new AbortController();
      const marker = Bun.file(join(scratch, "child"));
      const check = checkChatSpeed(
        {
          build: [
            "sh",
            "-c",
            "sleep 60 & echo $! > child.tmp && mv child.tmp child; wait",
            "build",
          ],
          bundleId: "test",
          ios: scratch,
          scratch,
          simDerived: scratch,
          stop,
          udid: "unused",
        },
        mode === "deadline" ? 500 : 3000
      );
      if (mode === "release stop") {
        for (let i = 0; i < 100 && !(await marker.exists()); i += 1) {
          await Bun.sleep(10);
        }
        stop.abort();
      }
      expect(await check).toBeUndefined();
      expect(stop.signal.aborted).toBe(true);
      const pid = Number(await marker.text());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(() => process.kill(pid, 0)).toThrow();
      return scratch;
    });
    expect(existsSync(folder)).toBe(false);
  }
);
