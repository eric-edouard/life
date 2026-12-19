import { describe, expect, it, spyOn } from "bun:test";

import { runCommander } from "./cli-output";
import type { ManagedCodexAuth } from "./sign-in-command";
import { buildSignInCommand } from "./sign-in-command";

interface CapturedRun {
  code: number;
  err: string[];
  out: string[];
}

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
        Promise.resolve(["gpt-6.1-sol", "gpt-6.3-astra"]),
      selectManagedCodexModel: (model: string): Promise<void> => {
        selected.push(model);
        return Promise.resolve();
      },
      signInCodex: (): Promise<number> => Promise.resolve<number>(0),
    };
    expect(await runCodexCli(["codex", "models"], auth)).toStrictEqual({
      code: 0,
      err: [],
      out: ['["gpt-6.1-sol","gpt-6.3-astra"]'],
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
});
