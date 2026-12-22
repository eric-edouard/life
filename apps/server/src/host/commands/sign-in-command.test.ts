import { describe, expect, it, onTestFinished, spyOn } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { signInCodex } from "../../models/providers/codex/codex";
import type { CodexResolveResult } from "../../models/providers/codex/codex-binary";
import { runCommander } from "./cli-output";
import type { ManagedCodexAuth } from "./sign-in-command";
import { buildSignInCommand } from "./sign-in-command";

interface CapturedRun {
  code: number;
  err: string[];
  out: string[];
}

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitPidExit = async (pid: number, attempts = 80): Promise<boolean> => {
  if (!isPidAlive(pid)) {
    return false;
  }
  if (attempts <= 0) {
    return true;
  }
  await Bun.sleep(25);
  return await waitPidExit(pid, attempts - 1);
};

const splitLines = (chunks: string[]): string[] =>
  chunks
    .join("")
    .split("\n")
    .filter((line) => line.length > 0);

const runCodexCli = async (
  args: string[],
  auth: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<CapturedRun> => {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const outSpy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    outChunks.push(String(chunk));
    return true;
  });
  const errSpy = spyOn(process.stderr, "write").mockImplementation((chunk) => {
    errChunks.push(String(chunk));
    return true;
  });
  try {
    const code = await runCommander(
      (slot) => buildSignInCommand(slot, auth, signal),
      args
    );
    return {
      code,
      err: splitLines(errChunks),
      out: splitLines(outChunks),
    };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
};

describe("sign-in codex install and login", (): void => {
  for (const mode of ["setup", "link"] as const) {
    it(`reports linking only after the ${mode} login has been confirmed`, async () => {
      const result = await runCodexCli(["codex", mode], {
        ensureManagedCodex: () => Promise.resolve("/verified/codex"),
        signInCodex: (deps) => {
          expect(deps?.mode).toBe(mode);
          deps?.onLinked?.();
          return Promise.resolve(0);
        },
      });
      expect(result).toEqual({
        code: 0,
        err: [],
        out: ["installing", "signing-in", "linked"],
      });
    });
  }
  it("reads account scope without a login or install", async () => {
    const result = await runCodexCli(["codex", "scope"], {
      signInCodex: () => Promise.resolve(1),
    });
    expect(result).toEqual({ code: 0, err: [], out: ["separate"] });
  });
  it("installs managed Codex before running sign-in and streams stage lines", async (): Promise<void> => {
    const order: string[] = [];
    const result = await runCodexCli(["codex"], {
      ensureManagedCodex: (): Promise<string> => {
        order.push("ensure");
        return Promise.resolve<string>("/tmp/life/codex/1.0.0/codex");
      },
      signInCodex: (): Promise<number> => {
        order.push("login");
        return Promise.resolve<number>(0);
      },
    });
    expect(result).toStrictEqual({
      code: 0,
      err: [],
      out: ["installing", "signing-in"],
    });
    expect(order).toStrictEqual(["ensure", "login"]);
  });

  it("stops before login and surfaces the error when install fails", async (): Promise<void> => {
    let hasLoggedIn = false;
    const result = await runCodexCli(["codex"], {
      ensureManagedCodex: (): Promise<string> =>
        Promise.reject<string>(new Error("download refused")),
      signInCodex: (): Promise<number> => {
        hasLoggedIn = true;
        return Promise.resolve<number>(0);
      },
    });
    expect(result).toStrictEqual({
      code: 1,
      err: ["download refused"],
      out: ["installing"],
    });
    expect(hasLoggedIn).toBe(false);
  });
});

describe("sign-in codex management", (): void => {
  it("supports install, update and remove subcommands", async (): Promise<void> => {
    let isRemoved = false;
    const auth: ManagedCodexAuth = {
      ensureManagedCodex: (): Promise<string> =>
        Promise.resolve<string>("/managed/codex"),
      removeManagedCodex: (): Promise<void> => {
        isRemoved = true;
        return Promise.resolve();
      },
      signInCodex: (): Promise<number> => Promise.resolve<number>(0),
      updateManagedCodex: (): Promise<string> =>
        Promise.resolve<string>("0.52.0"),
    };
    expect(await runCodexCli(["codex", "install"], auth)).toStrictEqual({
      code: 0,
      err: [],
      out: ["installing", "installed: /managed/codex"],
    });
    expect(await runCodexCli(["codex", "update"], auth)).toStrictEqual({
      code: 0,
      err: [],
      out: ["updating", "updated: 0.52.0"],
    });
    expect(await runCodexCli(["codex", "remove"], auth)).toStrictEqual({
      code: 0,
      err: [],
      out: ["removing", "removed"],
    });
    expect(isRemoved).toBe(true);
  });
});

