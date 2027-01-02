import { Command } from "commander";

import { modelLabelerOf } from "../../agent-service-reads/agent-choices";
import { settings } from "../../core/settings";
import { isCloudVoiceAuthorized } from "../platform/computer";
import { hostPlatform } from "../platform/host-platform";
import { hasVoiceJobs, voiceStart } from "../processes/voice";
import type { SignInResult } from "../setup/provider-sign-in";
import {
  installClaude,
  saveManualOpenRouterKey,
  signInClaude,
  signInOpenRouter,
  waitForOpenRouterCredits,
} from "../setup/provider-sign-in";
import type { ExitSlot } from "./cli-output";
import { setExit } from "./cli-output";

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const UNAVAILABLE_CODEX = "Managed Codex is unavailable.";

interface ManagedCodexAuth {
  ensureManagedCodex?: () => Promise<string>;
  listManagedCodexModels?: () => Promise<string[]>;
  removeManagedCodex?: () => Promise<void>;
  selectManagedCodexModel?: (model: string) => Promise<void>;
  signInCodex: (deps?: {
    onReused?: () => void;
    signal?: AbortSignal;
  }) => Promise<number>;
  updateManagedCodex?: () => Promise<string>;
}

type CancelOutcome<T> = { aborted: true } | { aborted: false; value: T };

const writeOut = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const writeErr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const loadCodexAuth = async (
  deps?: ManagedCodexAuth
): Promise<ManagedCodexAuth> => {
  if (deps !== undefined) {
    return deps;
  }
  const loaded: ManagedCodexAuth = await import("../../models/runtime-auth");
  return loaded;
};

const settleWork = async <T>(
  work: () => Promise<T>,
  signal: AbortSignal
): Promise<CancelOutcome<T>> => {
  try {
    return { aborted: false, value: await work() };
  } catch (error) {
    if (signal.aborted) {
      return { aborted: true };
    }
    throw error;
  }
};

