// The codex engine: `codex exec` on his ChatGPT subscription, with no tools, from a home of Life's own; and how full
// his Codex plan is. Also holds injectable verified-binary execution and typed readiness helpers.
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { cliEnv } from "../../core/cli-env";
import { codexHomeUnder } from "../../core/codex-login";
import { HOME, isMac, isOwnLife, MACHINE_DIR } from "../../core/platform";
import { exec, firstLine } from "../../core/proc";
import {
  checkCodexHome,
  hasPriorCodexHome,
  linkedCodexHome,
  linkCodexHome,
} from "../../host/codex-home";
import type { ModelCall, Provider, Quota, Tier } from "../model-call";
import { AI_VALUE, failureOf } from "../model-call";
import { CLI_CALLS_AT_ONCE, runModelCli } from "./cli-engines";
import type { CodexResolveResult, StagedCodexBinary } from "./codex-binary";
import {
  MISSING_BINARY_RE,
  supportedCodexModels,
  withCodexCatalog,
} from "./codex-catalog";
import {
  CODEX_COMPONENT_ROOT,
  chooseCodexModel,
  managedModelOf,
  resolveManagedCodex,
} from "./codex-component";
import { duringCodexUse } from "./codex-use";
import type {
  CodexFailureKind,
  CodexReadiness,
  CodexVerificationReport,
} from "./codex-verify";
import {
  classifyCodexError,
  codexMemoryArgsOf,
  codexTokens,
  verifyCodexBinary,
} from "./codex-verify";

// Sol stays selected until the user chooses another compatible memory model.
const SOL: Record<Tier, string> = {
  deep: "gpt-6.1-sol",
  fast: "gpt-6.1-sol",
  instant: "gpt-6.1-sol",
  judge: "gpt-6.1-sol",
  main: "gpt-6.1-sol",
};

// Codex always loads AGENTS.md from its home, and no flag turns that off, so Life has its own home with a login of
// its own (`CODEX_HOME=<this> codex login --device-auth`, once) and no instruction files. The repo's own AGENTS.md is
// kept out by running in an empty temp folder and `project_doc_max_bytes=0`; `skills.include_instructions=false` drops
// the skills catalog.
export const CODEX_HOME = codexHomeUnder(MACHINE_DIR);
/** Codex's reasoning effort by tier. */
const CODEX_EFFORT: Record<Tier, string> = {
  deep: "high",
  fast: "low",
  instant: "low",
  judge: "medium",
  main: "medium",
};

const runAskCodex = async (
  call: ModelCall,
  binary: string,
  codexHome = CODEX_HOME,
  source: "bundled" | "local" = "bundled"
): Promise<{
  fields: { tokens: ReturnType<typeof codexTokens> | undefined };
  text: string;
}> => {
  const { dir, images, input, llm, system, timeoutMs } = call;
  if (!(await Bun.file(join(codexHome, "auth.json")).exists())) {
    // codex refuses a CODEX_HOME that doesn't exist, even to log in.
    await mkdir(codexHome, { recursive: true });
    throw failureOf(
      source === "local" ? "signed_out" : "no_key",
      "Sign in to Codex in Life settings."
    );
  }
  if (isMac) checkCodexHome(codexHome);
  const reply = join(dir, "codex.txt");
  const events = await withCodexCatalog(
    binary,
    llm.model,
    timeoutMs,
    (catalog) =>
      runModelCli(
        "codex",
        (cwd: string): string[] =>
          codexMemoryArgsOf({
            catalog,
            binary,
            cwd,
            effort: llm.effort,
            images,
            model: llm.model,
            reply,
            system,
          }),
        {
          classifyError: (info: {
            code: number;
            killed: number | string | null;
            stderr: string;
            stdout: string;
            timedOut: boolean;
          }): Error | undefined =>
            classifyCodexError({ ...info, model: llm.model, source }),
          env: { ...cliEnv(), CODEX_HOME: codexHome },
          stdin: JSON.stringify(input),
          timeoutMs,
        }
      )
  );
  return {
    fields: {
      tokens: events.includes('"turn.completed"')
        ? codexTokens(events)
        : undefined,
    },
    text: await Bun.file(reply).text(),
  };
};

