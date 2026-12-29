import { randomBytes } from "node:crypto";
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

import { stringify } from "yaml";

import { forgetCached } from "../../core/cached";
import { clock, MIN } from "../../core/clock";
import { onceReleased, readJson, writeJson } from "../../core/files";
import { checkHostTakeover } from "../../core/host-lease";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../core/paths";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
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
import { SECRETS, writePrivate } from "../../core/secret";
import { setSettings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { dayNow } from "../../memory/time/zone-store";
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
import {
  bridgeProgram,
  HOMESERVER_ENV,
  HOMESERVER_PYTHON,
  HOMESERVER_REGISTER,
} from "./bridge-programs";
import { logInstallRefusal } from "./homeserver-install-refusal";
import type { PortalJoins } from "./portal-joins";
import {
  doublePuppetedOf,
  isPortalJoinGateOpen,
  readPortalJoins,
} from "./portal-joins";

const {
  BRIDGES,
  hasStates,
  HOMESERVER_URL,
  isBridgeAdded,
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

const SYNAPSE_DIR = join(BRIDGES, "synapse");
export const HOMESERVER_YAML = join(SYNAPSE_DIR, "homeserver.yaml");
const PORT = Number(new URL(HOMESERVER_URL).port);

// 0600, whole or not at all: a bridge's config carries the double-puppet token, the homeserver's its own secrets.
const writeYaml = (path: string, value: unknown): void =>
  writePrivate(path, stringify(value, { indent: 2 }));

/** The config with each key set (a dotted path), the rest kept. */
export function withKeys(config: unknown, values: Record<string, unknown>) {
  const out = structuredClone(config) as Record<
    string,
    Record<string, unknown>
  >;
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split(".");
    const last = keys.pop() as string;
    let o: Record<string, unknown> = out;
    for (const k of keys) {
      o[k] ??= {};
      o = o[k] as Record<string, unknown>;
    }
    o[last] = value;
  }
  return out;
}

export const isAdded = (n: Network): boolean => isBridgeAdded(n.name);

/**
 * Whether `n` has both its config and its registration file (and, when a homeserver config exists, its registration
 * entry listed there). False after an interrupted setup that wrote `config.yaml` before registration finished.
 */
export function hasCompleteBridgeSetup(n: Network): boolean {
  if (!isAdded(n)) {
    return false;
  }
  const regPath = join(BRIDGES, n.name, "registration.yaml");
  if (!existsSync(regPath)) {
    return false;
  }
  if (!existsSync(HOMESERVER_YAML)) {
    return true;
  }
  const listed = readYaml(HOMESERVER_YAML).app_service_config_files;
  return Array.isArray(listed) && listed.includes(regPath);
}

/**
 * The largest file any network states (Telegram Premium's, 4 GiB): a bridge fetches a file he sends from the homeserver,
 * and mautrix stops at 100 MiB in memory (WhatsApp, Meta) or 2 GiB on disk (Telegram) unless its config says more.
 */
const MAX_BRIDGED_FILE = 4 * 1024 ** 3;

/**
 * A bridge's config as Life keeps it (`healBridges`, the add path). Catch-up on: what came in while it was signed out or
 * stopped is bridged once it is back (up to 500 messages a chat). Only a newly generated WhatsApp config requests
 * full history, bounded to 50 initial chats and 200 messages each. Healing preserves that choice. Double puppeting on
 * only while the portal joins gate is open and lists `network` (it joins his account to every portal of that network):
 * the token as this homeserver's secret, his real-app tags and mutes bridged after a room's creation too. Otherwise the
 * gate closes: the secret removed, both flags back to the bridges' default, so a pass then a fail leaves the config as it
 * was. Files up to `MAX_BRIDGED_FILE`, where the bridge's mautrix limits them (LINE's has neither the limit nor the key).
 * Every outcome of a send reported in its room (`message_status_events`): the bridge's notice alone leaves many failures out.
 * The example's `example.com` entry stays: no account lives there, so mautrix never uses it.
 */
export function bridgeConfigOf(
  config: unknown,
  {
    asToken,
    gate,
    fresh,
    network,
  }: {
    fresh?: boolean;
    asToken: string | null;
    gate: PortalJoins;
    network: SourceName;
  }
) {
  const on = Boolean(
    asToken && isPortalJoinGateOpen(gate) && gate.doublePuppet.includes(network)
  );
  const { double_puppet: puppet, matrix } = config as {
    double_puppet?: { secrets?: object };
    matrix?: { max_download_size?: number };
  };
  const had = puppet?.secrets;
  const kept = Object.fromEntries(
    Object.entries(had ?? {}).filter(([server]) => server !== SERVER)
  );
  return withKeys(config, {
    ...(matrix ? { "matrix.message_status_events": true } : {}),
    ...(matrix?.max_download_size === undefined
      ? {}
      : { "matrix.max_download_size": MAX_BRIDGED_FILE }),
    ...(fresh === true && network === "whatsapp"
      ? {
          "network.history_sync.request_full_sync": true,
          "network.history_sync.max_initial_conversations": 50,
          "network.history_sync.media_requests.auto_request_media": false,
          "backfill.max_initial_messages": 200,
          "backfill.queue.enabled": false,
        }
      : {}),
    "backfill.enabled": true,
    "backfill.max_catchup_messages": 500,
    "bridge.mute_only_on_create": !on,
    "bridge.tag_only_on_create": !on,
    ...(on || had
      ? {
          "double_puppet.secrets": on
            ? { ...kept, [SERVER]: `as_token:${asToken}` }
            : kept,
        }
      : {}),
  });
}

/**
 * The double-puppet token, the registration listed on the homeserver, while the gate is open for any network; none,
 * and the registration unlisted, otherwise. The registration (`SECRETS.doublePuppet`) is made once: no pushes (empty
 * `url`), his user alone, not exclusive, tokens random and never printed.
 */
export function doublePuppetTokenOf(gate: PortalJoins): string | null {
  const on = isPortalJoinGateOpen(gate) && gate.doublePuppet.length > 0;
  if (on && !existsSync(SECRETS.doublePuppet)) {
    writeYaml(SECRETS.doublePuppet, {
      as_token: randomBytes(32).toString("hex"),
      hs_token: randomBytes(32).toString("hex"),
      id: "life-doublepuppet",
      namespaces: {
        users: [
          { exclusive: false, regex: `^${OWNER.replaceAll(".", "\\.")}$` },
        ],
      },
      rate_limited: false,
      sender_localpart: "life-doublepuppet",
      url: null,
    });
  }
  setRegistration(SECRETS.doublePuppet, on);
  return on ? String(readYaml(SECRETS.doublePuppet).as_token) : null;
}

/** Writes a bridge's changed config: once a day, its last state kept first beside it (`config.yaml.<date>`, 0600). */
export function writeBridgeConfig(path: string, config: unknown): void {
  const dated = `${path}.${dayNow()}`;
  if (existsSync(path) && !existsSync(dated)) {
    copyFileSync(path, dated);
    chmodSync(dated, 0o600);
  }
  writeYaml(path, config);
}

/**
 * The one job's program: the homeserver and every added bridge (a folder holding its config, run as `./bridge`), each
 * started again 10 s after it stops; on TERM each is stopped and waited for, so the homeserver shuts down cleanly. A
 * bridge's folder names it to the resource sample (`LIFE_BRIDGE`, inherited). A bridge's stdout repeats its own capped log (logs/bridge.log, every level): only its stderr reaches the job's log, which nothing caps.
 */
export const RUN_BRIDGES = `
trap 'kill $(jobs -p) 2>/dev/null; wait; exit 0' TERM
keep() { (
  cd "$1" || exit 1
  export LIFE_BRIDGE="$1"
  shift
  trap 'kill $! 2>/dev/null; wait $!; exit 0' TERM
  while :; do "$@" & wait $!; sleep 10; done
) & }
keep synapse .venv/bin/python -m synapse.app.homeserver -c homeserver.yaml
for c in */config.yaml; do [ -e "$c" ] && keep "\${c%/config.yaml}" ./bridge -c config.yaml >/dev/null; done
wait
`;

/**
 * The one job's command: `RUN_BRIDGES` given Synapse's version, so Synapse never asks git for one at import
 * (`synapse/util/__init__.py`): under launchd's PATH `git` is `/usr/bin/git`, whose stub on a Mac without the command
 * line tools opens macOS's "install developer tools" prompt at every start. (Setup's own Synapse calls run from Life's
 * helper, whose PATH finds Life's bundled git first.)
 */
export const BRIDGES_JOB: string[] = [
  "/usr/bin/env",
  "SYNAPSE_VERSION_STRING=life",
  "/bin/sh",
  "-c",
  RUN_BRIDGES,
];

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
        if (built && existsSync(built)) {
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
 * The homeserver's install, each step a uv call on uv's own Python (`UV_MANAGED_PYTHON_ENV`), never the system's: its
 * venv, then Synapse into it. Privacy: the first run downloads Python from `releases.astral.sh` (Astral's mirror of
 * python-build-standalone; its GitHub release, `github.com`, only when the mirror fails) and the packages Synapse needs
 * from PyPI (`pypi.org`, `files.pythonhosted.org`), carrying nothing of his but the Mac's IP address; existing homeservers keep their
 * installed version. Off: no messaging network added (SECURITY.md, "What leaves the Mac"). Synapse itself comes with Life.app
 * (`bundleSynapse`; a checkout names its folder in uv's own `UV_FIND_LINKS`): PyPI has none for macOS. Ready builds only
 * (`--only-binary`), never a source one: a Mac without the developer tools can't compile. Windows' own is the one Life
 * patches (`scripts/packaging/windows-synapse.ts`), named by its label so no other can take its place.
 */
export const homeserverInstallStepsOf = (
  hasVenv: boolean,
  env: Record<string, string | undefined> = Bun.env,
  { synapse, uv } = hostPlatform.bridgeFiles
): { pip: InstallStep; venv?: InstallStep } => {
  const uvEnv = {
    UV_FIND_LINKS: join(LIFE_CODE_DIR, "synapse"),
    ...env,
    ...UV_MANAGED_PYTHON_ENV,
  };
  const venv = [uv, "venv", "-q", "-p", "3.12", ".venv"];
  const pip = [
    uv,
    "pip",
    "install",
    "-q",
    "-p",
    HOMESERVER_PYTHON,
    "--only-binary",
    ":all:",
    `matrix-synapse==${synapse}`,
  ];
  return {
    pip: { cmd: [...pip, "qrcode"], env: uvEnv, timeout: 600_000 },
    ...(hasVenv ? {} : { venv: { cmd: venv, env: uvEnv, timeout: 300_000 } }),
  };
};

/** One step of the homeserver's install: a uv call, its environment and its limit. */
interface InstallStep {
  cmd: string[];
  env: Record<string, string | undefined>;
  timeout: number;
}

/** One install step in `cwd`. A failed one says why and what to do next; uv's own words go to the log. */
export async function runInstallStep(
  { cmd, env, timeout }: InstallStep,
  cwd: string,
  signal?: AbortSignal
): Promise<void> {
  try {
    await execOk(cmd, { cwd, env, group: true, signal, timeout });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw logInstallRefusal(error);
  }
}

/**
 * Whether Synapse is installed in its venv (its `register_new_matrix_user` script there): until then the first
 * sign-in downloads Python and Synapse, which takes minutes. Read by the messaging integrations
 * (`isHomeserverMissing`), so the Mac's sign-in window says so.
 */
export const isHomeserverInstalled = (): Promise<boolean> =>
  Bun.file(HOMESERVER_REGISTER).exists();

/**
 * Generates `homeserver.yaml` into a temporary staging path, applies Life's mandatory loopback/no-federation/retention
 * hardening, and atomically publishes `HOMESERVER_YAML` only after hardening succeeds. Cancellation before publication
 * never leaves an unhardened `homeserver.yaml` behind for a later Retry to adopt.
 */
export async function generateHardenedHomeserverConfig(
  signal?: AbortSignal,
  generate: (stagingPath: string, sig?: AbortSignal) => Promise<unknown> = (
    stagingPath,
    sig
  ) =>
    execOk(
      [
        HOMESERVER_PYTHON,
        "-m",
        "synapse.app.homeserver",
        "--server-name",
        SERVER,
        "--config-path",
        stagingPath,
        "--generate-config",
        "--report-stats=no",
      ],
      {
        cwd: SYNAPSE_DIR,
        env: { ...process.env, ...HOMESERVER_ENV },
        group: true,
        signal: sig,
      }
    )
): Promise<void> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  mkdirSync(SYNAPSE_DIR, { recursive: true });
  const stagingPath = `${HOMESERVER_YAML}.generating`;
  rmSync(stagingPath, { force: true });
  try {
    await generate(stagingPath, signal);
    throwIfAborted(signal);
    const c = readYaml(stagingPath);
    writeYaml(HOMESERVER_YAML, {
      ...c,
      app_service_config_files: [],
      enable_registration: false,
      federation_domain_whitelist: [],
      listeners: [
        {
          bind_addresses: ["127.0.0.1"],
          port: PORT,
          resources: [{ compress: false, names: ["client"] }],
          tls: false,
          type: "http",
          x_forwarded: false,
        },
      ],
      presence: { enabled: false },
      max_upload_size: MAX_UPLOAD_SIZE,
      // The buffer before Life's archive: a deleted message's text is never pruned (.claude/rules/sources.md).
      redaction_retention_period: null,
      suppress_key_server_warning: true,
      trusted_key_servers: [],
    });
  } finally {
    rmSync(stagingPath, { force: true });
  }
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
  if (saved.token) {
    return; // set up already: the caller restarts the job once its own change is made
  }
  onStage?.("starting_server");
  await restartBridges(signal);
  await ensureOwnerHomeserverToken(saved, {}, signal);
}

/** The largest file the homeserver takes, over Synapse's 50 MB: the disk's size, as each chat network states its own limit (`RoomFeatures`). */
const MAX_UPLOAD_SIZE = "1T";

/** Gives a homeserver set up before it `MAX_UPLOAD_SIZE`; it counts from the next restart. */
export function liftUploadLimit(): void {
  const c = readYaml(HOMESERVER_YAML);
  if (c.max_upload_size !== MAX_UPLOAD_SIZE) {
    writeYaml(HOMESERVER_YAML, { ...c, max_upload_size: MAX_UPLOAD_SIZE });
  }
}

const registrationsOf = (homeserver: { app_service_config_files?: unknown }) =>
  (homeserver.app_service_config_files ?? []) as string[];

/** The registrations the homeserver loads (`path`, one registration file), the one writer of its list. */
export function setRegistration(path: string, on: boolean): void {
  const c = readYaml(HOMESERVER_YAML);
  const listed = registrationsOf(c);
  const files = listed.filter((f) => f !== path);
  if (listed.includes(path) === on) {
    return;
  }
  writeYaml(HOMESERVER_YAML, {
    ...c,
    app_service_config_files: on ? [...files, path] : files,
  });
}

/** Whether anything of `n`'s bridge is still here: a removal that stopped halfway leaves its folder. */
export const hasBridgeFiles = (n: Network) => existsSync(join(BRIDGES, n.name));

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
    const c = readYaml(stagingConfig) as Partial<
      Record<string, Record<string, unknown>>
    >;
    const appservice = c.appservice ?? {};
    const appservicePort =
      typeof appservice.port === "number"
        ? appservice.port + USER_PORT_OFFSET
        : appservice.port;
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
            ...(appservicePort !== undefined ? { port: appservicePort } : {}),
            public_address: undefined,
          },
          bridge: { ...c.bridge, permissions: { [OWNER]: "admin" } },
          database: {
            ...c.database,
            type: "sqlite3-fk-wal",
            uri: `file:${n.name}.db?_txlock=immediate`,
          },
          homeserver: {
            ...c.homeserver,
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
    if (!(built && existsSync(built))) {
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
    const key = path.split(".").pop() as string;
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
  let changed = false;
  setSettings((current) => {
    if (current.sources.includes(n.name) === on) {
      return {};
    }
    changed = true;
    return {
      sources: on
        ? [...current.sources, n.name]
        : current.sources.filter((s) => s !== n.name),
    };
  });
  if (changed) {
    recordOwnerChange({
      act: "setting",
      allowedBy: `bridge ${on ? "add" : "remove"} ${n.name}`,
      from: "terminal",
      ref: "sources",
      what: `${n.name} ${on ? "added to" : "removed from"} sources`,
    });
  }
  return changed;
}