describe("sign-in codex models", (): void => {
  it("supports compatible model listing, selection and blank-name refusal", async (): Promise<void> => {
    const selected: string[] = [];
    const auth: ManagedCodexAuth = {
      listManagedCodexModels: (): Promise<string[]> =>
        Promise.resolve(["gpt-6.1-sol", "gpt-6.3-astra", "unknown-model"]),
      selectManagedCodexModel: (model: string): Promise<void> => {
        selected.push(model);
        return Promise.resolve();
      },
      signInCodex: (): Promise<number> => Promise.resolve<number>(0),
    };
    expect(await runCodexCli(["codex", "models"], auth)).toStrictEqual({
      code: 0,
      err: [],
      out: [
        JSON.stringify([
          { id: "gpt-6.1-sol", name: "gpt-6.1-sol · Mid list price" },
          { id: "gpt-6.3-astra", name: "gpt-6.3-astra · High list price" },
          { id: "unknown-model", name: "unknown-model" },
        ]),
      ],
    });
    expect(
      await runCodexCli(["codex", "model", "gpt-6.3-astra"], auth)
    ).toStrictEqual({
      code: 0,
      err: [],
      out: ["selected: gpt-6.3-astra"],
    });
    expect(selected).toStrictEqual(["gpt-6.3-astra"]);
    expect((await runCodexCli(["codex", "model", "   "], auth)).code).toBe(2);
  });
});

describe("sign-in codex cancellation", (): void => {
  it("aborts cleanly before login when cancelled", async (): Promise<void> => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    let hasLoggedIn = false;
    const pending = runCodexCli(
      ["codex"],
      {
        ensureManagedCodex: (): Promise<string> =>
          new Promise<string>(() => {
            started.resolve();
          }),
        signInCodex: (): Promise<number> => {
          hasLoggedIn = true;
          return Promise.resolve<number>(0);
        },
      },
      controller.signal
    );
    await started.promise;
    controller.abort();
    const cancelled = await pending;
    expect(cancelled).toStrictEqual({
      code: 1,
      err: [],
      out: ["installing"],
    });
    expect(hasLoggedIn).toBe(false);
  });

  it("terminates real codex login child and its descendant holding pipes open on cancel", async (): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), "life-codex-cancel-"));
    onTestFinished((): void => rmSync(dir, { force: true, recursive: true }));
    const pidFile = join(dir, "pids.txt");
    const workerScript = join(dir, "fake-codex.js");
    writeFileSync(
      workerScript,
      `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "login" && args[1] === "status") process.exit(1);
const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 60_000);"], {
  stderr: "inherit",
  stdout: "inherit",
});
writeFileSync(${JSON.stringify(pidFile)}, process.pid + " " + child.pid + "\\n");
await child.exited;
`
    );
    const fakeCodex = join(dir, WINDOWS ? "fake-codex.cmd" : "fake-codex.sh");
    if (WINDOWS) {
      writeFileSync(
        fakeCodex,
        `@echo off\r\n"${process.execPath}" "${workerScript}" %*\r\n`
      );
    } else {
      writeFileSync(
        fakeCodex,
        `#!/bin/sh\nexec "${process.execPath}" "${workerScript}" "$@"\n`
      );
      chmodSync(fakeCodex, 0o755);
    }

    const controller = new AbortController();
    const pending = runCodexCli(
      ["codex"],
      {
        ensureManagedCodex: (): Promise<string> => Promise.resolve(fakeCodex),
        signInCodex: (deps): Promise<number> =>
          signInCodex({
            codexHome: join(dir, "codex-home"),
            isOwn: false,
            resolveBinary: (): Promise<CodexResolveResult> =>
              Promise.resolve({
                binary: {
                  identity: {
                    ctimeMs: 1,
                    dev: 1,
                    ino: 1,
                    mtimeMs: 1,
                    path: fakeCodex,
                    sha256: "test",
                    size: 1,
                  },
                  sourcePath: fakeCodex,
                  stagedPath: fakeCodex,
                },
                ok: true,
                rejections: [],
              }),
            signal: deps?.signal,
          }),
      },
      controller.signal
    );

    const deadline = Date.now() + 5000;
    let pids: number[] = [];
    while (Date.now() < deadline) {
      try {
        const text = readFileSync(pidFile, "utf8").trim();
        const parts = text.split(/\s+/).map(Number).filter(Number.isFinite);
        if (parts.length === 2) {
          pids = parts;
          break;
        }
      } catch {
        // waiting for fake codex to write pids
      }
      await Bun.sleep(25);
    }
    expect(pids.length).toBe(2);

    controller.abort();
    const cancelled = await pending;
    expect(cancelled.code).toBe(1);
    expect(cancelled.out).toStrictEqual(["installing", "signing-in"]);

    // Both the fake codex leader and its background descendant must be gone
    // (poll briefly so a terminated Linux descendant finishes reaping after pipe EOF).
    const stillAlive = await Promise.all(pids.map((pid) => waitPidExit(pid)));
    for (const alive of stillAlive) {
      expect(alive).toBe(false);
    }
  });
});
