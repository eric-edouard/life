import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";
import { checkProjectTools } from "@life/server/src/host/platform/project-tools";

import { writeFallbackLaunchers, writeLaunchers } from "./project-tools";

test("Windows has both Git Bash and cmd launchers, preferring bun.exe with life.exe fallback", async () => {
  const bin = await mkdtemp(join(tmpdir(), "tool wrappers "));
  try {
    await writeLaunchers(bin, true);
    const bunSh = await readFile(join(bin, "bun"), "utf8");
    const bunCmd = await readFile(join(bin, "bun.cmd"), "utf8");
    expect(bunSh).toStartWith("#!/bin/sh\n");
    expect(bunSh).toContain("$base/../../bun.exe");
    expect(bunSh).toContain("$base/../../life.exe");
    expect(bunSh.indexOf("$base/../../bun.exe")).toBeLessThan(
      bunSh.indexOf("$base/../../life.exe")
    );
    expect(bunCmd).toContain("BUN_BE_BUN=1");
    expect(bunCmd).toContain('if exist "%~dp0..\\..\\bun.exe"');
    expect(bunCmd).toContain("%~dp0..\\..\\life.exe");
    const lifeSh = await readFile(join(bin, "life"), "utf8");
    const lifeCmd = await readFile(join(bin, "life.cmd"), "utf8");
    expect(lifeSh).toContain("unset BUN_BE_BUN");
    expect(lifeSh).toContain("$base/../../life.exe");
    expect(lifeCmd).toContain('set "BUN_BE_BUN="');
    expect(lifeCmd).toContain("%~dp0..\\..\\life.exe");
    for (const name of ["npm", "pnpm", "npx"]) {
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
  "bundled bun launcher prefers Contents/Helpers/bun when present and falls back to Contents/Helpers/life when absent",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "Life bundle "));
    const bin = join(root, "Contents", "Resources", "t3", "bin");
    const helpers = join(root, "Contents", "Helpers");
    const bunHelper = join(helpers, "bun");
    const lifeHelper = join(helpers, "life");
    try {
      await mkdir(bin, { recursive: true });
      await mkdir(helpers, { recursive: true });
      await writeLaunchers(bin, false);
      await writeFile(
        lifeHelper,
        '#!/bin/sh\ntest "$BUN_BE_BUN" = 1 && echo "fallback-life:$*"\n',
        { mode: 0o755 }
      );
      // When Helpers/bun is absent, falls back to Helpers/life.
      const fallbackOut = await execOk([join(bin, "bun"), "--version"], {
        env: { PATH: "/usr/bin:/bin" },
      });
      expect(fallbackOut.trim()).toBe("fallback-life:--version");

      // When Helpers/bun is present, prefers Helpers/bun over Helpers/life.
      await writeFile(
        bunHelper,
        '#!/bin/sh\ntest "$BUN_BE_BUN" = 1 && echo "preferred-bun:$*"\n',
        { mode: 0o755 }
      );
      const preferredOut = await execOk([join(bin, "bun"), "--version"], {
        env: { PATH: "/usr/bin:/bin" },
      });
      expect(preferredOut.trim()).toBe("preferred-bun:--version");

      // `life` launcher clears BUN_BE_BUN even when inherited from the agent env and invokes Helpers/life.
      await writeFile(
        lifeHelper,
        '#!/bin/sh\ntest -z "$BUN_BE_BUN" && echo "life:$*"\n',
        { mode: 0o755 }
      );
      const lifeOut = await execOk([join(bin, "life"), "browser", "status"], {
        env: { BUN_BE_BUN: "1", PATH: "/usr/bin:/bin" },
      });
      expect(lifeOut.trim()).toBe("life:browser status");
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
      const pnpm = join(bin, "pnpm");
      await command(pnpm, "exit 1");
      expect(await run()).toBe("project");
      await command(pnpm, "exec sleep 5");
      expect(await checkProjectTools(dir, helper, undefined, 150)).toBe(
        "unknown"
      );
      await command(pnpm);
      await rm(join(bin, "npm"));
      expect(await run()).toBe("project");
      await writeLaunchers(bin, false);
      expect(await run()).toBe("ok");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
);

test.skipIf(process.platform !== "darwin")(
  "macOS's own python3 and git stubs run Life's when told to, arguments and exit code kept",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "Life bundle "));
    const t3 = join(root, "Contents", "Resources", "t3");
    const helpers = join(root, "Contents", "Helpers");
    try {
      await mkdir(join(helpers, "tools", "bin"), { recursive: true });
      await writeFallbackLaunchers(t3, false);
      for (const at of ["uv", "tools/bin/git"]) {
        await writeFile(
          join(helpers, at),
          '#!/bin/sh\nfor a; do printf "[%s]" "$a"; done\n',
          { mode: 0o755 }
        );
      }
      const env = { DEVELOPER_DIR: join(t3, "developer-tools") };
      expect(await execOk(["/usr/bin/python3", "-c", "a b"], { env })).toBe(
        "[run][-q][--managed-python][--no-project][python][-c][a b]"
      );
      expect(await execOk(["/usr/bin/git", "log", "a b"], { env })).toBe(
        "[log][a b]"
      );
      await writeFile(join(helpers, "uv"), "#!/bin/sh\nexit 3\n");
      expect(
        await Bun.spawn(["/usr/bin/python3"], { env, stdin: "ignore" }).exited
      ).toBe(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);

test.skipIf(process.platform === "win32")(
  "an agent finds the tools Life ships by name, arguments kept; Windows gets both shells' launchers",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "Life bundle "));
    const t3 = join(root, "Contents", "Resources", "t3");
    const helpers = join(root, "Contents", "Helpers");
    try {
      await mkdir(join(helpers, "tools", "bin"), { recursive: true });
      await writeFallbackLaunchers(t3, false);
      for (const [name, at] of [
        ["uv", join(helpers, "uv")],
        ...["ffmpeg", "magick", "pdfinfo", "pdftoppm", "pdftotext"].map(
          (tool) => [tool, join(helpers, "tools", "bin", tool)] as const
        ),
      ] as const) {
        await writeFile(at, `#!/bin/sh\necho "life-${name}:$1"\n`, {
          mode: 0o755,
        });
        const out = await execOk(["/bin/sh", "-c", `${name} "a b"`], {
          env: { PATH: join(t3, "fallback-bin") },
        });
        expect(out.trim()).toBe(`life-${name}:a b`);
      }
      await writeFallbackLaunchers(t3, true);
      const cmd = (name: string) =>
        readFile(join(t3, "fallback-bin", `${name}.cmd`), "utf8");
      expect(await cmd("uv")).toContain('"%~dp0..\\..\\uv.exe" %*');
      expect(await cmd("ffmpeg")).toContain(
        '"%~dp0..\\..\\tools\\bin\\ffmpeg.exe" %*'
      );
      expect(await cmd("magick")).toContain(
        'set "XDG_CONFIG_HOME=%~dp0..\\..\\tools"\r\n"%~dp0..\\..\\tools\\ImageMagick\\magick.exe" %*'
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);
