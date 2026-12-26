import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";
import { checkProjectTools } from "@life/server/src/host/platform/project-tools";

import { writeLaunchers } from "./project-tools";

test("Windows has both Git Bash and cmd launchers, including Bun mode with relative fallback", async () => {
  const bin = await mkdtemp(join(tmpdir(), "tool wrappers "));
  try {
    await writeLaunchers(bin, true);
    const bunSh = await readFile(join(bin, "bun"), "utf8");
    const bunCmd = await readFile(join(bin, "bun.cmd"), "utf8");
    expect(bunSh).toStartWith("#!/bin/sh\n");
    expect(bunSh).toContain("LIFE_BUN:-$base/../../life.exe");
    expect(bunCmd).toContain("BUN_BE_BUN=1");
    expect(bunCmd).toContain("%~dp0..\\..\\life.exe");
    for (const name of ["npm", "pnpm", "playwriter", "npx"]) {
      const file = join(bin, name);
      expect(await readFile(file, "utf8")).toStartWith("#!/bin/sh\n");
      expect(await readFile(`${file}.cmd`, "utf8")).toContain(
        '"%~dp0node.exe"'
      );
    }
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "bundled bun launcher resolves relative Contents/Helpers/life fallback even when LIFE_BUN is unset",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "Life bundle "));
    const bin = join(root, "Contents", "Resources", "t3", "bin");
    const helpers = join(root, "Contents", "Helpers");
    const lifeHelper = join(helpers, "life");
    try {
      await mkdir(bin, { recursive: true });
      await mkdir(helpers, { recursive: true });
      await writeLaunchers(bin, false);
      await writeFile(
        lifeHelper,
        '#!/bin/sh\ntest "$BUN_BE_BUN" = 1 && echo "fallback-ok:$*"\n',
        { mode: 0o755 }
      );
      const out = await execOk([join(bin, "bun"), "--version"], {
        env: { PATH: "/usr/bin:/bin" },
      });
      expect(out.trim()).toBe("fallback-ok:--version");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);

test.skipIf(process.platform === "win32")(
  "probe uses installed commands and skills, bounds hangs and recovers",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "Life clean "));
    const bin = join(dir, "bin");
    const helper = join(dir, "Life helper");
    const run = () => checkProjectTools(dir, helper);
    const command = async (path: string, body = "echo 1.2.3") =>
      await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    try {
      await mkdir(bin);
      await writeLaunchers(bin, false);
      await command(helper, 'test "$BUN_BE_BUN" = 1 && echo 1.2.3');
      await command(join(bin, "node"));
      await command(join(bin, "agent-desktop"));
      const adjacent = join(bin, "agent-desktop-macos-helper");
      expect(await run()).toBe("project");
      await mkdir(join(dir, "tools", "bin"), { recursive: true });
      await command(
        join(dir, "tools", "bin", "git"),
        "echo git version 2.56.1"
      );
      expect(await run()).toBe("desktop");
      await command(adjacent);
      expect(await run()).toBe("ok");
      expect(
        await checkProjectTools(dir, helper, () => join(dir, "absent"))
      ).toBe("skills");
      const web = join(bin, "playwriter");
      await command(web, "exit 1");
      expect(await run()).toBe("web");
      await command(web, "exec sleep 5");
      expect(await checkProjectTools(dir, helper, undefined, 150)).toBe(
        "unknown"
      );
      await command(web);
      await rm(join(bin, "npm"));
      expect(await run()).toBe("project");
      await writeLaunchers(bin, false);
      expect(await run()).toBe("ok");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
);
