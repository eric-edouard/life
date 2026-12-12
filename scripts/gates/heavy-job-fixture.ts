import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Regression case: heavy-default-three-slots. Gate jobs on stdin, not elapsed build times.
export function queuedJob(state: string, lane = "") {
  return Bun.spawn(
    ["bash", "tools/heavy.sh", "sh", "-c", "echo READY; read -r finish"],
    {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: lane,
        HEAVY_PRIORITY: "",
        LIFE_HEAVY_POLL: "0.1",
        LIFE_TOOLS_STATE: state,
        PATH: `${state}/bin:${process.env.PATH ?? ""}`,
      },
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
      timeout: 20_000,
    }
  );
}

export async function readUntil(
  stream: ReadableStream<Uint8Array>,
  text: string
) {
  const reader = stream.getReader();
  let output = "";
  try {
    while (!output.includes(text)) {
      // biome-ignore lint/performance/noAwaitInLoops: wait for the job's explicit readiness or waiting signal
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

export async function finishJob(job: ReturnType<typeof queuedJob>) {
  job.stdin.write("done\n");
  job.stdin.end();
  const code = await job.exited;
  if (code !== 0) {
    throw new Error(
      `job exited ${code}: ${await new Response(job.stderr).text()}`
    );
  }
}
