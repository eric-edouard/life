import { mkdir } from "node:fs/promises";

import { cliEnv } from "../../../core/cli-env";
import { checkCodexHome, memoryCodexHome } from "../../../core/codex-login";
import { isMac } from "../../../core/platform";
import { exec } from "../../../core/proc";
import type { CodexResolveResult } from "./codex-binary";
import { resolveManagedCodex } from "./codex-component";

type SignInExec = (
  cmd: string[],
  opts?: {
    env?: Record<string, string | undefined>;
    group?: boolean;
    signal?: AbortSignal;
    timeout?: number;
  }
) => Promise<{
  code: number;
  timedOut: boolean;
  stdout?: string;
  stderr?: string;
}>;

export interface SignInCodexDeps {
  /** Called when an existing ChatGPT session is reused without opening a browser login. */
  onReused?: () => void;
  codexHome?: string;
  resolveBinary?: () => Promise<CodexResolveResult>;
  runExec?: SignInExec;
  signal?: AbortSignal;
}

const SIGN_IN_STATUS_TIMEOUT_MS = 15_000;
const SIGN_IN_FLOW_TIMEOUT_MS = 600_000;
const PRIVATE_HOME_MODE = 0o700;

const isSignalAborted = (signal?: AbortSignal): boolean =>
  signal?.aborted === true;

export const loginWithCodex = async (deps: SignInCodexDeps): Promise<0 | 1> => {
  const { signal } = deps;
  if (isSignalAborted(signal)) {
    return 1;
  }
  const resolved = await (deps.resolveBinary ?? resolveManagedCodex)();
  if (!resolved.ok || isSignalAborted(signal)) {
    return 1;
  }
  const codexHome = deps.codexHome ?? memoryCodexHome;
  const runExec = deps.runExec ?? exec;
  await mkdir(codexHome, { mode: PRIVATE_HOME_MODE, recursive: true });
  if (isMac) {
    checkCodexHome(codexHome);
  }
  const env = { ...cliEnv(), CODEX_HOME: codexHome };
  const status = await runExec(
    [resolved.binary.stagedPath, "login", "status"],
    { env, group: true, signal, timeout: SIGN_IN_STATUS_TIMEOUT_MS }
  );
  if (isSignalAborted(signal) || status.timedOut) {
    return 1;
  }
  if (status.code === 0) {
    deps.onReused?.();
    return 0;
  }
  const login = await runExec([resolved.binary.stagedPath, "login"], {
    env,
    group: true,
    signal,
    timeout: SIGN_IN_FLOW_TIMEOUT_MS,
  });
  return login.code === 0 ? 0 : 1;
};
