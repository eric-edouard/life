import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

import { forgetCached } from "../../core/cached";
import { clock, MIN } from "../../core/clock";
import { onceReleased, readJson, writeJson } from "../../core/files";
import { checkHostTakeover } from "../../core/host-lease";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  bundledBridge,
  isMoveSuppressedOnDisk,
  isOwnLife,
  USER_PORT_OFFSET,
} from "../../core/platform";
import {
  abortError,
  execOk,
  isAbortError,
  throwIfAborted,
  untilAnswers,
} from "../../core/proc";
import { notDone } from "../../core/refused";
import { SECRETS } from "../../core/secret";
import { setSettings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { forgetSignIn } from "../health/networks-to-sign-in";
import { recordOwnerChange } from "../health/owner-changes";
import { hostPlatform } from "../platform/host-platform";
import { nonHostRole } from "../platform/host-role";
import { configPath, needsAppKeys, pendingAppKeys } from "./app-keys";
import { forgetBridgeChecks, markBridgeLinkedStamp } from "./bridge-check";
import { ensureOwnerHomeserverToken } from "./bridge-homeserver-token";
import { bridgeProgram, HOMESERVER_PYTHON } from "./bridge-programs";
import {
  bridgeConfigOf,
  BRIDGES_JOB,
  doublePuppetTokenOf,
  generateHardenedHomeserverConfig,
  hasCompleteBridgeSetup,
  HOMESERVER_YAML,
  homeserverInstallStepsOf,
  isAdded,
  isHomeserverInstalled,
  liftUploadLimit,
  PORT,
  registrationsOf,
  runInstallStep,
  setRegistration,
  SYNAPSE_DIR,
  withKeys,
  writeBridgeConfig,
  writeYaml,
} from "./bridges-config";
import type { PortalJoins } from "./portal-joins";
import { doublePuppetedOf, readPortalJoins } from "./portal-joins";

export {
  bridgeConfigOf,
  BRIDGES_JOB,
  doublePuppetTokenOf,
  generateHardenedHomeserverConfig,
  hasBridgeFiles,
  hasCompleteBridgeSetup,
  HOMESERVER_YAML,
  homeserverInstallStepsOf,
  isAdded,
  isHomeserverInstalled,
  liftUploadLimit,
  RUN_BRIDGES,
  runInstallStep,
  withKeys,
  writeBridgeConfig,
} from "./bridges-config";

const {
  BRIDGES,
  hasStates,
  HOMESERVER_URL,
  OWNER,
  readLogins,
  readOwnerAccount,
  readYaml,
  SERVER,
} = matrixService;

const { isUnloaded, keepRunning, refuseJobChange, stopRunning } =
  hostPlatform.launchd;

// `bun life bridge [status]|add|link|remove [network]` (docs/use/bridges.md): the one way to set up and remove a bridge;
// linked by it or by the Mac app's local sign-in (`host/bridges/network-sign-in.ts`), both through the network's `loginFlow`. A network is added when its folder holds its config (`MACHINE_DIR/bridges/<network>`). The homeserver and each
// bridge run in one job the Mac keeps running (`host/processes/launchd.ts`, `RUN_BRIDGES`), outside Life.app: the homeserver holds
// deleted messages until the archive copies them, so it keeps running when Life is closed. On Windows the supervisor
// keeps them running through `life bridge run` (`run-bridges.ts`), and they stop with Life.

export const inBridgeTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "bridges.lock")
);

/** Live progress stages emitted while setting up the homeserver and a messaging bridge. */
export type BridgeStage =
  | "installing_python"
  | "installing_server"
  | "configuring"
  | "starting_server"
  | "waiting_bridge";

