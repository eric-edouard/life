import { lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

import { DAY, realTime } from "../../../core/clock";
import { isThere, readJson, writeJson } from "../../../core/files";
import { sha256Of } from "../../../core/hash";
import { oneAtATimeAcross } from "../../../core/lock";
import { isMac, MACHINE_DIR, WINDOWS } from "../../../core/platform";
import { exec } from "../../../core/proc";
import type { CodexResolveResult, StagedCodexBinary } from "./codex-binary";
import { codexHostName, hostPlatform } from "./codex-binary";
import { supportedCodexModels } from "./codex-catalog";
import {
  inStage,
  stageError,
  stageRejectionError,
} from "./codex-component-stage";
import {
  codexVersion,
  downloadCodex,
  latestCodexVersion,
} from "./codex-package";
import { readPublishedCodex, stageAndVerifyCodexBinary } from "./codex-trust";
import {
  CodexBusyError,
  isCodexBusyError,
  whileCodexIsIdle,
} from "./codex-use";
import { verifyCodexBinary } from "./codex-verify";
import {
  renameCodexFile,
  requirePrivateStage,
  runWindowsCheck,
} from "./codex-windows-stage";

const CODEX_COMPONENT_ROOT = join(MACHINE_DIR, "codex-component");
const SHA = /^[a-f0-9]{64}$/u;
const release = z.object({
  version: codexVersion,
  sha256: z.string().regex(SHA),
  hostSha256: z.string().regex(SHA).optional(),
});
const manifest = z.object({
  active: release,
  previous: release.optional(),
  checkedAt: z.number().optional(),
  blocked: codexVersion.optional(),
  model: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,120}$/u)
    .optional(),
});
type Manifest = z.infer<typeof manifest>;
const statePath = (root: string): string => join(root, "active.json");
const versions = (root: string): string => join(root, "versions");
const readState = (root: string): Manifest | undefined =>
  manifest.safeParse(readJson(statePath(root))).data;
const managedModelOf = (root = CODEX_COMPONENT_ROOT): string =>
  readState(root)?.model ??
  manifest.shape.model.safeParse(readJson(join(root, "removed.json"))).data ??
  "gpt-6.1-sol";

const resolveManagedCodex = async (
  root = CODEX_COMPONENT_ROOT
): Promise<CodexResolveResult> => {
  const state = readState(root);
  if (!(state || isThere(statePath(root)))) {
    return {
      ok: false,
      kind: "missing_cli",
      message: "Install Codex in Life settings.",
      rejections: [],
    };
  }
  if (state) {
    try {
      await checkDirectory(root);
      const binary = await readPublishedCodex(
        versions(root),
        state.active.sha256,
        state.active.hostSha256
      );
      const selected = readState(root)?.active;
      if (
        selected?.sha256 === state.active.sha256 &&
        selected.hostSha256 === state.active.hostSha256
      ) {
        return { ok: true, binary, rejections: [] };
      }
    } catch {
      // A changed executable or folder must never fall through to PATH.
    }
  }
  return {
    ok: false,
    kind: "untrusted_cli",
    message: "Life could not verify Codex. Reinstall it in settings.",
    rejections: [],
  };
};

const requireIdle = async (root: string): Promise<void> => {
  const result = WINDOWS
    ? await runWindowsCheck(
        '$ErrorActionPreference="Stop"; $busy=Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($env:LIFE_VERIFY_PATH,[StringComparison]::OrdinalIgnoreCase) }; if ($busy) {exit 2}; "idle"',
        versions(root),
        exec
      )
    : await exec(["/bin/ps", "-axww", "-o", "comm="]);
  if (result.timedOut === true) {
    throw stageError("idle", "timeout", "Codex idle check timed out.");
  }
  if (
    result.code !== 0 ||
    (WINDOWS
      ? result.stdout.trim() !== "idle"
      : result.stdout.includes(`${versions(root)}/`))
  ) {
    throw new CodexBusyError(
      "Codex is busy. Finish current sessions and retry."
    );
  }
};