const askCodex = (
  call: ModelCall
): Promise<{
  fields: { tokens: ReturnType<typeof codexTokens> | undefined };
  text: string;
}> => duringCodexUse(CODEX_COMPONENT_ROOT, () => askCodexWith(call));

const RateWindow = z.object({
  resetsAt: z.number().nullish(),
  usedPercent: z.number(),
});
const RateLimits = z.object({
  result: z.object({
    rateLimits: z.object({
      primary: RateWindow.nullish(),
      secondary: RateWindow.nullish(),
    }),
  }),
});
// The app-server's JSON-RPC (`codex app-server generate-json-schema`): initialized first, then the one read.
const READ_LIMITS = `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"life","version":"1"}}}
{"method":"initialized"}
{"id":2,"method":"account/rateLimits/read"}
`;

const serverRead = (
  method: string,
  cursor?: string
): string => `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"life","version":"1"}}}
{"method":"initialized"}
${JSON.stringify({ id: 2, method, params: { cursor } })}
`;

/** The quota in the app-server's answer to `account/rateLimits/read`; undefined for no window or no answer. */
export function quotaOf(reply = ""): Quota | undefined {
  try {
    const { primary, secondary } = RateLimits.parse(JSON.parse(reply)).result
      .rateLimits;
    const [w] = [primary, secondary]
      .flatMap((x) => (x ? [x] : []))
      .sort((a, b) => b.usedPercent - a.usedPercent);
    return (
      w && {
        resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
        used: w.usedPercent,
      }
    );
  } catch {
    // No answer, or not this one: unread.
  }
  return undefined;
}

/** Reads Codex quota using `program` and `codexHome` (injectable for verified binary tests). */
const codexQuotaWith = async (
  program: string,
  codexHome = CODEX_HOME
): Promise<Quota | undefined> =>
  quotaOf(
    await firstLine(
      [program, "app-server"],
      READ_LIMITS,
      (l: string): boolean => JSON.parse(l).id === 2,
      { env: { ...cliEnv(), CODEX_HOME: codexHome }, timeout: 15_000 }
    )
  );

/** His Codex plan's usage, from Codex's app-server. */
const codexQuota = async (): Promise<Quota | undefined> =>
  await duringCodexUse(CODEX_COMPONENT_ROOT, async () => {
    const resolved = await resolveManagedCodex();
    return resolved.ok
      ? await codexQuotaWith(resolved.binary.stagedPath)
      : undefined;
  });

/** His CLI uses its own login. A second Life and the memory engine share Life's private home. */
type LoginEnv = Record<string, string>;
export const codexLoginEnvOf: (
  isOwn: boolean,
  env?: LoginEnv,
  codexHome?: string
) => LoginEnv = (isOwn, env = cliEnv(), codexHome = CODEX_HOME): LoginEnv =>
  isOwn && linkedCodexHome(MACHINE_DIR, isMac && isOwn) === undefined
    ? env
    : { ...env, CODEX_HOME: codexHome };

const LOGIN_ERROR_CHARS = 200;
const LOGIN_STATUS_TIMEOUT_MS = 5000;

/**
 * Codex's `Runtime.block`: why `<program> login status` fails in the home its sessions run on (his, or Life's own for a
 * second Life), none once signed in. A probe that times out (a loaded Mac) is no sign-out: none, and a Codex that really
 * hangs fails its launch with its own reason.
 */
export async function readCodexBlock(
  program: string,
  isOwn: boolean,
  timeout = LOGIN_STATUS_TIMEOUT_MS,
  codexHome = CODEX_HOME
) {
  const r = await exec([program, "login", "status"], {
    env: codexLoginEnvOf(isOwn, cliEnv(), codexHome),
    timeout,
  });
  return r.code === 0 || r.timedOut
    ? undefined
    : `codex login status: ${(r.stdout + r.stderr).trim().slice(-LOGIN_ERROR_CHARS) || r.code}`;
}