/** Optional hooks and cancellation signal for `ensureBridgeAdded` and `saveAppKeys`. */
export interface EnsureBridgeOptions {
  deps?: {
    addHomeserver?: (options: {
      onStage?: (stage: BridgeStage) => void;
      signal?: AbortSignal;
    }) => Promise<void>;
    bundledBridge?: (name: string) => string | undefined;
    ensureRegistration?: (
      n: Network,
      bin: string,
      dir: string,
      signal?: AbortSignal
    ) => Promise<void>;
    isAdded?: (n: Network) => boolean;
    needsAppKeys?: (n: Network) => Promise<boolean>;
    readLogins?: (name: string, signal?: AbortSignal) => Promise<unknown>;
    restartBridges?: (signal?: AbortSignal) => Promise<void>;
    syncBundledBridge?: (built: string, bin: string) => boolean;
    writeConfig?: (
      n: Network,
      bin: string,
      dir: string,
      signal?: AbortSignal
    ) => Promise<void>;
  };
  onStage?: (stage: BridgeStage) => void;
  signal?: AbortSignal;
}

/** Waits for the homeserver. An answer it would never give is another program's on its port: said so, never taken for it. */
export async function untilHomeserverAnswers(
  signal?: AbortSignal,
  { ms, url = HOMESERVER_URL }: { ms?: number; url?: string } = {}
): Promise<void> {
  const port = { isTaken: false };
  try {
    await untilAnswers(
      async () => {
        const { ok } = await fetch(`${url}/_matrix/client/versions`, {
          signal,
        });
        port.isTaken = !ok;
        return ok || undefined;
      },
      "the homeserver",
      ms,
      undefined,
      signal
    );
  } catch (error) {
    if (port.isTaken && !isAbortError(error)) {
      throw notDone(
        `another program on your computer uses port ${PORT}, which Life's messaging needs. Close that program and try again.`
      );
    }
    throw error;
  }
}

/** (Re)starts the one job, so it runs what is added now, and waits for the homeserver. */
export async function restartBridges(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  await keepRunning("bridges", BRIDGES, BRIDGES_JOB, signal);
  await untilHomeserverAnswers(signal);
}

/** How long a stop waits for another process's change of the bridges. */
const STOP_WAIT = 5 * MIN;

/** Stops the macOS bridges launchd job (`com.ericedouard.life.bridges`); no-op on Windows where the supervisor stops it. */
export async function stopBridges(): Promise<void> {
  // In turn: a stop during another process's restart would leave them running.
  await inBridgeTurn(
    () => stopRunning("bridges"),
    AbortSignal.timeout(STOP_WAIT)
  );
}

/** Whether this Mac is the one whose bridges run now: never one parked, moving, taken over or a helper of another. */
const isBridgeHost = (): boolean =>
  isOwnLife() &&
  !isMoveSuppressedOnDisk() &&
  nonHostRole() === undefined &&
  !checkHostTakeover().stopped;

/**
 * Starts the bridges again when launchd no longer has their job, whoever took it away: launchd restarts a program that
 * stops, never a job unloaded. Only launchd's own "not there" counts, and everything is looked at again in turn, so a
 * restart, a stop or a move under way is never undone. Returns whether it started them.
 */
export async function bringBackBridges({
  inTurn = inBridgeTurn,
  isHost = isBridgeHost,
  isServed = () => existsSync(HOMESERVER_YAML),
  isStopped = () => isUnloaded("bridges"),
  restart = restartBridges,
}: {
  inTurn?: (run: () => Promise<boolean>) => Promise<boolean>;
  isHost?: () => boolean;
  isServed?: () => boolean;
  isStopped?: () => Promise<boolean>;
  restart?: () => Promise<void>;
} = {}): Promise<boolean> {
  if (!(isServed() && (await isStopped()))) {
    return false;
  }
  return await inTurn(async () => {
    if (!(isServed() && isHost() && (await isStopped()) && isHost())) {
      return false;
    }
    await restart();
    log("run.error", {
      error: "launchd had lost the bridges' job: started again",
      step: "watch.bridges",
    });
    forgetBridgeChecks();
    return true;
  });
}

/** The networks double puppeting was on for when the bridges last started; `null` while unknown (`givingDoublePuppet`). */
const DOUBLE_PUPPET_APPLIED = join(BRIDGES, "double-puppet-applied.json");