const preflight = async (
  binary: StagedCodexBinary,
  { version, model, folder }: { version: string; model: string; folder: string }
): Promise<void> => {
  await inStage("version", () => checkVersion(binary, folder, version));
  await inStage("catalog", async () => {
    if (
      !(await supportedCodexModels(binary.stagedPath, [model])).includes(model)
    ) {
      throw stageError(
        "catalog",
        "catalog",
        `This Codex version cannot use the selected model ${model}.`
      );
    }
  });
  await inStage("isolation", async () => {
    const memory = await verifyCodexBinary(binary, {
      callerMode: "memory",
      model,
    });
    if (!memory.ok) {
      throw stageError(
        "isolation",
        memory.failure === "timed_out" ? "timeout" : "isolation",
        `Codex failed the memory isolation check for ${model}.`
      );
    }
    if (isMac) {
      const voice = await verifyCodexBinary(binary, {
        callerMode: "voice",
        model: "gpt-6.1-sol",
      });
      if (!voice.ok) {
        throw stageError(
          "isolation",
          voice.failure === "timed_out" ? "timeout" : "isolation",
          "Codex failed the voice isolation check."
        );
      }
    }
  });
};

const PRIVATE_MODE = 0o700;
const checkDirectory = async (dir: string): Promise<void> => {
  if (WINDOWS) {
    await requirePrivateStage(dir);
    return;
  }
  const info = await lstat(dir);
  const permissions = 0o1000;
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode % permissions !== PRIVATE_MODE
  ) {
    throw new Error("Unsafe Codex component directory.");
  }
};
const locked = async <T>(root: string, run: () => Promise<T>): Promise<T> => {
  const acquire = await inStage("lock", async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await checkDirectory(root);
    return oneAtATimeAcross(join(root, "install.lock"));
  });
  return await acquire(run);
};
const discard = async (path: string): Promise<void> =>
  await rm(path, { recursive: true, force: true });
const prune = async (dir: string, state: Manifest): Promise<void> => {
  if (!isThere(dir)) {
    return;
  }
  await checkDirectory(dir);
  const names = await readdir(dir);
  await Promise.all(
    names
      .filter(
        (name) =>
          SHA.test(name) &&
          name !== state.active.sha256 &&
          name !== state.previous?.sha256
      )
      .map((name) => discard(join(dir, name)))
  );
};
const shouldCheckDaily = (root: string, state?: Manifest): boolean => {
  const now = realTime();
  if (!state || now - (state.checkedAt ?? 0) < DAY) {
    return false;
  }
  writeJson(statePath(root), { ...state, checkedAt: now });
  return true;
};
const clearDownloads = async (root: string): Promise<void> => {
  const names = await readdir(root);
  await Promise.all(
    names
      .filter((name) => name.startsWith(".download-"))
      .map((name) => discard(join(root, name)))
  );
};
interface InstallOptions {
  check?: typeof preflight;
  confirm?: typeof readPublishedCodex;
  download?: (folder: string, version: string) => Promise<string>;
  idle?: typeof requireIdle;
  latest?: () => Promise<string>;
  resolve?: typeof resolveManagedCodex;
  root?: string;
  stage?: typeof stageManagedPair;
}
// A Life update can add a required companion to an already selected release.
// Recheck under the install lock so a concurrent removal or update wins.
const repairMissingHost = async (
  root: string,
  options: InstallOptions
): Promise<string> => {
  const selected = readState(root)?.active;
  if (
    !selected ||
    (typeof selected.hostSha256 === "string" && selected.hostSha256 !== "")
  ) {
    return selected?.version ?? "";
  }
  return await locked(root, async () => {
    const state = readState(root);
    if (
      !state ||
      (typeof state.active.hostSha256 === "string" &&
        state.active.hostSha256 !== "")
    ) {
      return state?.active.version ?? "";
    }
    const current = await (options.resolve ?? resolveManagedCodex)(root);
    return await activate({
      root,
      version: state.active.version,
      current,
      state,
      options,
    });
  });
};

