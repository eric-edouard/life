import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { behindOtherWork, isMac } from "./platform";

/** The scheduling priorities `ps` shows of a process's threads: 31 is ordinary, on macOS. */
const PRIORITIES = "ps -M -o pri= -p";
const prioritiesOf = (cmd: string[]) =>
  Bun.spawnSync(cmd, { cwd: import.meta.dir, timeout: 15_000 })
    .stdout.toString()
    .match(/\b\d+(?=T)/g)
    ?.map(Number) ?? [];

// Started by a background app, as Life.app starts Life: macOS ignored there what it granted a command in a terminal.
test.if(isMac)(
  "a thread that answers the owner runs above ordinary work, what it starts does not",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "priority-"));
    const contents = join(dir, "Probe.app", "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    writeFileSync(
      join(contents, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.life.priority</string><key>CFBundleExecutable</key><string>probe</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`
    );
    writeFileSync(
      join(dir, "raise.ts"),
      `import { runAheadOfOtherWork } from "${import.meta.dir}/platform";
       runAheadOfOtherWork();
       for (const [file, pid] of [["raised", "$PPID"], ["child", "$$"]])
         Bun.spawnSync(["sh", "-c", \`${PRIORITIES} \${pid} >"${dir}/\${file}"\`]);`
    );
    writeFileSync(
      join(contents, "MacOS", "probe"),
      `#!/bin/sh\ncd "${import.meta.dir}" && "${process.execPath}" "${dir}/raise.ts"\n`,
      { mode: 0o755 }
    );
    try {
      prioritiesOf(["/usr/bin/open", "-gnW", join(dir, "Probe.app")]);
      const raised = prioritiesOf(["/bin/cat", join(dir, "raised")]);
      expect(Math.max(...raised)).toBeGreaterThan(31);
      const child = prioritiesOf(["/bin/cat", join(dir, "child")]);
      expect(child.length).toBeGreaterThan(0);
      expect(Math.max(...child)).toBeLessThanOrEqual(31);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  },
  20_000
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