export interface VerifiedCodexDeps {
  /** Direct pre-selected binary path (fixture only). */
  binary?: string;
  codexHome?: string;
  loginTimeoutMs?: number;
  readBlock?: (
    program: string,
    isOwn: boolean,
    codexHome?: string
  ) => Promise<string | undefined>;
  resolveBinary?: () => Promise<CodexResolveResult>;
  verifyBinary?: (
    binary: StagedCodexBinary,
    model: string,
    effort?: string
  ) => Promise<CodexVerificationReport>;
}

const verificationFailureMessage = (
  kind: CodexFailureKind,
  detail: string,
  subject: string
): string => {
  if (kind === "timed_out") {
    return `Codex CLI isolation verification timed out${subject}: ${detail}. Retry once the machine is idle.`;
  }
  if (kind === "cli_error") {
    return `Codex CLI isolation verification could not run${subject}: ${detail}. Check the Codex installation and retry.`;
  }
  return `Codex CLI failed isolation verification${subject}: ${detail}. Update Codex in Life and retry.`;
};

const verificationFailureError = (
  report: CodexVerificationReport,
  model: string
): Error => {
  const kind = report.failure ?? "unsupported_cli";
  return failureOf(
    kind,
    verificationFailureMessage(kind, report.detail, ` for ${model}`)
  );
};

/**
 * Runs `call` using either an explicit pre-selected binary (`deps.binary`, bundled mode) or a
 * resolved, staged, isolation-verified local binary (`deps.resolveBinary` / `verifyBinary`).
 * Never switches providers or downgrades models.
 */
const askCodexWith = async (
  call: ModelCall,
  deps: VerifiedCodexDeps = {}
): Promise<Awaited<ReturnType<typeof runAskCodex>>> => {
  if (deps.binary !== undefined) {
    return await runAskCodex(call, deps.binary, deps.codexHome, "bundled");
  }
  const resolved = await (deps.resolveBinary ?? resolveManagedCodex)();
  if (!resolved.ok) {
    throw failureOf(resolved.kind, resolved.message);
  }
  const report = deps.verifyBinary
    ? await deps.verifyBinary(resolved.binary, call.llm.model, call.llm.effort)
    : await verifyCodexBinary(resolved.binary, {
        callerMode: "memory",
        effort: call.llm.effort,
        model: call.llm.model,
      });
  if (!report.ok) {
    throw verificationFailureError(report, call.llm.model);
  }
  return await runAskCodex(
    call,
    resolved.binary.stagedPath,
    deps.codexHome,
    "local"
  );
};

type CodexLoginProbe =
  | { ok: true }
  | {
      detail: string;
      isMissingBinary?: boolean;
      kind: "signed_out" | "timed_out" | "cli_error";
      ok: false;
    };

const SIGNED_OUT_RE =
  /^(?:not logged in|not signed in|login required|unauthenticated)\.?$/imu;

const isEnoentError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

const isMissingCodexHomeDir = async (codexHome: string): Promise<boolean> => {
  try {
    await lstat(codexHome);
    return false;
  } catch (error) {
    return isEnoentError(error);
  }
};

const classifyLoginExit = async (
  r: Awaited<ReturnType<typeof exec>>,
  isOwn: boolean,
  codexHome: string,
  timeout: number
): Promise<CodexLoginProbe> => {
  if (r.timedOut) {
    return {
      detail: `codex login status timed out after ${timeout}ms`,
      kind: "timed_out",
      ok: false,
    };
  }
  if (r.code === 0) {
    return { ok: true };
  }
  const combined = `${r.stdout}\n${r.stderr}`.trim();
  const detail = `codex login status: ${combined.slice(-LOGIN_ERROR_CHARS) || r.code}`;
  if (r.code < 0 || r.killed !== null) {
    return {
      detail,
      isMissingBinary: MISSING_BINARY_RE.test(r.stderr),
      kind: "cli_error",
      ok: false,
    };
  }
  return SIGNED_OUT_RE.test(combined) ||
    (r.code === 1 && !isOwn && (await isMissingCodexHomeDir(codexHome)))
    ? { detail, kind: "signed_out", ok: false }
    : { detail, kind: "cli_error", ok: false };
};