const runWithAbort = async <T>(
  work: () => Promise<T>,
  signal: AbortSignal
): Promise<CancelOutcome<T>> => {
  if (signal.aborted) {
    return { aborted: true };
  }
  const cancelled = Promise.withResolvers<CancelOutcome<T>>();
  const onAbort = (): void => {
    cancelled.resolve({ aborted: true });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([settleWork(work, signal), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

const attachAbort = (
  controller: AbortController,
  externalSignal?: AbortSignal
): (() => void) => {
  const abort = (): void => controller.abort();
  if (externalSignal?.aborted === true) {
    controller.abort();
  }
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  externalSignal?.addEventListener("abort", abort, { once: true });
  return (): void => {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    externalSignal?.removeEventListener("abort", abort);
  };
};

const withProcessAbort = async (
  run: (signal: AbortSignal) => Promise<number>,
  externalSignal?: AbortSignal
): Promise<number> => {
  const controller = new AbortController();
  const detach = attachAbort(controller, externalSignal);
  try {
    return await run(controller.signal);
  } finally {
    detach();
  }
};

const runCodexStep = async (
  work: (auth: ManagedCodexAuth, signal: AbortSignal) => Promise<number>,
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  await withProcessAbort(async (activeSignal) => {
    try {
      const auth = await loadCodexAuth(deps);
      return await work(auth, activeSignal);
    } catch (error) {
      writeErr(errorMessageOf(error));
      return EXIT_FAILED;
    }
  }, signal);

const runRequiredCodex = async <T>(
  fn: (() => Promise<T>) | undefined,
  signal: AbortSignal,
  stage?: string
): Promise<CancelOutcome<T> | undefined> => {
  if (fn === undefined) {
    writeErr(UNAVAILABLE_CODEX);
    return undefined;
  }
  if (stage !== undefined) {
    writeOut(stage);
  }
  return await runWithAbort(() => fn(), signal);
};

const runCodexSignIn = (
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  runCodexStep(
    async (auth, activeSignal) => {
      const ensured = await runRequiredCodex(
        auth.ensureManagedCodex,
        activeSignal,
        "installing"
      );
      if (ensured === undefined || ensured.aborted) {
        return EXIT_FAILED;
      }
      writeOut("signing-in");
      const code = await auth.signInCodex({
        onReused: () => writeOut("reused"),
        signal: activeSignal,
      });
      return activeSignal.aborted ? EXIT_FAILED : code;
    },
    deps,
    signal
  );

const runCodexInstall = (
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  runCodexStep(
    async (auth, activeSignal) => {
      const ensured = await runRequiredCodex(
        auth.ensureManagedCodex,
        activeSignal,
        "installing"
      );
      if (ensured === undefined || ensured.aborted) {
        return EXIT_FAILED;
      }
      writeOut(`installed: ${ensured.value}`);
      return EXIT_OK;
    },
    deps,
    signal
  );

const runCodexUpdate = (
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  runCodexStep(
    async (auth, activeSignal) => {
      const updated = await runRequiredCodex(
        auth.updateManagedCodex,
        activeSignal,
        "updating"
      );
      if (updated === undefined || updated.aborted) {
        return EXIT_FAILED;
      }
      writeOut(`updated: ${updated.value}`);
      return EXIT_OK;
    },
    deps,
    signal
  );

const runCodexRemove = (
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  runCodexStep(
    async (auth, activeSignal) => {
      const removed = await runRequiredCodex(
        auth.removeManagedCodex,
        activeSignal,
        "removing"
      );
      if (removed === undefined || removed.aborted) {
        return EXIT_FAILED;
      }
      writeOut("removed");
      return EXIT_OK;
    },
    deps,
    signal
  );

const runCodexModels = (
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> =>
  runCodexStep(
    async (auth, activeSignal) => {
      const listed = await runRequiredCodex(
        auth.listManagedCodexModels,
        activeSignal
      );
      if (listed === undefined || listed.aborted) {
        return EXIT_FAILED;
      }
      const label = modelLabelerOf();
      writeOut(
        JSON.stringify(
          listed.value.map((id) => ({
            id,
            name: label("codex", id, id),
          }))
        )
      );
      return EXIT_OK;
    },
    deps,
    signal
  );

const runCodexSelectModel = (
  rawModel: string,
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Promise<number> => {
  const model = rawModel.trim();
  if (model.length === 0) {
    writeErr("usage: bun life sign-in codex model <model>");
    return Promise.resolve(EXIT_USAGE);
  }
  return runCodexStep(
    async (auth, activeSignal) => {
      const select = auth.selectManagedCodexModel;
      const selected = await runRequiredCodex(
        select === undefined ? undefined : (): Promise<void> => select(model),
        activeSignal
      );
      if (selected === undefined || selected.aborted) {
        return EXIT_FAILED;
      }
      writeOut(`selected: ${model}`);
      return EXIT_OK;
    },
    deps,
    signal
  );
};

const buildCodexSubcommand = (
  slot: ExitSlot,
  deps?: ManagedCodexAuth,
  signal?: AbortSignal
): Command => {
  const codex = new Command("codex").description(
    "Install, sign in, update, remove or configure Codex"
  );
  codex
    .command("login", { hidden: true, isDefault: true })
    .description("Install managed Codex if needed and sign in")
    .action(setExit(slot, (): Promise<number> => runCodexSignIn(deps, signal)));
  codex
    .command("install")
    .description("Install managed Codex")
    .action(
      setExit(slot, (): Promise<number> => runCodexInstall(deps, signal))
    );
  codex
    .command("update")
    .description("Update managed Codex")
    .action(setExit(slot, (): Promise<number> => runCodexUpdate(deps, signal)));
  codex
    .command("remove")
    .description("Remove managed Codex binaries")
    .action(setExit(slot, (): Promise<number> => runCodexRemove(deps, signal)));
  codex
    .command("models")
    .description("List supported Codex models")
    .action(setExit(slot, (): Promise<number> => runCodexModels(deps, signal)));
  codex
    .command("model <model>")
    .description("Select a supported Codex model")
    .action(
      setExit(slot, (model: string): Promise<number> =>
        runCodexSelectModel(model, deps, signal)
      )
    );
  return codex;
};

const resultCode = (result: SignInResult): number => {
  if (result.error !== undefined && result.error !== "") {
    writeErr(result.error);
  }
  return result.exitCode ?? Number(!result.ok);
};

const runClaudeSignIn = (): Promise<number> =>
  withProcessAbort(async (signal) =>
    resultCode(
      await signInClaude(
        signal,
        (url) => writeOut(`open: ${url}`),
        () => writeOut("reused")
      )
    )
  );

export function buildSignInCommand(
  slot: ExitSlot,
  codexAuth?: ManagedCodexAuth,
  signal?: AbortSignal
): Command {
  const cmd = new Command("sign-in").description(
    "Sign in to OpenRouter, Codex or Claude in his browser"
  );
  const openrouter = cmd
    .command("openrouter")
    .description("Sign in to OpenRouter, or wait for his credits");
  openrouter
    .command("credits")
    .description("Wait until his OpenRouter account holds credits")
    .action(
      setExit(slot, () =>
        withProcessAbort(
          async (activeSignal) =>
            resultCode(await waitForOpenRouterCredits(activeSignal)),
          signal
        )
      )
    );
  openrouter
    .command("key")
    .description("Save a manually pasted OpenRouter API key from stdin")
    .option("--stdin", "Read the API key from stdin")
    .action(
      setExit(slot, async (opts: { stdin?: boolean }) => {
        if (opts.stdin !== true) {
          writeErr("usage: bun life sign-in openrouter key --stdin");
          return EXIT_USAGE;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          if (typeof chunk === "string") {
            chunks.push(Buffer.from(chunk));
          } else if (chunk instanceof Uint8Array) {
            chunks.push(Buffer.from(chunk));
          }
        }
        const result = saveManualOpenRouterKey(
          Buffer.concat(chunks).toString("utf8")
        );
        if (
          result.ok &&
          hasVoiceJobs() &&
          isCloudVoiceAuthorized(
            settings().voice?.transcriber,
            hostPlatform.isCapableHere()
          )
        ) {
          await voiceStart();
        }
        return resultCode(result);
      })
    );
  openrouter
    .command("login", { hidden: true, isDefault: true })
    .description("Sign in to OpenRouter")
    .action(
      setExit(slot, () =>
        withProcessAbort(async (activeSignal) => {
          const result = await signInOpenRouter(
            (url) => writeOut(`open: ${url}`),
            activeSignal
          );
          if (
            result.ok &&
            hasVoiceJobs() &&
            isCloudVoiceAuthorized(
              settings().voice?.transcriber,
              hostPlatform.isCapableHere()
            )
          ) {
            await voiceStart();
          }
          return resultCode(result);
        }, signal)
      )
    );
  cmd.addCommand(buildCodexSubcommand(slot, codexAuth, signal));
  const claude = cmd.command("claude").description("Sign in or install Claude");
  claude
    .command("login", { hidden: true, isDefault: true })
    .description("Sign in to Claude")
    .action(setExit(slot, runClaudeSignIn));
  claude
    .command("install")
    .description("Install Claude Code")
    .action(
      setExit(slot, async () =>
        resultCode(await installClaude(() => writeOut("installing")))
      )
    );
  return cmd;
}

export type { ManagedCodexAuth };
