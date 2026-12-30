import { expect, test } from "bun:test";

import { behindOtherWork, isMac } from "./platform";

/** The scheduling priorities `ps` shows of a process's threads: 31 is ordinary, on macOS. */
const PRIORITIES = "ps -M -o pri= -p";
const prioritiesOf = (cmd: string[]) =>
  Bun.spawnSync(cmd, { cwd: import.meta.dir, timeout: 15_000 })
    .stdout.toString()
    .match(/\b\d+(?=T)/g)
    ?.map(Number) ?? [];

test.if(isMac)(
  "a thread that answers the owner runs above ordinary work, what it starts does not",
  () => {
    const raised = prioritiesOf([
      process.execPath,
      "-e",
      `import { runAheadOfOtherWork } from "./platform";
       runAheadOfOtherWork();
       console.log(Bun.spawnSync(["sh", "-c", "${PRIORITIES} $PPID"]).stdout.toString());`,
    ]);
    expect(Math.max(...raised)).toBeGreaterThan(31);
    const child = prioritiesOf([
      process.execPath,
      "-e",
      `import { runAheadOfOtherWork } from "./platform";
       runAheadOfOtherWork();
       console.log(Bun.spawnSync(["sh", "-c", "${PRIORITIES} $$"]).stdout.toString());`,
    ]);
    expect(Math.max(...child)).toBeLessThanOrEqual(31);
  }
);

test.if(isMac)("heavy work runs below ordinary work, its children too", () => {
  const lowered = prioritiesOf(
    behindOtherWork(["/bin/sh", "-c", `sh -c '${PRIORITIES} $$'; true`])
  );
  expect(lowered.length).toBeGreaterThan(0);
  expect(Math.max(...lowered)).toBeLessThan(31);
});

test.if(!isMac)("elsewhere a command runs as it is", () => {
  expect(behindOtherWork(["restic", "check"])).toEqual(["restic", "check"]);
});