const readVerifiedLoginStatus = async (
  program: string,
  isOwn: boolean,
  codexHome = CODEX_HOME,
  timeout = LOGIN_STATUS_TIMEOUT_MS
): Promise<CodexLoginProbe> => {
  const r = await exec([program, "login", "status"], {
    env: codexLoginEnvOf(isOwn, cliEnv(), codexHome),
    timeout,
  });
  return await classifyLoginExit(r, isOwn, codexHome, timeout);
};

const readinessOfLoginProbe = (probe: CodexLoginProbe): CodexReadiness => {
  if (probe.ok) {
    return { installed: true, signedIn: true, trusted: true, verified: true };
  }
  const isPresent = probe.isMissingBinary !== true;
  return {
    failure: probe.kind,
    installed: isPresent,
    message: probe.detail,
    signedIn: false,
    trusted: isPresent,
    verified: isPresent,
  };
};

const readinessOfBlock = (block: string | undefined): CodexReadiness =>
  block === undefined
    ? { installed: true, signedIn: true, trusted: true, verified: true }
    : {
        failure: "signed_out",
        installed: true,
        message: block,
        signedIn: false,
        trusted: true,
        verified: true,
      };

const readBundledCodexReadiness = async (
  binary: string,
  isOwn: boolean,
  readBlock: (
    program: string,
    isOwnFlag: boolean,
    codexHome?: string
  ) => Promise<string | undefined>,
  codexHome?: string
): Promise<CodexReadiness> => ({
  installed: await Bun.file(binary).exists(),
  signedIn: (await readBlock(binary, isOwn, codexHome)) === undefined,
});

const defaultReadBlock = (
  program: string,
  isOwn: boolean,
  codexHome?: string
): Promise<string | undefined> =>
  readCodexBlock(program, isOwn, LOGIN_STATUS_TIMEOUT_MS, codexHome);

const readinessOfVerificationFailure = (
  report: CodexVerificationReport
): CodexReadiness => {
  const kind = report.failure ?? "unsupported_cli";
  const isMissing =
    kind === "cli_error" && MISSING_BINARY_RE.test(report.detail);
  return {
    failure: kind,
    installed: !isMissing,
    message: verificationFailureMessage(kind, report.detail, ""),
    signedIn: false,
    trusted: !isMissing,
    verified: false,
  };
};

const readLocalLoginReadiness = async (
  stagedPath: string,
  deps: VerifiedCodexDeps & { isOwn?: boolean }
): Promise<CodexReadiness> => {
  const isOwn = deps.isOwn ?? false;
  if (deps.readBlock !== undefined) {
    return readinessOfBlock(
      await deps.readBlock(stagedPath, isOwn, deps.codexHome)
    );
  }
  return readinessOfLoginProbe(
    await readVerifiedLoginStatus(
      stagedPath,
      isOwn,
      deps.codexHome,
      deps.loginTimeoutMs
    )
  );
};

/**
 * Computes end-to-end typed Codex readiness distinguishing missing install, untrusted signature,
 * unsupported build, staging/execution error, timeout, and missing login (D03). When `deps.binary`
 * is given (bundled mode), preserves existing installed + login status checks without running local discovery.
 */
const readCodexReadiness = async (
  deps: VerifiedCodexDeps & { isOwn?: boolean; model?: string } = {}
): Promise<CodexReadiness> => {
  if (deps.binary !== undefined) {
    return await readBundledCodexReadiness(
      deps.binary,
      deps.isOwn ?? false,
      deps.readBlock ?? defaultReadBlock,
      deps.codexHome
    );
  }
  const resolved = await (deps.resolveBinary ?? resolveManagedCodex)();
  if (!resolved.ok) {
    return {
      failure: resolved.kind,
      installed: resolved.kind !== "missing_cli",
      message: resolved.message,
      signedIn: false,
      trusted: false,
      verified: false,
    };
  }
  const report = await (
    deps.verifyBinary ??
    ((
      binary: StagedCodexBinary,
      model: string
    ): Promise<CodexVerificationReport> =>
      verifyCodexBinary(binary, { callerMode: "memory", model }))
  )(resolved.binary, deps.model ?? managedModelOf());
  return report.ok
    ? await readLocalLoginReadiness(resolved.binary.stagedPath, deps)
    : readinessOfVerificationFailure(report);
};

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