/** What the bridges were last given. Never recorded yet: unknown if the homeserver lists the registration, else nothing. */
export const doublePuppetGiven = (
  path = DOUBLE_PUPPET_APPLIED,
  isListed = () =>
    registrationsOf(readYaml(HOMESERVER_YAML)).includes(SECRETS.doublePuppet)
): unknown => {
  const given = readJson<unknown>(path);
  return given === undefined && !isListed() ? [] : (given ?? null);
};

/** `give` with `networks` recorded only once it is done: one that stops partway leaves "unknown", so a later off is never missed. */
export async function givingDoublePuppet(
  networks: SourceName[],
  give: () => Promise<void>,
  path = DOUBLE_PUPPET_APPLIED
): Promise<void> {
  if (!Bun.deepEquals(readJson(path), networks)) {
    writeJson(path, null);
  }
  await give();
  writeJson(path, networks);
}

/** How long a heal that failed waits before the same is tried again: each restarts the bridges. */
const APPLY_AGAIN_AFTER = 5 * MIN;
let failedApply: { at: number; wanted: SourceName[] } | undefined;

/**
 * Gives the bridges a portal joins gate changed by hand since they last started (`--fail`, `--pass`, `double-puppet`):
 * a checkout's command records it and may not restart them. Returns whether it healed them.
 */
export async function applyPortalJoins({
  gate = readPortalJoins,
  given = doublePuppetGiven,
  heal = healBridges,
  isHost = isBridgeHost,
  isServed = () => existsSync(HOMESERVER_YAML),
  now = () => clock().getTime(),
}: {
  gate?: () => PortalJoins;
  given?: () => unknown;
  heal?: (isWanted: () => boolean) => Promise<void>;
  isHost?: () => boolean;
  isServed?: () => boolean;
  now?: () => number;
} = {}): Promise<boolean> {
  const wanted = doublePuppetedOf(gate());
  const isOwed = () =>
    isHost() && !Bun.deepEquals(given(), doublePuppetedOf(gate()));
  const isTooSoon =
    failedApply !== undefined &&
    now() < failedApply.at + APPLY_AGAIN_AFTER &&
    Bun.deepEquals(failedApply.wanted, wanted);
  if (!isServed() || isTooSoon || !isOwed()) {
    return false;
  }
  failedApply = { at: now(), wanted };
  // Looked at again in turn: another heal may have given it to them meanwhile.
  await heal(isOwed);
  failedApply = undefined;
  return true;
}

/**
 * Puts `built` at `bin` atomically when `bin` is missing or its bytes differ: a running bridge keeps its old file until
 * the job restarts it. Returns whether `bin` was updated.
 */
export function syncBundledBridge(built: string, bin: string): boolean {
  if (
    existsSync(bin) &&
    statSync(bin).size === statSync(built).size &&
    readFileSync(bin).equals(readFileSync(built))
  ) {
    return false;
  }
  copyFileSync(built, `${bin}.new`);
  renameSync(`${bin}.new`, bin);
  return true;
}

/**
 * `syncBundledBridge` while the bridge may run. Windows refuses to replace a running program, so there it only fills in a
 * missing one: the runner puts a newer one in place before it starts any (`run-bridges.ts`).
 */
export const placeBridge = (
  built: string,
  bin: string,
  { canReplaceRunning } = hostPlatform.bridgeFiles
): boolean =>
  !canReplaceRunning && existsSync(bin) ? false : syncBundledBridge(built, bin);

/**
 * The daily heal, when the homeserver is set up: each added bridge updated from the app's bundled binary when it differs,
 * its config made what Life keeps (`bridgeConfigOf`), the one job restarted, then each added bridge answering with its
 * logins' states (`hasStates`). A restart makes each bridge check its login
 * anew, so one that hung while saying CONNECTED (LINE, 5 Nov 2026) is running again or shows why not on the status
 * snapshot.
 */
