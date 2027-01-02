import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import { stringify } from "yaml";

import { LIFE_CODE_DIR } from "../../core/paths";
import { UV_MANAGED_PYTHON_ENV } from "../../core/pinned";
import {
  abortError,
  execOk,
  isAbortError,
  throwIfAborted,
} from "../../core/proc";
import { SECRETS, writePrivate } from "../../core/secret";
import type { SourceName } from "../../core/source-name";
import { dayNow } from "../../memory/time/zone-store";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { hostPlatform } from "../platform/host-platform";
import {
  HOMESERVER_ENV,
  HOMESERVER_PYTHON,
  HOMESERVER_REGISTER,
} from "./bridge-programs";
import { logInstallRefusal } from "./homeserver-install-refusal";
import type { PortalJoins } from "./portal-joins";
import { isPortalJoinGateOpen } from "./portal-joins";

const { BRIDGES, HOMESERVER_URL, isBridgeAdded, OWNER, readYaml, SERVER } =
  matrixService;

export const SYNAPSE_DIR = join(BRIDGES, "synapse");
export const HOMESERVER_YAML = join(SYNAPSE_DIR, "homeserver.yaml");
export const PORT = Number(new URL(HOMESERVER_URL).port);

/** The largest file the homeserver takes, over Synapse's 50 MB: the disk's size, as each chat network states its own limit (`RoomFeatures`). */
const MAX_UPLOAD_SIZE = "1T";

// 0600, whole or not at all: a bridge's config carries the double-puppet token, the homeserver's its own secrets.
export const writeYaml = (path: string, value: unknown): void =>
  writePrivate(path, stringify(value, { indent: 2 }));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The config with each key set (a dotted path), the rest kept. */
export function withKeys(config: unknown, values: Record<string, unknown>) {
  const cloned: unknown = structuredClone(config);
  const out: Record<string, unknown> = isRecord(cloned) ? cloned : {};
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split(".");
    const last = keys.pop();
    if (last === undefined) {
      continue;
    }
    let o: Record<string, unknown> = out;
    for (const k of keys) {
      const next = o[k];
      if (!isRecord(next)) {
        const created: Record<string, unknown> = {};
        o[k] = created;
        o = created;
      } else {
        o = next;
      }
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
    asToken !== null &&
    asToken !== "" &&
    isPortalJoinGateOpen(gate) &&
    gate.doublePuppet.includes(network)
  );
  const cfg = isRecord(config) ? config : {};
  const puppet = isRecord(cfg.double_puppet) ? cfg.double_puppet : undefined;
  const matrix = isRecord(cfg.matrix) ? cfg.matrix : undefined;
  const had = isRecord(puppet?.secrets) ? puppet.secrets : undefined;
  const kept = Object.fromEntries(
    Object.entries(had ?? {}).filter(([server]) => server !== SERVER)
  );
  return withKeys(config, {
    ...(matrix ? { "matrix.message_status_events": true } : {}),
    ...(typeof matrix?.max_download_size === "number"
      ? { "matrix.max_download_size": MAX_BRIDGED_FILE }
      : {}),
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

export const registrationsOf = (homeserver: {
  app_service_config_files?: unknown;
}): string[] =>
  Array.isArray(homeserver.app_service_config_files)
    ? homeserver.app_service_config_files.filter(
        (item): item is string => typeof item === "string"
      )
    : [];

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

/** One step of the homeserver's install: a uv call, its environment and its limit. */
interface InstallStep {
  cmd: string[];
  env: Record<string, string | undefined>;
  timeout: number;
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

/** Gives a homeserver set up before it `MAX_UPLOAD_SIZE`; it counts from the next restart. */
export function liftUploadLimit(): void {
  const c = readYaml(HOMESERVER_YAML);
  if (c.max_upload_size !== MAX_UPLOAD_SIZE) {
    writeYaml(HOMESERVER_YAML, { ...c, max_upload_size: MAX_UPLOAD_SIZE });
  }
}

/** Whether anything of `n`'s bridge is still here: a removal that stopped halfway leaves its folder. */
export const hasBridgeFiles = (n: Network) => existsSync(join(BRIDGES, n.name));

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