const installCodex = async (
  mode: "install" | "update" | "daily" | "startup",
  options: InstallOptions = {}
): Promise<string> => {
  const root = options.root ?? CODEX_COMPONENT_ROOT;
  if (mode === "startup") {
    return await repairMissingHost(root, options);
  }
  if (mode === "daily" && !readState(root)) {
    return "";
  }
  return await locked(root, async () => {
    const state = readState(root);
    if (mode === "daily" && !shouldCheckDaily(root, state)) {
      return state?.active.version ?? "";
    }
    const current = await (options.resolve ?? resolveManagedCodex)(root);
    if (mode === "install" && current.ok && state) {
      return state.active.version;
    }
    const version = await inStage("latest", async () => {
      const nextVersion = codexVersion.parse(
        await (options.latest ?? latestCodexVersion)()
      );
      if (
        state &&
        shouldKeep(state, nextVersion, current.ok, mode === "daily")
      ) {
        return "";
      }
      return nextVersion;
    });
    if (version === "") {
      return state?.active.version ?? "";
    }
    try {
      return await activate({ root, version, current, state, options });
    } catch (error) {
      // A busy session defers a daily upgrade without suppressing retries for 24h.
      if (mode === "daily" && state && isCodexBusyError(error)) {
        writeJson(statePath(root), state);
      }
      throw error;
    }
  });
};
const shouldKeep = (
  state: Manifest,
  version: string,
  isVerified: boolean,
  isDaily: boolean
): boolean => {
  const comparison = Bun.semver.order(version, state.active.version);
  if (comparison < 0) {
    throw new Error("Refusing an older Codex download.");
  }
  return (
    (comparison === 0 && isVerified) || (isDaily && state.blocked === version)
  );
};
interface Upgrade {
  current: CodexResolveResult;
  options: InstallOptions;
  root: string;
  state?: Manifest;
  version: string;
}
type ManagedPair = StagedCodexBinary & { hostSha256: string };

// Preflight the exact pair in a private download directory. Never replace a live file during staging.
const stageManagedPair = async (
  source: string,
  folder: string
): Promise<ManagedPair> => {
  const stage = await stageAndVerifyCodexBinary(source, {
    stagingRoot: folder,
  });
  if (!stage.ok) {
    throw stageRejectionError(stage.rejection);
  }
  const host = codexHostName(hostPlatform());
  const path = join(folder, host);
  const hostSha256 = await sha256Of(path);
  const digest = stage.binary.identity.sha256;
  await renameCodexFile(path, join(folder, digest, host));
  const binary = await readPublishedCodex(folder, digest, hostSha256);
  return { ...binary, hostSha256 };
};

