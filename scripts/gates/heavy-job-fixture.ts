import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const JOB_TIMEOUT_MS = 20_000;

export const laneEnv = (state: string, lane: string): NodeJS.ProcessEnv => ({
  ...process.env,
  HEAVY_HELD: "",
  HEAVY_LANE: lane,
  LIFE_TOOLS_STATE: state,
});

// Regression case: heavy-default-three-slots (now 1 default slot). Gate jobs on stdin, not elapsed build times.
export function queuedJob(
  state: string,
  lane = "",
  extraEnv: Record<string, string> = {}
) {
  return Bun.spawn(
    [
      "bash",
      "tools/heavy.sh",
      "sh",
      "-c",
      'echo READY; read -r code; exit "$code"',
    ],
    {
      env: {
        ...laneEnv(state, lane),
        HEAVY_PRIORITY: "",
        LIFE_HEAVY_POLL: "0.1",
        PATH: `${state}/bin:${process.env.PATH ?? ""}`,
        ...extraEnv,
      },
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
      timeout: JOB_TIMEOUT_MS,
    }
  );
}

export const liveSlotHolder = async (
  state: string,
  lockName: string
): Promise<ReturnType<typeof queuedJob>> => {
  const proc = Bun.spawn(["sh", "-c", "echo READY; read -r finish"], {
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
    timeout: JOB_TIMEOUT_MS,
  });
  await readUntil(proc.stdout, "READY");
  const lockDir = join(state, lockName);
  await mkdir(lockDir, { recursive: true });
  await Promise.all([
    writeFile(join(lockDir, "pid"), `${proc.pid}\n`),
    writeFile(join(lockDir, "meta"), `0\ttest\tlegacy-${lockName}\n`),
  ]);
  return proc;
};

export async function readUntil(
  stream: ReadableStream<Uint8Array>,
  text: string
) {
  const reader = stream.getReader();
  let output = "";
  try {
    while (!output.includes(text)) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      output += new TextDecoder().decode(value);
    }
  } finally {
    reader.releaseLock();
  }
  expect(output).toContain(text);
}

export function memoryShims(state: string, free = 75, swap = 0) {
  mkdirSync(join(state, "bin"), { recursive: true });
  writeFileSync(
    join(state, "bin/memory_pressure"),
    `#!/bin/sh\necho 'System-wide memory free percentage: ${free}%'\n`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(state, "bin/sysctl"),
    `#!/bin/sh\necho 'total = 0M used = ${swap}M free = 0M'\n`,
    { mode: 0o755 }
  );
}

export async function finishJob(
  job: ReturnType<typeof queuedJob>,
  expectedCode = 0
) {
  await job.stdin.write(`${expectedCode}\n`);
  await job.stdin.end();
  const code = await job.exited;
  if (code !== expectedCode) {
    throw new Error(
      `job exited ${code} (expected ${expectedCode}): ${await new Response(job.stderr).text()}`
    );
  }
}
