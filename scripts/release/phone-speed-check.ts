import { existsSync, readdirSync } from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { exec, execOk, sleepAbortable } from "@life/server/src/core/proc";

import { writeHeavyChat } from "../e2e/heavy-chat";
import { readSimulatorAppPid } from "../e2e/simulator";

const GOOD = 166_000_000_000;
interface Reading {
  instructions: number;
  sample: string;
}

// Extra work adds noise. Only three completed, over-budget runs can stop the archive.
export async function chatSlowdown(
  measure: (run: number) => Promise<Reading>,
  signal?: AbortSignal
) {
  try {
    let best: Reading | undefined;
    for (let run = 1; run <= 3; run += 1) {
      const reading = await measure(run);
      const n = reading.instructions;
      if (!Number.isSafeInteger(n) || n <= 0) {
        throw new Error("zero or invalid instruction count");
      }
      // On stderr: all a compile command passes back (`runCompileCommand`).
      process.stderr.write(
        `Heavy chat ${run}: ${n} instructions (good ${GOOD})\n`
      );
      if (n <= 2 * GOOD) {
        return undefined;
      }
      if (!best || n < best.instructions) {
        best = reading;
      }
    }
    if (best) {
      const top = best.sample
        .split("\n")
        .slice(0, 4)
        .map((line) => line.slice(0, 90))
        .join(", ");
      return `Chat too slow: ${best.instructions} instructions, over 2x good (${GOOD}). Main thread: ${top}\n${best.sample}`;
    }
  } catch (error) {
    process.stderr.write(
      `speed not measured: ${String(signal?.reason ?? error)}\n`
    );
  }
  return undefined;
}

// Use the host SDK's layout, including fields after ri_instructions.
const counterSource = `
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
int main(int argc, char **argv) {
  struct rusage_info_v4 usage;
  if (proc_pid_rusage(atoi(argv[1]), RUSAGE_INFO_V4, (rusage_info_t *)&usage)) return 1;
  printf("%llu", usage.ri_instructions);
}
`;

async function quietCount(read: () => Promise<number>, signal: AbortSignal) {
  let previous = await read();
  let quiet = 0;
  for (let i = 0; i < 20; i += 1) {
    await sleepAbortable(250, signal);
    const current = await read();
    quiet = current - previous < 50_000_000 ? quiet + 1 : 0;
    if (quiet === 2) {
      return current;
    }
    previous = current;
  }
  // Ongoing work in an open chat counts too. Give launch at most five seconds.
  return previous;
}

function mainThread(sample: string) {
  const lines = sample.split("\n");
  const start = lines.findIndex(
    (line) =>
      line.includes("Main Thread") || line.includes("com.apple.main-thread")
  );
  const stack = start === -1 ? [] : lines.slice(start + 1);
  const counts = new Map<string, number>();
  for (const line of stack) {
    if (/^\s*\d+ Thread_/u.test(line)) {
      break;
    }
    const match = /(\d+)\s+(.+?)\s+\(in Life\)/u.exec(line);
    if (
      match?.[2] !== undefined &&
      !/^(?:[?<>]|0x|main$)|LifeApp\.main/u.test(match[2])
    ) {
      counts.set(match[2], (counts.get(match[2]) ?? 0) + Number(match[1]));
    }
  }
  return (
    [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([name, count]) => `${count} ${name.slice(0, 240)}`)
      .join("\n") || "function unknown"
  );
}

interface Context {
  build: string[];
  bundleId: string;
  ios: string;
  scratch: string;
  simDerived: string;
  udid: string;
  stop: AbortController;
}

export function checkChatSpeed(
  { build, bundleId, ios, scratch, simDerived, udid, stop }: Context,
  limit = 420_000
) {
  const { signal } = stop;
  const timer = setTimeout(
    () => stop.abort(new Error("speed deadline exceeded")),
    limit
  );
  const group = { group: true, signal };
  const counter = join(scratch, "instructions");
  const products = join(simDerived, "Build/Products");
  return chatSlowdown(async (run) => {
    if (run === 1) {
      // Incremental: same project, flags and products. A broken test target must never break launch.
      await execOk([...build.slice(0, -1), "build-for-testing"], {
        cwd: ios,
        ...group,
        timeout: 120_000,
      });
      await execOk(["xcrun", "clang", "-x", "c", "-", "-o", counter], {
        stdin: counterSource,
        ...group,
        timeout: 15_000,
      });
    }
    const plan = readdirSync(products).find((file) =>
      file.endsWith(".xctestrun")
    );
    if (plan === undefined) {
      throw new Error("no xctestrun");
    }
    const dir = join(scratch, `speed-${run}`);
    await mkdir(dir);
    for (const folder of ["wire", "overview", "design"]) {
      await symlink(resolve(ios, "../../fixtures", folder), join(dir, folder));
    }
    await writeHeavyChat(dir);

    const test = exec(
      [
        "xcodebuild",
        "test-without-building",
        "-xctestrun",
        join(products, plan),
        "-destination",
        `platform=iOS Simulator,id=${udid}`,
        "-only-testing:LifeE2E/ChatSpeedTests",
        "-parallel-testing-enabled",
        "NO",
        "-collect-test-diagnostics",
        "never",
        "-resultBundlePath",
        join(dir, "test.xcresult"),
      ],
      {
        cwd: ios,
        env: { ...process.env, TEST_RUNNER_LIFE_SPEED_DIR: dir },
        ...group,
        timeout: 180_000,
      }
    );
    let finished = false;
    void test.then(() => {
      finished = true;
    });
    const wait = async (marker: string) => {
      while (!existsSync(join(dir, marker))) {
        if (finished) {
          const result = await test;
          const detail = `${result.stdout}\n${result.stderr}`
            .split("\n")
            .findLast((line) => line.includes("error:"));
          throw new Error(
            `ChatSpeedTests ended before ${marker}: ${result.timedOut ? "timeout" : (detail ?? result.stderr.slice(-300))}`
          );
        }
        await sleepAbortable(50, signal);
      }
    };
    let sample: ReturnType<typeof exec> | undefined;
    try {
      await wait("ready");
      const pid = await readSimulatorAppPid(udid, bundleId, signal);
      const read = async () => {
        const n = Number(
          await execOk([counter, pid], { ...group, timeout: 2000 })
        );
        if (!Number.isSafeInteger(n) || n <= 0) {
          throw new Error("hardware instruction counter unavailable");
        }
        return n;
      };
      const before = await quietCount(read, signal);
      const file = join(dir, "sample.txt");
      sample = exec(
        ["/usr/bin/sample", pid, "180", "25", "-mayDie", "-file", file],
        { ...group, timeout: 190_000 }
      );
      await Bun.write(join(dir, "go"), "go");
      await wait("done");
      const instructions = (await read()) - before;
      const result = await test;
      if (result.code !== 0 || result.timedOut) {
        throw new Error(`ChatSpeedTests failed: ${result.stderr.slice(-300)}`);
      }
      await sample;
      const raw = await Bun.file(file)
        .text()
        .catch(() => "");
      signal.throwIfAborted();
      return { instructions, sample: mainThread(raw) };
    } catch (error) {
      stop.abort(error);
      await Promise.all([test, sample]);
      throw error;
    }
  }, signal).finally(() => clearTimeout(timer));
}