const checkCandidate = async (
  upgrade: Upgrade,
  folder: string
): Promise<ManagedPair> => {
  const { state, version, options, root } = upgrade;
  const source = await inStage("download", () =>
    (options.download ?? downloadCodex)(folder, version)
  );
  const binary = await inStage("stage", () =>
    (options.stage ?? stageManagedPair)(source, folder)
  );
  try {
    await inStage("preflight", () =>
      (options.check ?? preflight)(binary, {
        version,
        model: managedModelOf(root),
        folder,
      })
    );
  } catch (error) {
    if (state) {
      writeJson(statePath(root), {
        ...state,
        blocked: version,
        checkedAt: realTime(),
      });
    }
    throw error;
  }
  return binary;
};
// Re-open through the same trust check a consumer uses. The switch gate still
// excludes readers, so a failed publication has never opened a real login home.
const confirmSelection = async (
  { root, options, state, version, current }: Upgrade,
  next: Manifest
): Promise<void> => {
  const confirm = options.confirm ?? readPublishedCodex;
  writeJson(statePath(root), next);
  try {
    await confirm(versions(root), next.active.sha256, next.active.hostSha256);
  } catch (error) {
    if (state && current.ok) {
      try {
        await confirm(
          versions(root),
          state.active.sha256,
          state.active.hostSha256
        );
        writeJson(statePath(root), {
          ...state,
          blocked: version,
          checkedAt: realTime(),
        });
      } catch {
        writeJson(statePath(root), state);
      }
    } else if (state) {
      writeJson(statePath(root), state);
    } else {
      await rm(statePath(root), { force: true });
    }
    throw error;
  }
};
const publishSelection = async (
  upgrade: Upgrade,
  binary: ManagedPair
): Promise<string> => {
  const { root, state, options, current, version } = upgrade;
  const next: Manifest = {
    active: {
      version,
      sha256: binary.identity.sha256,
      hostSha256: binary.hostSha256,
    },
    checkedAt: realTime(),
    model: managedModelOf(root),
    previous: current.ok ? state?.active : state?.previous,
  };
  await inStage("idle", () =>
    whileCodexIsIdle(root, async () => {
      if (state) {
        await inStage("idle", () => (options.idle ?? requireIdle)(root));
      }
      const { dir, candidate, replaced, hadDirectory } = await inStage(
        "publish",
        async () => {
          const target = versions(root);
          await mkdir(target, { mode: PRIVATE_MODE, recursive: true });
          await checkDirectory(target);
          const dest = join(target, next.active.sha256);
          const sourceDir = dirname(binary.stagedPath);
          if (current.ok && state?.active.sha256 === next.active.sha256) {
            throw new Error("Codex update reused the active executable.");
          }
          const backup = join(dirname(sourceDir), "replaced");
          const existed = isThere(dest);
          if (existed) {
            await renameCodexFile(dest, backup);
          }
          return {
            candidate: sourceDir,
            dir: dest,
            hadDirectory: existed,
            replaced: backup,
          };
        }
      );
      try {
        await inStage("publish", () => renameCodexFile(candidate, dir));
        await inStage("confirm", () => confirmSelection(upgrade, next));
      } catch (error) {
        if (isThere(dir)) {
          await renameCodexFile(dir, candidate);
        }
        if (hadDirectory) {
          await renameCodexFile(replaced, dir);
        }
        throw error;
      }
    })
  );
  await inStage("prune", async () => {
    await Promise.all([
      prune(versions(root), next),
      prune(join(root, "voice"), next),
    ]);
  });
  return version;
};
const activate = async (upgrade: Upgrade): Promise<string> => {
  const { root } = upgrade;
  const folder = await inStage("prepare", async () => {
    await clearDownloads(root);
    return await mkdtemp(join(root, ".download-"));
  });
  try {
    const binary = await checkCandidate(upgrade, folder);
    return await publishSelection(upgrade, binary);
  } finally {
    await discard(folder);
  }
};

const ensureManagedCodex = async (): Promise<string> => {
  await installCodex("install");
  const resolved = await resolveManagedCodex();
  if (!resolved.ok) {
    throw new Error(resolved.message);
  }
  return resolved.binary.stagedPath;
};
const updateManagedCodex = async (): Promise<string> =>
  await installCodex("update");
const removeManagedCodex = async (root = CODEX_COMPONENT_ROOT): Promise<void> =>
  await locked(root, async () => {
    await whileCodexIsIdle(root, async () => {
      await requireIdle(root);
      writeJson(join(root, "removed.json"), managedModelOf(root));
      await rm(statePath(root), { force: true });
    });
    await clearDownloads(root);
    await discard(versions(root));
    await discard(join(root, "voice"));
  });
const chooseCodexModel = async (
  model: string,
  verify: () => Promise<string[]>
): Promise<void> =>
  await locked(CODEX_COMPONENT_ROOT, async () => {
    const state = readState(CODEX_COMPONENT_ROOT);
    if (!(state && (await verify()).includes(model))) {
      throw new Error(
        "This Codex model is unavailable. Refresh models and retry."
      );
    }
    writeJson(
      statePath(CODEX_COMPONENT_ROOT),
      manifest.parse({ ...state, model })
    );
  });

const checkVersion = async (
  binary: StagedCodexBinary,
  folder: string,
  version: string
): Promise<void> => {
  const result = await exec([binary.stagedPath, "--version"], {
    cwd: folder,
    env: Object.fromEntries([
      ["HOME", folder],
      ["CODEX_HOME", folder],
    ]),
    timeout: 10_000,
  });
  if (result.timedOut) {
    throw stageError("version", "timeout", "Codex version check timed out.");
  }
  if (result.code !== 0 || result.stdout.trim() !== `codex-cli ${version}`) {
    throw stageError("version", "version", "Unexpected Codex version.");
  }
};

export {
  CODEX_COMPONENT_ROOT,
  chooseCodexModel,
  ensureManagedCodex,
  installCodex,
  managedModelOf,
  removeManagedCodex,
  resolveManagedCodex,
  updateManagedCodex,
};
