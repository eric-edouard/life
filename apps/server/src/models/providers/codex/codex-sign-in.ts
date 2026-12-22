import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { cliEnv } from "../../../core/cli-env";
import {
  checkCodexHome,
  hasPriorCodexHome,
  linkedCodexHome,
  linkCodexHome,
  memoryCodexHome,
} from "../../../core/codex-login";
import { isMac, isOwnLife, MACHINE_DIR } from "../../../core/platform";
import { exec } from "../../../core/proc";
import type { CodexResolveResult } from "./codex-binary";
import { resolveManagedCodex } from "./codex-component";

type LoginEnv = Record<string, string>;

/** His CLI uses its own login. A second Life and the memory engine share Life's private home. */
export const codexLoginEnvOf: (
  isOwn: boolean,
  env?: LoginEnv,
  codexHome?: string
) => LoginEnv = (
  isOwn,
  env = cliEnv(),
  codexHome = memoryCodexHome
): LoginEnv =>
  isOwn && linkedCodexHome() === undefined
    ? env
    : { ...env, CODEX_HOME: codexHome };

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
  mode?: "setup" | "link";
  onLinked?: () => void;
  /** Called when verified existing ChatGPT session(s) are reused without opening a browser login. */
  onReused?: () => void;
  // Fixture paths never reach the real login.
  mac?: { root: string; personal: string };
  codexHome?: string;
  isOwn?: boolean;
  /** Called before a second browser sign-in (Life's own Codex home, apart from his), so setup can say so. */
  onSecondSignIn?: () => void;
  resolveBinary?: () => Promise<CodexResolveResult>;
  runExec?: SignInExec;
  signal?: AbortSignal;
}

const SIGN_IN_STATUS_TIMEOUT_MS = 15_000;
const SIGN_IN_FLOW_TIMEOUT_MS = 600_000;
const PRIVATE_HOME_MODE = 0o700;

const isSignalAborted = (signal?: AbortSignal): boolean =>
  signal?.aborted === true;

const isCodexHomeSignedIn = async (
  cli: string,
  isOwn: boolean,
  codexHome: string,
  runExec: SignInExec,
  signal?: AbortSignal,
  beforeLogin?: () => void
): Promise<{ ok: boolean; reused: boolean }> => {
  if (isSignalAborted(signal)) {
    return { ok: false, reused: false };
  }
  const env = codexLoginEnvOf(isOwn, cliEnv(), codexHome);
  const status = await runExec([cli, "login", "status"], {
    env,
    group: true,
    signal,
    timeout: SIGN_IN_STATUS_TIMEOUT_MS,
  });
  if (isSignalAborted(signal) || status.timedOut) {
    return { ok: false, reused: false };
  }
  if (status.code === 0) {
    return { ok: true, reused: true };
  }
  beforeLogin?.();
  return {
    ok:
      (
        await runExec([cli, "login"], {
          env,
          group: true,
          signal,
          timeout: SIGN_IN_FLOW_TIMEOUT_MS,
        })
      ).code === 0,
    reused: false,
  };
};

const resolveSignInClis = async (
  resolveBinary?: () => Promise<CodexResolveResult>
): Promise<{ agentCli: string; memoryCli: string } | undefined> => {
  const resolved = await (resolveBinary ?? resolveManagedCodex)();
  return resolved.ok
    ? {
        agentCli: resolved.binary.stagedPath,
        memoryCli: resolved.binary.stagedPath,
      }
    : undefined;
};

const isConfirmedChatGptLogin = async (
  cli: string,
  codexHome: string,
  runExec: SignInExec,
  signal?: AbortSignal
): Promise<boolean> => {
  // A CLI can be signed in with an API key. Only link a confirmed ChatGPT subscription login.
  const check = await runExec([cli, "login", "status"], {
    env: codexLoginEnvOf(false, cliEnv(), codexHome),
    group: true,
    signal,
    timeout: SIGN_IN_STATUS_TIMEOUT_MS,
  });
  return (
    check.code === 0 &&
    !check.timedOut &&
    !isSignalAborted(signal) &&
    [check.stdout, check.stderr].some(
      (text) => text?.trim() === "Logged in using ChatGPT"
    )
  );
};