interface SignInCodexDeps {
  mode?: "setup" | "link";
  onLinked?: () => void;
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
): Promise<boolean> => {
  if (isSignalAborted(signal)) {
    return false;
  }
  const env = codexLoginEnvOf(isOwn, cliEnv(), codexHome);
  const status = await runExec([cli, "login", "status"], {
    env,
    group: true,
    signal,
    timeout: SIGN_IN_STATUS_TIMEOUT_MS,
  });
  if (isSignalAborted(signal) || status.timedOut) {
    return false;
  }
  if (status.code === 0) {
    return true;
  }
  beforeLogin?.();
  return (
    (
      await runExec([cli, "login"], {
        env,
        group: true,
        signal,
        timeout: SIGN_IN_FLOW_TIMEOUT_MS,
      })
    ).code === 0
  );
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

/** Setup checks each distinct login. Codex opens the browser itself. No login output is forwarded. */
export const signInCodex: (deps?: SignInCodexDeps) => Promise<0 | 1> = async (
  deps: SignInCodexDeps = {}
): Promise<0 | 1> =>
  await duringCodexUse(CODEX_COMPONENT_ROOT, () => loginWithCodex(deps));
const loginWithCodex = async (deps: SignInCodexDeps): Promise<0 | 1> => {
  if (isSignalAborted(deps.signal)) {
    return 1;
  }
  const codexHome = deps.codexHome ?? CODEX_HOME;
  const runExec = deps.runExec ?? exec;
  const isOwn = deps.isOwn ?? isOwnLife();
  const clis = await resolveSignInClis(deps.resolveBinary);
  if (clis === undefined || isSignalAborted(deps.signal)) {
    return 1;
  }
  const root = deps.mac?.root ?? MACHINE_DIR;
  const eligible =
    deps.mac !== undefined || (isMac && isOwn && codexHome === CODEX_HOME);
  if (!eligible && deps.mode) return 1;
  const linked = linkedCodexHome(root, eligible);
  const wantsLink =
    deps.mode === "link" ||
    (deps.mode === "setup" &&
      !hasPriorCodexHome(root, deps.mac?.personal ?? HOME));
  await mkdir(codexHome, { mode: PRIVATE_HOME_MODE, recursive: true });
  if (eligible) checkCodexHome(codexHome);
  if (linked !== undefined || wantsLink) {
    if (codexHome !== join(root, "codex")) return 1;
    if (
      !(await isCodexHomeSignedIn(
        clis.memoryCli,
        false,
        codexHome,
        runExec,
        deps.signal
      )) ||
      isSignalAborted(deps.signal)
    )
      return 1;
    // A CLI can be signed in with an API key. Only link a confirmed ChatGPT subscription login.
    const check = await runExec([clis.memoryCli, "login", "status"], {
      env: codexLoginEnvOf(false, cliEnv(), codexHome),
      group: true,
      signal: deps.signal,
      timeout: SIGN_IN_STATUS_TIMEOUT_MS,
    });
    if (
      check.code !== 0 ||
      check.timedOut ||
      isSignalAborted(deps.signal) ||
      ![check.stdout, check.stderr].some(
        (text) => text?.trim() === "Logged in using ChatGPT"
      )
    )
      return 1;
    checkCodexHome(codexHome);
    if (linked === undefined) linkCodexHome(root);
    deps.onLinked?.();
    return 0;
  }
  return (await isCodexHomeSignedIn(
    clis.agentCli,
    isOwn,
    codexHome,
    runExec,
    deps.signal
  )) &&
    (await isCodexHomeSignedIn(
      clis.memoryCli,
      false,
      codexHome,
      runExec,
      deps.signal,
      isOwn ? deps.onSecondSignIn : undefined
    ))
    ? 0
    : 1;
};

// ponytail: Sol's 272k context is a guess, read it if codex runs Life.
export const codex: Provider = {
  ask: askCodex,
  check: async () => await readCodexReadiness(),
  basis: "estimatedListPriceCost",
  callsAtOnce: CLI_CALLS_AT_ONCE,
  contextTokens: 272_000,
  effort: CODEX_EFFORT,
  host: "chatgpt.com",
  integration: {
    privacy:
      "What Life reads goes to OpenAI through your ChatGPT subscription, by the Codex app on this computer.",
    requirements: [
      { kind: "install", what: "codex" },
      { kind: "sign_in", with: "codex" },
    ],
    value: AI_VALUE,
  },
  keys: [],
  label: "Codex",
  get models(): Record<Tier, string> {
    const model = managedModelOf();
    return model === SOL.main
      ? SOL
      : { deep: model, fast: model, instant: model, judge: model, main: model };
  },
  quota: codexQuota,
};

export { askCodexWith, codexQuotaWith, readCodexReadiness };

const modelList = z.object({
  result: z.object({
    data: z.array(
      z.object({
        model: z.string(),
        hidden: z.boolean(),
        inputModalities: z.array(z.string()),
        supportedReasoningEfforts: z.array(
          z.object({ reasoningEffort: z.string() })
        ),
      })
    ),
    nextCursor: z.string().nullish(),
  }),
});
const MAX_MODEL_PAGES = 10;
export const readListedModels = async (
  read: (cursor?: string) => Promise<string>,
  seen: string[] = []
): Promise<string[]> => {
  const { data, nextCursor } = modelList.parse(
    JSON.parse(await read(seen.at(-1)))
  ).result;
  const names = data
    .filter(
      (row) =>
        !row.hidden &&
        ["text", "image"].every((kind) => row.inputModalities.includes(kind)) &&
        Object.values(CODEX_EFFORT).every((level) =>
          row.supportedReasoningEfforts.some((e) => e.reasoningEffort === level)
        )
    )
    .map((row) => row.model);
  if (typeof nextCursor !== "string") {
    return names;
  }
  if (seen.includes(nextCursor) || seen.length >= MAX_MODEL_PAGES) {
    throw new Error("Incomplete Codex model list.");
  }
  return names.concat(await readListedModels(read, [...seen, nextCursor]));
};
export const listManagedCodexModels = async (): Promise<string[]> =>
  await duringCodexUse(CODEX_COMPONENT_ROOT, readChoices);
const readChoices = async (): Promise<string[]> => {
  const resolved = await resolveManagedCodex();
  if (!resolved.ok) {
    throw new Error(resolved.message);
  }
  const { binary } = resolved;
  await requireModelLogin(binary);
  const listed = await readListedModels((cursor) =>
    readModelList(binary, cursor)
  );
  const candidates = await supportedCodexModels(binary.stagedPath, listed);
  return await probeModels(binary, candidates);
};
const probeModels = async (
  binary: StagedCodexBinary,
  models: string[],
  choices: string[] = []
): Promise<string[]> => {
  const [model, ...rest] = models;
  if (model === undefined) {
    return choices;
  }
  if ((await verifyCodexBinary(binary, { callerMode: "memory", model })).ok) {
    choices.push(model);
  }
  return await probeModels(binary, rest, choices);
};
export const selectManagedCodexModel = async (model: string): Promise<void> =>
  await chooseCodexModel(model, listManagedCodexModels);
const requireModelLogin = async (binary: StagedCodexBinary): Promise<void> => {
  const status = await exec([binary.stagedPath, "login", "status"], {
    env: codexLoginEnvOf(false),
    timeout: LOGIN_STATUS_TIMEOUT_MS,
  });
  if (status.code !== 0) {
    throw new Error("Sign in to Codex to refresh models.");
  }
};
const readModelList = async (
  binary: StagedCodexBinary,
  cursor?: string
): Promise<string> => {
  const line = await firstLine(
    [binary.stagedPath, "app-server"],
    serverRead("model/list", cursor),
    (l) => JSON.parse(l).id === 2,
    { env: codexLoginEnvOf(false), timeout: 15_000 }
  );
  if (line === undefined) {
    throw new Error("Could not refresh Codex models. Retry when online.");
  }
  return line;
};