export async function healBridges(isWanted = () => true): Promise<void> {
  if (!existsSync(HOMESERVER_YAML)) {
    return;
  }
  refuseJobChange();
  await inBridgeTurn(async () => {
    if (!isWanted()) {
      return;
    }
    liftUploadLimit();
    const gate = readPortalJoins();
    await givingDoublePuppet(doublePuppetedOf(gate), async () => {
      const asToken = doublePuppetTokenOf(gate);
      for (const n of NETWORKS.filter(isAdded)) {
        const built = bundledBridge(n.name);
        if (built !== undefined && built !== "" && existsSync(built)) {
          placeBridge(built, bridgeProgram(n.name));
        }
        const config = readYaml(configPath(n));
        const kept = bridgeConfigOf(config, { asToken, gate, network: n.name });
        if (!Bun.deepEquals(config, kept)) {
          writeBridgeConfig(configPath(n), kept);
        }
      }
      await restartBridges();
    });
    await Promise.all(
      NETWORKS.filter(isAdded).map(
        async (n) =>
          !(await needsAppKeys(n)) &&
          (await untilAnswers(
            async () => hasStates(await readLogins(n.name)) || undefined,
            `the ${n.label} bridge`
          ))
      )
    );
    forgetBridgeChecks();
  });
}

/**
 * The homeserver, set up once and safe to run again after a half-done try: Synapse in its own venv, local only, kept
 * running; his account and its token (`SECRETS.matrix`, with its password, so a token can be had again).
 */