const linkChatGptCodexHome = async (opts: {
  cli: string;
  codexHome: string;
  linked: string | undefined;
  onLinked?: () => void;
  onReused?: () => void;
  root: string;
  runExec: SignInExec;
  signal?: AbortSignal;
}): Promise<0 | 1> => {
  if (opts.codexHome !== join(opts.root, "codex")) {
    return 1;
  }
  const signedIn = await isCodexHomeSignedIn(
    opts.cli,
    false,
    opts.codexHome,
    opts.runExec,
    opts.signal
  );
  if (!signedIn.ok || isSignalAborted(opts.signal)) {
    return 1;
  }
  const confirmed = await isConfirmedChatGptLogin(
    opts.cli,
    opts.codexHome,
    opts.runExec,
    opts.signal
  );
  if (!confirmed) {
    return 1;
  }
  if (signedIn.reused) {
    opts.onReused?.();
  }
  checkCodexHome(opts.codexHome);
  if (opts.linked === undefined) {
    linkCodexHome(opts.root);
  }
  opts.onLinked?.();
  return 0;
};

const signInBothHomes = async (opts: {
  clis: { agentCli: string; memoryCli: string };
  codexHome: string;
  isOwn: boolean;
  onReused?: () => void;
  onSecondSignIn?: () => void;
  runExec: SignInExec;
  signal?: AbortSignal;
}): Promise<0 | 1> => {
  const agentSignedIn = await isCodexHomeSignedIn(
    opts.clis.agentCli,
    opts.isOwn,
    opts.codexHome,
    opts.runExec,
    opts.signal
  );
  if (!agentSignedIn.ok) {
    return 1;
  }
  const memorySignedIn = await isCodexHomeSignedIn(
    opts.clis.memoryCli,
    false,
    opts.codexHome,
    opts.runExec,
    opts.signal,
    opts.isOwn ? opts.onSecondSignIn : undefined
  );
  if (!memorySignedIn.ok) {
    return 1;
  }
  if (agentSignedIn.reused && memorySignedIn.reused) {
    opts.onReused?.();
  }
  return 0;
};

const wantsCodexLink = (
  mode: SignInCodexDeps["mode"],
  root: string,
  personal?: string
): boolean =>
  mode === "link" || (mode === "setup" && !hasPriorCodexHome(root, personal));

export const loginWithCodex = async (deps: SignInCodexDeps): Promise<0 | 1> => {
  if (isSignalAborted(deps.signal)) {
    return 1;
  }
  const codexHome = deps.codexHome ?? memoryCodexHome;
  const runExec = deps.runExec ?? exec;
  const isOwn = deps.isOwn ?? isOwnLife();
  const clis = await resolveSignInClis(deps.resolveBinary);
  if (clis === undefined || isSignalAborted(deps.signal)) {
    return 1;
  }
  const root = deps.mac?.root ?? MACHINE_DIR;
  const eligible =
    deps.mac !== undefined || (isMac && isOwn && codexHome === memoryCodexHome);
  if (!eligible && deps.mode !== undefined) {
    return 1;
  }
  const linked = linkedCodexHome(root, eligible);
  await mkdir(codexHome, { mode: PRIVATE_HOME_MODE, recursive: true });
  if (eligible) {
    checkCodexHome(codexHome);
  }
  if (
    linked !== undefined ||
    wantsCodexLink(deps.mode, root, deps.mac?.personal)
  ) {
    return await linkChatGptCodexHome({
      cli: clis.memoryCli,
      codexHome,
      linked,
      onLinked: deps.onLinked,
      onReused: deps.onReused,
      root,
      runExec,
      signal: deps.signal,
    });
  }
  return await signInBothHomes({
    clis,
    codexHome,
    isOwn,
    onReused: deps.onReused,
    onSecondSignIn: deps.onSecondSignIn,
    runExec,
    signal: deps.signal,
  });
};