async function addHomeserver(
  options: {
    onStage?: (stage: BridgeStage) => void;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const { onStage, signal } = options;
  if (signal?.aborted === true) {
    throw abortError();
  }
  mkdirSync(SYNAPSE_DIR, { recursive: true });
  const hasVenv = existsSync(HOMESERVER_PYTHON);
  if (!hasVenv) {
    log("run.entered", { step: "bridge.homeserver" });
  }
  const install = homeserverInstallStepsOf(hasVenv);
  if (install.venv) {
    onStage?.("installing_python");
    await runInstallStep(install.venv, SYNAPSE_DIR, signal);
  }
  // Never downgrade an existing homeserver or change its store while adding another network.
  if (!(await isHomeserverInstalled())) {
    onStage?.("installing_server");
    await runInstallStep(install.pip, SYNAPSE_DIR, signal);
  }
  if (!existsSync(HOMESERVER_YAML)) {
    onStage?.("configuring");
    await generateHardenedHomeserverConfig(signal);
  }
  // The password is kept before his account is made, so a try that stops halfway logs in next time.
  const saved = readOwnerAccount();
  if (saved.token !== undefined && saved.token !== "") {
    return; // set up already: the caller restarts the job once its own change is made
  }
  onStage?.("starting_server");
  await restartBridges(signal);
  await ensureOwnerHomeserverToken(saved, {}, signal);
}

/**
 * Takes `n`'s bridge off: no longer listed nor added, then its programs restarted without it, and only then its folder
 * deleted, which Windows refuses while the bridge runs. A deletion that fails leaves it removed, its files for a retry.
 */
export async function removeBridge(
  n: Network,
  restart = restartBridges
): Promise<void> {
  if (restart === restartBridges) {
    refuseJobChange();
  }
  const registration = join(BRIDGES, n.name, "registration.yaml");
  const isServed = existsSync(HOMESERVER_YAML);
  if (isServed) {
    setRegistration(registration, false);
  }
  rmSync(configPath(n), { force: true });
  rmSync(registration, { force: true });
  if (isServed) {
    await restart();
  }
  await onceReleased(() =>
    rmSync(join(BRIDGES, n.name), { force: true, recursive: true })
  );
}

/** Its config, the first time: generated to a staging file, hardened via `bridgeConfigOf`, and published atomically. */
async function writeConfig(
  n: Network,
  bin: string,
  dir: string,
  signal?: AbortSignal
): Promise<void> {
  const config = configPath(n);
  const stagingConfig = `${config}.generating`;
  rmSync(stagingConfig, { force: true });
  try {
    await execOk([bin, "-c", stagingConfig, "-e"], {
      cwd: dir,
      group: true,
      signal,
    });
    if (signal?.aborted === true) {
      throw abortError();
    }
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    const c = readYaml(stagingConfig);
    const appservice = isRecord(c.appservice) ? c.appservice : {};
    const bridgeSection = isRecord(c.bridge) ? c.bridge : {};
    const databaseSection = isRecord(c.database) ? c.database : {};
    const homeserverSection = isRecord(c.homeserver) ? c.homeserver : {};
    const appservicePort =
      typeof appservice.port === "number"
        ? appservice.port + USER_PORT_OFFSET
        : typeof appservice.port === "string"
          ? appservice.port
          : "";
    const gate = readPortalJoins();
    if (!Bun.deepEquals(doublePuppetGiven(), doublePuppetedOf(gate))) {
      writeJson(DOUBLE_PUPPET_APPLIED, null);
    }
    writeYaml(
      config,
      bridgeConfigOf(
        {
          ...c,
          appservice: {
            ...appservice,
            address: `http://127.0.0.1:${appservicePort}`,
            ...(appservicePort !== "" ? { port: appservicePort } : {}),
            public_address: undefined,
          },
          bridge: { ...bridgeSection, permissions: { [OWNER]: "admin" } },
          database: {
            ...databaseSection,
            type: "sqlite3-fk-wal",
            uri: `file:${n.name}.db?_txlock=immediate`,
          },
          homeserver: {
            ...homeserverSection,
            address: HOMESERVER_URL,
            domain: SERVER,
          },
        },
        {
          asToken: doublePuppetTokenOf(gate),
          fresh: true,
          gate,
          network: n.name,
        }
      )
    );
  } finally {
    rmSync(stagingConfig, { force: true });
  }
}

/**
 * Ensures `registration.yaml` is atomically generated and registered in `homeserver.yaml`. Safe to re-run after an
 * interrupted setup where `config.yaml` was already published before registration finished.
 */
async function ensureRegistration(
  n: Network,
  bin: string,
  dir: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  const config = configPath(n);
  const regPath = join(dir, "registration.yaml");
  if (!existsSync(regPath)) {
    const stagingReg = `${regPath}.generating`;
    rmSync(stagingReg, { force: true });
    try {
      await execOk([bin, "-g", "-c", config, "-r", stagingReg], {
        cwd: dir,
        group: true,
        signal,
      });
      throwIfAborted(signal);
      chmodSync(stagingReg, 0o600);
      renameSync(stagingReg, regPath);
    } finally {
      rmSync(stagingReg, { force: true });
    }
  }
  setRegistration(join(BRIDGES, n.name, "registration.yaml"), true);
}

/**
 * Ensures the homeserver and `n`'s bundled bridge binary/config are installed and running, serialized across processes.
 * Propagates `options.signal` through installation subprocesses and readiness waits, keeping `bridges.lock` held until
 * active subprocesses actually stop so a subsequent Retry can never overlap active work.
 * Returns whether the bridge still needs user-supplied app keys before it can answer `whoami`.
 */
export async function ensureBridgeAdded(
  n: Network,
  options: EnsureBridgeOptions = {}
): Promise<{
  needsKeys: boolean;
}> {
  const { deps, onStage, signal } = options;
  if (!deps?.restartBridges) {
    refuseJobChange();
  }
  const runAddHomeserver = deps?.addHomeserver ?? addHomeserver;
  const resolveBuilt = deps?.bundledBridge ?? bundledBridge;
  const checkAdded = deps?.isAdded ?? isAdded;
  const checkKeys = deps?.needsAppKeys ?? needsAppKeys;
  const readBridgeLogins = deps?.readLogins ?? readLogins;
  const restart = deps?.restartBridges ?? restartBridges;
  const syncBin = deps?.syncBundledBridge ?? placeBridge;
  const writeBridge = deps?.writeConfig ?? writeConfig;
  const ensureReg = deps?.ensureRegistration ?? ensureRegistration;
  return await inBridgeTurn(async () => {
    const built = resolveBuilt(n.name);
    if (!(built !== undefined && built !== "" && existsSync(built))) {
      throw new Error(
        `no ${n.label} bridge in this build: bun scripts/packaging/bundled-tools.ts <folder>, then LIFE_BRIDGES_DIR=<folder>`
      );
    }
    await runAddHomeserver({ onStage, signal });
    const dir = join(BRIDGES, n.name);
    const bin = bridgeProgram(n.name);
    mkdirSync(dir, { recursive: true });
    syncBin(built, bin);
    if (!checkAdded(n)) {
      onStage?.("configuring");
      await writeBridge(n, bin, dir, signal);
    }
    await ensureReg(n, bin, dir, signal);
    onStage?.("starting_server");
    await restart(signal);
    const keys = await checkKeys(n);
    if (!keys) {
      onStage?.("waiting_bridge");
      await untilAnswers(
        () => readBridgeLogins(n.name, signal),
        `the ${n.label} bridge`,
        undefined,
        undefined,
        signal
      );
    }
    forgetBridgeChecks();
    return { needsKeys: keys };
  }, signal);
}

/** Validates submitted app key answers against the pending paths for `n`. */
export function parseAppKeyValues(
  n: Network,
  pending: { isNumber: boolean; path: string }[],
  answers: Record<string, string>
): Record<string, number | string> {
  const allowed = new Set(pending.map((p) => p.path));
  for (const given of Object.keys(answers)) {
    if (!allowed.has(given)) {
      throw notDone(`unexpected key for ${n.label}.`);
    }
  }
  const values: Record<string, number | string> = {};
  for (const { isNumber, path } of pending) {
    const key = path.split(".").pop() ?? path;
    const text = (answers[path] ?? "").trim();
    if (!text) {
      throw notDone(`enter ${key}.`);
    }
    if (isNumber) {
      const parsed = Number(text);
      if (!Number.isFinite(parsed)) {
        throw notDone(`${key} must be a number.`);
      }
      values[path] = parsed;
    } else {
      values[path] = text;
    }
  }
  return values;
}

/**
 * Validates and writes `n`'s pending app keys (strictly allowlisted against `pendingAppKeys(n)`), restarts the bridges
 * job, and waits for `n`'s bridge to answer. Shared by the CLI and the Mac app's local sign-in.
 */
export async function saveAppKeys(
  n: Network,
  answers: Record<string, string>,
  options: {
    onStage?: (stage: BridgeStage) => void;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const { onStage, signal } = options;
  refuseJobChange();
  await inBridgeTurn(async () => {
    const pending = await pendingAppKeys(n);
    if (pending.length === 0) {
      return;
    }
    const values = parseAppKeyValues(n, pending, answers);
    writeYaml(configPath(n), withKeys(readYaml(configPath(n)), values));
    const dir = join(BRIDGES, n.name);
    if (!hasCompleteBridgeSetup(n) && existsSync(bridgeProgram(n.name))) {
      await ensureRegistration(n, bridgeProgram(n.name), dir, signal);
    }
    onStage?.("starting_server");
    await restartBridges(signal);
    onStage?.("waiting_bridge");
    await untilAnswers(
      () => readLogins(n.name, signal),
      `the ${n.label} bridge`,
      undefined,
      undefined,
      signal
    );
    forgetBridgeChecks();
  }, signal);
}

/**
 * After he linked a network (here, or by the Mac app's local sign-in): the fix asks and integration bridge checks read
 * the bridges again, and its source is on. Whether it turned the source on: the archive starts again on the change (`readRunning`).
 */
export function afterLinked(n: Network): boolean {
  forgetSignIn(n.name);
  forgetBridgeChecks();
  markBridgeLinkedStamp();
  forgetCached("integration mac");
  return changeBridgeSource(n, true);
}

/** The bridge setup's sources write, under the settings lock, with one owner-change line when it changes. */
export function changeBridgeSource(n: Network, on: boolean): boolean {
  const state = { changed: false };
  setSettings((current) => {
    if (current.sources.includes(n.name) === on) {
      return {};
    }
    state.changed = true;
    return {
      sources: on
        ? [...current.sources, n.name]
        : current.sources.filter((s) => s !== n.name),
    };
  });
  if (state.changed) {
    recordOwnerChange({
      act: "setting",
      allowedBy: `bridge ${on ? "add" : "remove"} ${n.name}`,
      from: "terminal",
      ref: "sources",
      what: `${n.name} ${on ? "added to" : "removed from"} sources`,
    });
  }
  return state.changed;
}
