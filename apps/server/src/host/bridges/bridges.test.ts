import { describe, expect, it, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { LIFE_CODE_DIR } from "../../core/paths";
import { execOk, isAbortError, untilAnswers } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import {
  BRIDGES,
  OWNER,
  readYaml,
} from "../../sources/matrix/matrix-homeserver";
import { networkNamed } from "../../sources/shared/networks";
import { hostPlatformFor } from "../platform/host-platform";
import { carriedAppKeys, pendingKeysOf } from "./app-keys";
import { ensureOwnerHomeserverToken } from "./bridge-homeserver-token";
import {
  applyPortalJoins,
  BRIDGES_JOB,
  bridgeConfigOf,
  bringBackBridges,
  doublePuppetGiven,
  doublePuppetTokenOf,
  ensureBridgeAdded,
  generateHardenedHomeserverConfig,
  givingDoublePuppet,
  HOMESERVER_YAML,
  liftUploadLimit,
  homeserverInstallStepsOf,
  isHomeserverInstalled,
  RUN_BRIDGES,
  withKeys,
  writeBridgeConfig,
} from "./bridges";
import type { BridgeStage } from "./bridges";
import type { PortalJoins } from "./portal-joins";
import { readPortalJoins, PORTAL_JOINS } from "./portal-joins";

// `signInTimeout` in the Mac's Status.swift, in seconds.
const SIGN_IN_TIMEOUT = /signInTimeout: TimeInterval = (?<seconds>[\d_]+)/u;
const MS_PER_SECOND = 1000;
// Beyond the uv steps: the config, the homeserver's start, his account and the bridge's own start.
const AFTER_INSTALL_MS = 600_000;

describe("the homeserver's install on a Mac without developer tools", () => {
  it("runs every uv call on uv's own Python only, never the system's", async () => {
    const mac = hostPlatformFor(false).bridgeFiles;
    const first = homeserverInstallStepsOf(false, Bun.env, mac);
    expect(first.pip.cmd).toContain("matrix-synapse==1.164.1");
    // A venv already made (a half-done try) installs Synapse alone, the same way.
    const again = homeserverInstallStepsOf(true, Bun.env, mac);
    expect(
      [first.venv, first.pip, again.venv, again.pip].map((step) => [
        step?.cmd.slice(0, 2),
        step?.env.UV_PYTHON_PREFERENCE,
        step?.env.PATH === Bun.env.PATH,
      ])
    ).toStrictEqual([
      [["uv", "venv"], "only-managed", true],
      [["uv", "pip"], "only-managed", true],
      [undefined, undefined, false],
      [["uv", "pip"], "only-managed", true],
    ]);
    // Ready builds only, Synapse's own from Life.app: PyPI has none for macOS, and a source one needs the tools.
    for (const { pip } of [first, again]) {
      expect(pip.cmd.join(" ")).toContain("--only-binary :all:");
      expect(pip.env.UV_FIND_LINKS).toBe(join(LIFE_CODE_DIR, "synapse"));
    }
    // Windows takes only the one Life patched, by the uv packaged beside `life.exe`: none is on its PATH.
    const windows = homeserverInstallStepsOf(
      false,
      Bun.env,
      hostPlatformFor(true).bridgeFiles
    );
    expect(windows.pip.cmd).toContain("matrix-synapse==1.164.1+life.1");
    const packaged = join(dirname(process.execPath), "uv.exe");
    expect([windows.venv?.cmd[0], windows.pip.cmd[0]]).toStrictEqual([
      packaged,
      packaged,
    ]);
    // No Synapse in the test's bridges folder: a first sign-in here would download it.
    expect(await isHomeserverInstalled()).toBe(false);
  });

  it("is outlasted by the Mac's sign-in wait, every step at its limit", async () => {
    const first = homeserverInstallStepsOf(false);
    const installLimitMs = first.pip.timeout + (first.venv?.timeout ?? 0);
    const status = await Bun.file(
      join(LIFE_CODE_DIR, "apps/mac/Sources/LifeAppWire/Status.swift")
    ).text();
    const seconds = Number(
      SIGN_IN_TIMEOUT.exec(status)?.groups?.seconds?.replaceAll("_", "")
    );
    expect(seconds * MS_PER_SECOND).toBeGreaterThanOrEqual(
      installLimitMs + AFTER_INSTALL_MS
    );
  });
});

// A made-up program: says it started, and that it was stopped on TERM.
const program = (name: string) =>
  `#!/bin/sh\ntouch "$OUT/${name}.started"\ntrap 'touch "$OUT/${name}.stopped"; exit 0' TERM\nwhile :; do sleep 0.1; done\n`;

function put(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

test("the one job runs the homeserver and every added bridge, and stops each on TERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridges-"));
  const out = join(dir, "out");
  mkdirSync(out);
  // The homeserver is given its version, so Synapse never runs git (a developer-tools prompt on a Mac without them).
  put(
    join(dir, "synapse", ".venv", "bin", "python"),
    program("synapse").replace(
      "\n",
      '\nprintf %s "$SYNAPSE_VERSION_STRING" > "$OUT/synapse.version"\n'
    )
  );
  put(join(dir, "line", "bridge"), program("line"));
  put(join(dir, "line", "config.yaml"), "");
  put(join(dir, "gone", "bridge"), program("gone")); // no config: not added
  // Ubuntu's /bin/sh (dash) drops `jobs -p` inside `$(...)`, whereas macOS /bin/sh and Linux bash keep it.
  const shell = process.platform === "darwin" ? "/bin/sh" : "bash";
  // The job as launchd runs it (`BRIDGES_JOB`), its shell the platform's.
  const job = Bun.spawn(
    [
      ...BRIDGES_JOB.slice(0, BRIDGES_JOB.indexOf("/bin/sh")),
      shell,
      "-c",
      RUN_BRIDGES,
    ],
    {
      cwd: dir,
      env: { ...process.env, OUT: out },
    }
  );
  const has = (f: string) => existsSync(join(out, f));
  await untilAnswers(
    () =>
      Promise.resolve(
        (has("synapse.started") && has("line.started")) || undefined
      ),
    "the made-up programs",
    5000
  );
  expect(has("gone.started")).toBe(false);
  expect(await Bun.file(join(out, "synapse.version")).text()).toBe("life");
  job.kill("SIGTERM");
  await job.exited;
  expect(has("synapse.stopped") && has("line.stopped")).toBe(true);
});

test("a key still the example's is pending; one he set is not; writing keys keeps the rest of the config", () => {
  const example = { network: { api_hash: "x", api_id: 1, device: "d" } };
  const keys = ["network.api_id", "network.api_hash"];
  expect(pendingKeysOf(keys, example, example)).toEqual([
    { isNumber: true, path: "network.api_id" },
    { isNumber: false, path: "network.api_hash" },
  ]);
  const set = withKeys(example, {
    "network.api_hash": "abcdef0123",
    "network.api_id": 123_456,
  });
  expect(pendingKeysOf(keys, set, example)).toEqual([]);
  expect(set).toEqual({
    network: { api_hash: "abcdef0123", api_id: 123_456, device: "d" },
  });
  expect(example.network.api_id).toBe(1);
});

test("Life's own registration is read by config path, and only where the build carries it", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-carried-keys-"));
  try {
    const telegram = networkNamed("telegram");
    expect(carriedAppKeys(telegram, dir)).toBeUndefined();
    writeFileSync(
      join(dir, "telegram-app.json"),
      JSON.stringify({ api_hash: "0123456789abcdef".repeat(2), api_id: 42 })
    );
    expect(carriedAppKeys(telegram, dir)).toEqual({
      "network.api_hash": "0123456789abcdef".repeat(2),
      "network.api_id": "42",
    });
    expect(carriedAppKeys(networkNamed("whatsapp"), dir)).toBeUndefined();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

const modeOf = (path: string) => statSync(path).mode.toString(8).slice(-3);
const HEX_TOKEN = /^[0-9a-f]{64}$/;

const GENERATED = {
  backfill: { enabled: false, max_initial_messages: 50, threads: {} },
  bridge: {
    mute_only_on_create: true,
    permissions: {},
    tag_only_on_create: true,
  },
  double_puppet: { secrets: { "example.com": "as_token:foobar" } },
};
const OPEN: PortalJoins = {
  doublePuppet: ["linkedin"],
  failedWhy: null,
  passedAt: "2026-12-09T10:00:00.000Z",
  proofRooms: ["!proof"],
};
const CAUGHT_UP = {
  enabled: true,
  max_catchup_messages: 500,
  max_initial_messages: 50,
  threads: {},
};

test("catch-up on in a bridge's config: what came in while it was out is bridged, the rest kept", () => {
  expect(
    bridgeConfigOf(GENERATED, {
      asToken: null,
      gate: OPEN,
      network: "linkedin",
    })
  ).toEqual({ ...GENERATED, backfill: CAUGHT_UP });
});

test("double-puppet-gate-closes: double puppeting is on only for a listed network while the gate is open, and off again when it closes", () => {
  const on = bridgeConfigOf(GENERATED, {
    asToken: "t0k",
    gate: OPEN,
    network: "linkedin",
  });
  expect(on).toEqual({
    backfill: CAUGHT_UP,
    bridge: {
      mute_only_on_create: false,
      permissions: {},
      tag_only_on_create: false,
    },
    double_puppet: {
      secrets: {
        "example.com": "as_token:foobar",
        "life.local": "as_token:t0k",
      },
    },
  });
  expect(
    bridgeConfigOf(on, { asToken: "t0k", gate: OPEN, network: "linkedin" })
  ).toEqual(on);
  // A failed proof, LinkedIn no longer listed, portal-joins.json deleted: the config returns to its pre-pass keys exactly.
  const neverPassed = { ...GENERATED, backfill: CAUGHT_UP };
  const closed = [
    { ...OPEN, failedWhy: "lost a session", passedAt: null },
    { ...OPEN, doublePuppet: [] },
    readPortalJoins(join(mkdtempSync(join(tmpdir(), "joins-")), "gone.json")),
  ];
  for (const gate of closed) {
    expect(
      bridgeConfigOf(on, { asToken: "t0k", gate, network: "linkedin" })
    ).toEqual(neverPassed);
  }
  expect(
    bridgeConfigOf(GENERATED, { asToken: "t0k", gate: OPEN, network: "line" })
  ).toEqual({ ...GENERATED, backfill: CAUGHT_UP });
});

test("the double-puppet registration is a secret, made once, listed while the gate is open, unlisted when no network is", () => {
  expect(SECRETS.doublePuppet).toBe(
    join(BRIDGES, "doublepuppet", "registration.yaml")
  );
  const homeserver = join(BRIDGES, "synapse", "homeserver.yaml");
  mkdirSync(join(homeserver, ".."), { recursive: true });
  writeFileSync(homeserver, "app_service_config_files: [line.yaml]\n");
  const listed = () => {
    const files = readYaml(homeserver).app_service_config_files;
    return Array.isArray(files)
      ? files.filter((f): f is string => typeof f === "string")
      : [];
  };

  const token = doublePuppetTokenOf(OPEN);
  expect(token).toMatch(HEX_TOKEN);
  expect(modeOf(SECRETS.doublePuppet)).toBe("600");
  expect(modeOf(homeserver)).toBe("600");
  expect(readYaml(SECRETS.doublePuppet)).toMatchObject({
    namespaces: { users: [{ exclusive: false }] },
    sender_localpart: "life-doublepuppet",
    url: null,
  });
  const regNamespaces = readYaml(SECRETS.doublePuppet).namespaces;
  const regUsers =
    typeof regNamespaces === "object" &&
    regNamespaces !== null &&
    "users" in regNamespaces &&
    Array.isArray(regNamespaces.users)
      ? regNamespaces.users
      : [];
  const firstUser: unknown = regUsers[0];
  const regex =
    typeof firstUser === "object" &&
    firstUser !== null &&
    "regex" in firstUser &&
    typeof firstUser.regex === "string"
      ? firstUser.regex
      : "";
  expect(new RegExp(regex).test(OWNER)).toBe(true);
  expect(new RegExp(regex).test("@ownerx:life.local")).toBe(false);
  expect(listed()).toEqual(["line.yaml", SECRETS.doublePuppet]);
  expect(doublePuppetTokenOf(OPEN)).toBe(token);

  expect(doublePuppetTokenOf({ ...OPEN, doublePuppet: [] })).toBeNull();
  expect(listed()).toEqual(["line.yaml"]);
});

test("a homeserver set up before takes files over Synapse's 50 MB, the rest of its config kept", () => {
  mkdirSync(join(HOMESERVER_YAML, ".."), { recursive: true });
  writeFileSync(HOMESERVER_YAML, "app_service_config_files: [line.yaml]\n");
  liftUploadLimit();
  expect(readYaml(HOMESERVER_YAML)).toEqual({
    app_service_config_files: ["line.yaml"],
    max_upload_size: "1T",
  });
  expect(modeOf(HOMESERVER_YAML)).toBe("600");
  rmSync(HOMESERVER_YAML);
});

test("a bridge's config is written 0600, its last state kept once a day beside it, 0600 too", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-config-"));
  const path = join(dir, "config.yaml");
  writeFileSync(path, "bridge: {}\n", { mode: 0o644 });
  writeBridgeConfig(path, { bridge: { a: 1 } });
  writeBridgeConfig(path, { bridge: { a: 2 } });
  const dated = readdirSync(dir).filter((f) => f.startsWith("config.yaml."));
  expect(dated).toHaveLength(1);
  const datedFile = dated[0];
  if (datedFile === undefined) {
    throw new Error("Expected dated backup config");
  }
  expect(readFileSync(join(dir, datedFile), "utf-8")).toBe("bridge: {}\n");
  for (const f of ["config.yaml", datedFile]) {
    expect(modeOf(join(dir, f))).toBe("600");
  }
  expect(readYaml(path)).toEqual({ bridge: { a: 2 } });
});

describe("heal-bridges-rewrites-config", (): void => {
  const octalBase = 8;
  const modeTail = -3;

  it("heal-bridges-rewrites-config: applies bridgeConfigOf on disk with dated 0600 backup and skips identical rewrite", async (): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "bridge-heal-"));
    const cfgPath = join(dir, "config.yaml");
    await writeFile(
      cfgPath,
      "backfill:\n  enabled: false\n  max_initial_messages: 50\n  threads: {}\nbridge:\n  mute_only_on_create: true\n  permissions: {}\n  tag_only_on_create: true\ndouble_puppet:\n  secrets:\n    example.com: as_token:foobar\n"
    );
    const current = readYaml(cfgPath);
    const kept = bridgeConfigOf(current, {
      asToken: "t0k",
      gate: OPEN,
      network: "linkedin",
    });
    writeBridgeConfig(cfgPath, kept);
    const afterFirst = readYaml(cfgPath);
    const files = await readdir(dir);
    const backups = files.filter((f) => f.startsWith("config.yaml."));
    const mode = (await stat(cfgPath)).mode.toString(octalBase).slice(modeTail);
    const backupMode =
      backups[0] !== undefined && backups[0] !== ""
        ? (await stat(join(dir, backups[0]))).mode
            .toString(octalBase)
            .slice(modeTail)
        : undefined;
    const second = bridgeConfigOf(afterFirst, {
      asToken: "t0k",
      gate: OPEN,
      network: "linkedin",
    });
    expect([
      Bun.deepEquals(current, kept),
      Bun.deepEquals(afterFirst, kept),
      backups.length,
      mode,
      backupMode,
      Bun.deepEquals(afterFirst, second),
    ]).toStrictEqual([false, true, 1, "600", "600", true]);
  });
});

describe("ensureOwnerHomeserverToken recovery", () => {
  it("falls back to register_new_matrix_user and retries login when saved.password gets 403 / M_FORBIDDEN", async () => {
    const events: string[] = [];
    const savedWrites: { password: string; token?: string }[] = [];
    let loginCalls = 0;
    const token = await ensureOwnerHomeserverToken(
      { password: "saved-pw" },
      {
        login: (password) => {
          loginCalls += 1;
          events.push(`login:${password}:${loginCalls}`);
          return Promise.resolve(
            loginCalls === 1
              ? {
                  body: { errcode: "M_FORBIDDEN", error: "Invalid password" },
                  ok: false,
                  status: 403,
                }
              : {
                  body: { access_token: "tok-recovered" },
                  ok: true,
                  status: 200,
                }
          );
        },
        register: (password) => {
          events.push(`register:${password}`);
          return Promise.resolve();
        },
        save: (data) => {
          savedWrites.push(data);
        },
      }
    );
    expect(token).toBe("tok-recovered");
    expect(events).toStrictEqual([
      "login:saved-pw:1",
      "register:saved-pw",
      "login:saved-pw:2",
    ]);
    expect(savedWrites).toStrictEqual([
      { password: "saved-pw", token: "tok-recovered" },
    ]);
  });

  it("logs in without re-registering when saved.password already exists on the homeserver, and does not register on non-403 failure", async () => {
    let registers = 0;
    const okToken = await ensureOwnerHomeserverToken(
      { password: "already-registered" },
      {
        login: () =>
          Promise.resolve({
            body: { access_token: "tok-direct" },
            ok: true,
            status: 200,
          }),
        register: () => {
          registers += 1;
          return Promise.resolve();
        },
        save: () => undefined,
      }
    );
    expect([okToken, registers]).toStrictEqual(["tok-direct", 0]);

    await expect(
      ensureOwnerHomeserverToken(
        { password: "saved-pw" },
        {
          login: () =>
            Promise.resolve({
              body: { error: "homeserver starting" },
              ok: false,
              status: 503,
            }),
          register: () => {
            registers += 1;
            return Promise.resolve();
          },
          save: () => undefined,
        }
      )
    ).rejects.toThrow("the homeserver refused his login: homeserver starting");
    expect(registers).toBe(0);
  });
});

describe("cancellable bridge installation and lock serialization", () => {
  const whatsapp = networkNamed("whatsapp");

  it("terminates install subprocesses before releasing bridges.lock so an immediate Retry cannot overlap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-cancel-"));
    const fakeBuilt = join(dir, "fake-bridge");
    writeFileSync(fakeBuilt, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeBuilt, 0o755);
    const pidFile = join(dir, "child.pid");

    let active = 0;
    let maxActive = 0;
    let firstChildDeadBeforeRetry = false;
    const childStarted = Promise.withResolvers<number>();
    const retryStages: BridgeStage[] = [];

    const ac1 = new AbortController();
    const first = ensureBridgeAdded(whatsapp, {
      deps: {
        addHomeserver: async ({ onStage, signal }) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          onStage?.("installing_python");
          try {
            // Spawn a real subprocess with a TERM-resistant descendant holding stdout open.
            await execOk(
              [
                "/bin/sh",
                "-c",
                `trap '' TERM; (trap '' TERM; sleep 30) & echo $! > "${pidFile}"; wait`,
              ],
              { group: true, signal, timeout: 10_000 }
            );
          } finally {
            active -= 1;
          }
        },
        bundledBridge: () => fakeBuilt,
        isAdded: () => true,
        needsAppKeys: () => Promise.resolve(false),
        readLogins: () => Promise.resolve([]),
        restartBridges: () => Promise.resolve(),
        syncBundledBridge: () => false,
      },
      signal: ac1.signal,
    });

    // Wait until the real descendant PID is written to disk.
    const deadline = Date.now() + 3000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    const childPid = Number(readFileSync(pidFile, "utf8").trim());
    expect(Number.isInteger(childPid) && childPid > 1).toBe(true);
    childStarted.resolve(childPid);

    // Queue an immediate Retry while the first call is still running, then cancel the first call.
    const retry = ensureBridgeAdded(whatsapp, {
      deps: {
        addHomeserver: async ({ onStage }) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          try {
            let alive = true;
            try {
              process.kill(childPid, 0);
            } catch {
              alive = false;
            }
            firstChildDeadBeforeRetry = !alive;
            onStage?.("installing_server");
            await Bun.sleep(10);
          } finally {
            active -= 1;
          }
        },
        bundledBridge: () => fakeBuilt,
        ensureRegistration: () => Promise.resolve(),
        isAdded: () => false,
        needsAppKeys: () => Promise.resolve(false),
        readLogins: () => Promise.resolve([]),
        restartBridges: () => Promise.resolve(),
        syncBundledBridge: () => false,
        writeConfig: () => Promise.resolve(),
      },
      onStage: (s) => {
        retryStages.push(s);
      },
    });

    ac1.abort();
    await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));
    await expect(retry).resolves.toStrictEqual({ needsKeys: false });

    expect(maxActive).toBe(1);
    expect(firstChildDeadBeforeRetry).toBe(true);
    expect(retryStages).toStrictEqual([
      "installing_server",
      "configuring",
      "starting_server",
      "waiting_bridge",
    ]);
  });

  it("cancels during readiness wait and releases the lock for a clean retry, and rejects a queued cancelled caller", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-ready-cancel-"));
    const fakeBuilt = join(dir, "fake-bridge");
    writeFileSync(fakeBuilt, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeBuilt, 0o755);

    const waitingReady = Promise.withResolvers<void>();
    const ac1 = new AbortController();
    const first = ensureBridgeAdded(whatsapp, {
      deps: {
        addHomeserver: () => Promise.resolve(),
        bundledBridge: () => fakeBuilt,
        ensureRegistration: () => Promise.resolve(),
        isAdded: () => true,
        needsAppKeys: () => Promise.resolve(false),
        readLogins: () => {
          waitingReady.resolve();
          return Promise.reject(new Error("bridge still starting"));
        },
        restartBridges: () => Promise.resolve(),
        syncBundledBridge: () => false,
      },
      signal: ac1.signal,
    });

    await waitingReady.promise;
    const queuedAc = new AbortController();
    let queuedRan = false;
    const queued = ensureBridgeAdded(whatsapp, {
      deps: {
        addHomeserver: () => {
          queuedRan = true;
          return Promise.resolve();
        },
        bundledBridge: () => fakeBuilt,
        ensureRegistration: () => Promise.resolve(),
        isAdded: () => true,
        needsAppKeys: () => Promise.resolve(false),
        readLogins: () => Promise.resolve([]),
        restartBridges: () => Promise.resolve(),
        syncBundledBridge: () => false,
      },
      signal: queuedAc.signal,
    });

    // Cancel the queued caller WHILE the first caller is STILL running: it must reject promptly without waiting.
    queuedAc.abort();
    await Promise.race([
      expect(queued).rejects.toSatisfy((e: unknown) => isAbortError(e)),
      Bun.sleep(500).then(() => {
        throw new Error(
          "queued cancelled caller waited for the running caller to finish"
        );
      }),
    ]);
    expect(queuedRan).toBe(false);

    // Now cancel the first caller and verify the lock releases cleanly for a subsequent Retry.
    ac1.abort();
    await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));

    const retried = await ensureBridgeAdded(whatsapp, {
      deps: {
        addHomeserver: () => Promise.resolve(),
        bundledBridge: () => fakeBuilt,
        ensureRegistration: () => Promise.resolve(),
        isAdded: () => true,
        needsAppKeys: () => Promise.resolve(false),
        readLogins: () => Promise.resolve([]),
        restartBridges: () => Promise.resolve(),
        syncBundledBridge: () => false,
      },
    });
    expect(retried).toStrictEqual({ needsKeys: false });
  });

  it("never leaves an unhardened homeserver.yaml behind when config generation is cancelled", async () => {
    const saved = existsSync(HOMESERVER_YAML)
      ? readFileSync(HOMESERVER_YAML)
      : undefined;
    rmSync(HOMESERVER_YAML, { force: true });
    try {
      const ac = new AbortController();
      await expect(
        generateHardenedHomeserverConfig(ac.signal, (stagingPath) => {
          writeFileSync(
            stagingPath,
            "enable_registration: true\nfederation_domain_whitelist: null\n"
          );
          ac.abort();
          return Promise.resolve();
        })
      ).rejects.toSatisfy((e: unknown) => isAbortError(e));

      expect(existsSync(HOMESERVER_YAML)).toBe(false);
      expect(existsSync(`${HOMESERVER_YAML}.generating`)).toBe(false);

      // Retry publishes a fully hardened loopback-only homeserver.yaml.
      await generateHardenedHomeserverConfig(undefined, (stagingPath) => {
        writeFileSync(
          stagingPath,
          "enable_registration: true\nfederation_domain_whitelist: null\n"
        );
        return Promise.resolve();
      });
      const published = readYaml(HOMESERVER_YAML);
      expect(published.enable_registration).toBe(false);
      expect(published.federation_domain_whitelist).toStrictEqual([]);
      expect(published.redaction_retention_period).toBeNull();
      expect(published.trusted_key_servers).toStrictEqual([]);
      expect(published.max_upload_size).toBe("1T");
      expect(published.listeners).toStrictEqual([
        expect.objectContaining({ bind_addresses: ["127.0.0.1"], tls: false }),
      ]);
    } finally {
      if (saved) {
        writeFileSync(HOMESERVER_YAML, saved);
      } else {
        rmSync(HOMESERVER_YAML, { force: true });
      }
    }
  });

  it("recovers bridge registration and homeserver app_service_config_files when cancelled after config.yaml is written", async () => {
    const savedHs = existsSync(HOMESERVER_YAML)
      ? readFileSync(HOMESERVER_YAML)
      : undefined;
    const bridgeDir = join(BRIDGES, whatsapp.name);
    rmSync(bridgeDir, { force: true, recursive: true });
    mkdirSync(join(HOMESERVER_YAML, ".."), { recursive: true });
    writeFileSync(HOMESERVER_YAML, "app_service_config_files: []\n");

    const dir = mkdtempSync(join(tmpdir(), "bridge-reg-recover-"));
    const marker = join(dir, "gen-started");
    const fakeBridge = join(dir, "fake-wa-bridge");
    // Handles `-c <path> -e` (writes example config) and `-g -c <cfg> -r <reg>` (blocks on first attempt, succeeds on retry).
    writeFileSync(
      fakeBridge,
      `#!/bin/sh
mode=""
cfg=""
reg=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -e) mode="e"; shift ;;
    -g) mode="g"; shift ;;
    -c) cfg="$2"; shift 2 ;;
    -r) reg="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$mode" = "e" ]; then
  cat > "$cfg" <<'YAML'
appservice:
  port: 29318
bridge: {}
database: {}
homeserver: {}
YAML
  exit 0
fi
if [ "$mode" = "g" ]; then
  if [ ! -f "${marker}" ]; then
    touch "${marker}"
    sleep 30
  fi
  printf 'id: whatsapp\nas_token: test-token\n' > "$reg"
  exit 0
fi
exit 1
`
    );
    chmodSync(fakeBridge, 0o755);

    try {
      const ac = new AbortController();
      const first = ensureBridgeAdded(whatsapp, {
        deps: {
          addHomeserver: () => Promise.resolve(),
          bundledBridge: () => fakeBridge,
          needsAppKeys: () => Promise.resolve(false),
          readLogins: () => Promise.resolve([]),
          restartBridges: () => Promise.resolve(),
        },
        signal: ac.signal,
      });

      const deadline = Date.now() + 3000;
      while (!existsSync(marker) && Date.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(existsSync(marker)).toBe(true);
      ac.abort();
      await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));

      // Config was published atomically, but registration was interrupted.
      expect(existsSync(join(bridgeDir, "config.yaml"))).toBe(true);
      expect(existsSync(join(bridgeDir, "registration.yaml"))).toBe(false);
      expect(existsSync(join(bridgeDir, "registration.yaml.generating"))).toBe(
        false
      );

      // Retry runs through real ensureBridgeAdded + ensureRegistration and finishes registration cleanly.
      const retried = await ensureBridgeAdded(whatsapp, {
        deps: {
          addHomeserver: () => Promise.resolve(),
          bundledBridge: () => fakeBridge,
          needsAppKeys: () => Promise.resolve(false),
          readLogins: () => Promise.resolve([]),
          restartBridges: () => Promise.resolve(),
        },
      });
      expect(retried).toStrictEqual({ needsKeys: false });
      const regPath = join(bridgeDir, "registration.yaml");
      expect(existsSync(regPath)).toBe(true);
      const hs = readYaml(HOMESERVER_YAML);
      expect(hs.app_service_config_files).toContain(regPath);
    } finally {
      rmSync(bridgeDir, { force: true, recursive: true });
      rmSync(dir, { force: true, recursive: true });
      if (savedHs) {
        writeFileSync(HOMESERVER_YAML, savedHs);
      } else {
        rmSync(HOMESERVER_YAML, { force: true });
      }
    }
  });
});

test("WhatsApp requests bounded history only when generating a new config", () => {
  const options = { asToken: null, gate: OPEN, network: "whatsapp" as const };
  const existing = {
    ...GENERATED,
    network: {
      history_sync: {
        full_sync_config: { size_mb: 100 },
        request_full_sync: false,
      },
    },
  };
  expect(bridgeConfigOf(existing, options)).toEqual({
    ...existing,
    backfill: CAUGHT_UP,
  });
  expect(bridgeConfigOf(existing, { ...options, fresh: true })).toEqual({
    ...existing,
    backfill: {
      ...CAUGHT_UP,
      max_initial_messages: 200,
      queue: { enabled: false },
    },
    network: {
      history_sync: {
        full_sync_config: { size_mb: 100 },
        request_full_sync: true,
        max_initial_conversations: 50,
        media_requests: { auto_request_media: false },
      },
    },
  });
  expect(
    bridgeConfigOf(GENERATED, { ...options, fresh: true, network: "line" })
  ).toEqual({ ...GENERATED, backfill: CAUGHT_UP });
});

test("whatsapp-over-100-mib: a bridge that limits its downloads takes the largest file any network states; one with no such limit keeps its config", () => {
  const options = { asToken: null, gate: OPEN };
  for (const network of ["whatsapp", "telegram", "messenger"] as const) {
    expect(
      bridgeConfigOf(
        { ...GENERATED, matrix: { max_download_size: -1, other: 1 } },
        { ...options, network }
      )
    ).toMatchObject({
      matrix: {
        max_download_size: 4 * 1024 ** 3,
        message_status_events: true,
        other: 1,
      },
    });
  }
  // LINE's mautrix knows no such key, and would drop it at each start.
  expect(
    bridgeConfigOf(
      { ...GENERATED, matrix: { other: 1 } },
      { ...options, network: "line" }
    )
  ).toMatchObject({ matrix: { message_status_events: true, other: 1 } });
  expect(
    bridgeConfigOf(GENERATED, { ...options, network: "line" })
  ).not.toHaveProperty("matrix");
});

// 29 Dec 2026: nothing started the bridges again after launchd lost their job; his WhatsApp Send was refused.
describe("bridges-never-brought-back", () => {
  /** One pass: whether launchd has the job at each look, and what each turn of the lock finds. */
  const pass = async ({
    hosts = [true, true],
    isServed = true,
    stopped,
  }: {
    hosts?: boolean[];
    isServed?: boolean;
    stopped: boolean[];
  }) => {
    const done: string[] = [];
    const isBack = await bringBackBridges({
      inTurn: async (run) => {
        done.push("turn");
        return await run();
      },
      isHost: () => hosts.shift() ?? false,
      isServed: () => isServed,
      isStopped: () => Promise.resolve(stopped.shift() ?? false),
      restart: () => {
        done.push("restart");
        return Promise.resolve();
      },
    });
    return { done, isBack };
  };

  it("a job launchd lost is started again, once, in turn", async () => {
    expect(await pass({ stopped: [true, true] })).toEqual({
      done: ["turn", "restart"],
      isBack: true,
    });
  });

  it("bridges that run, or were never set up, are left alone", async () => {
    const left = { done: [], isBack: false };
    expect(await pass({ stopped: [false] })).toEqual(left);
    expect(await pass({ isServed: false, stopped: [true] })).toEqual(left);
  });

  it("a restart, a move or a takeover that came while it waited its turn is never undone", async () => {
    const left = { done: ["turn"], isBack: false };
    expect(await pass({ stopped: [true, false] })).toEqual(left);
    expect(await pass({ hosts: [false], stopped: [true, true] })).toEqual(left);
    // The move's mark came during the second look.
    expect(await pass({ hosts: [true, false], stopped: [true, true] })).toEqual(
      left
    );
  });

  it("a test never starts the real ones", async () => {
    mkdirSync(dirname(HOMESERVER_YAML), { recursive: true });
    const had = existsSync(HOMESERVER_YAML);
    if (!had) {
      writeFileSync(HOMESERVER_YAML, "");
    }
    try {
      await expect(
        bringBackBridges({
          isHost: () => true,
          isStopped: () => Promise.resolve(true),
        })
      ).rejects.toThrow(/would change the Life running on this Mac/);
    } finally {
      if (!had) {
        rmSync(HOMESERVER_YAML, { force: true });
      }
    }
  });
});

describe("double-puppet-stays-on-after-fail: the app gives the bridges a gate changed by hand", () => {
  const OPEN: PortalJoins = {
    doublePuppet: ["whatsapp", "linkedin"],
    failedWhy: null,
    passedAt: "2026-12-29T10:00:00.000Z",
    proofRooms: [],
  };
  const FAILED: PortalJoins = {
    ...OPEN,
    doublePuppet: [],
    failedWhy: "made up",
    passedAt: null,
  };
  const pass = async (
    given: unknown,
    gate: PortalJoins,
    { isHost = true, isWorking = true, now = 0 } = {}
  ) => {
    const heals: boolean[] = [];
    const isHealed = await applyPortalJoins({
      gate: () => gate,
      given: () => given,
      heal: (isWanted) => {
        heals.push(isWanted());
        return isWorking
          ? Promise.resolve()
          : Promise.reject(new Error("made-up restart failure"));
      },
      isHost: () => isHost,
      isServed: () => true,
      now: () => now,
    }).catch(() => "failed");
    return { heals, isHealed };
  };
  const healed = { heals: [true], isHealed: true };
  const left = { heals: [], isHealed: false };

  it("a --fail, or a network turned on, reaches them at once", async () => {
    expect(await pass(["linkedin", "whatsapp"], FAILED)).toEqual(healed);
    expect(await pass(["linkedin"], OPEN)).toEqual(healed);
  });

  it("nothing new, a first set up or a Mac that is not the host restarts nothing", async () => {
    expect(await pass(["linkedin", "whatsapp"], OPEN)).toEqual(left);
    expect(await pass([], FAILED)).toEqual(left);
    expect(await pass(["linkedin"], FAILED, { isHost: false })).toEqual(left);
  });

  it("a restart that failed is tried again, five minutes later", async () => {
    const at = (now: number, isWorking: boolean) =>
      pass(["linkedin"], FAILED, { isWorking, now });
    expect(await at(1000, false)).toEqual({
      heals: [true],
      isHealed: "failed",
    });
    expect(await at(11_000, true)).toEqual(left);
    // Another change by hand never waits for it.
    expect(await pass(["linkedin"], OPEN, { now: 12_000 })).toEqual(healed);
    expect(await at(13_000, false)).toEqual({
      heals: [true],
      isHealed: "failed",
    });
    expect(await at(313_000, true)).toEqual(healed);
  });

  it("a --fail after a turn-on that stopped partway still turns it off", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "life-given-")), "given.json");
    const given = (isListed = false) => doublePuppetGiven(path, () => isListed);
    expect(given()).toEqual([]);
    // An install from before the record, its registration listed: unknown, so it is given again.
    expect(await pass(given(true), FAILED)).toEqual(healed);
    await expect(
      givingDoublePuppet(
        ["linkedin"],
        () => Promise.reject(new Error("made-up slow homeserver")),
        path
      )
    ).rejects.toThrow("made-up slow homeserver");
    expect(await pass(given(), FAILED)).toEqual(healed);
    await givingDoublePuppet([], () => Promise.resolve(), path);
    expect(await pass(given(), FAILED)).toEqual(left);
  });

  it("adding a bridge under a newly opened gate invalidates the applied record before --fail", async () => {
    const appliedPath = join(BRIDGES, "double-puppet-applied.json");
    const linkedin = networkNamed("linkedin");
    const bridgeDir = join(BRIDGES, linkedin.name);
    const savedHs = existsSync(HOMESERVER_YAML)
      ? readFileSync(HOMESERVER_YAML)
      : undefined;
    const savedGate = existsSync(PORTAL_JOINS)
      ? readFileSync(PORTAL_JOINS)
      : undefined;
    const savedApplied = existsSync(appliedPath)
      ? readFileSync(appliedPath)
      : undefined;
    const savedSecret = existsSync(SECRETS.doublePuppet)
      ? readFileSync(SECRETS.doublePuppet)
      : undefined;
    const dir = mkdtempSync(join(tmpdir(), "bridge-add-dp-"));
    const fakeBridge = join(dir, "fake-li-bridge");
    writeFileSync(
      fakeBridge,
      `#!/bin/sh
mode=""
cfg=""
reg=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -e) mode="e"; shift ;;
    -g) mode="g"; shift ;;
    -c) cfg="$2"; shift 2 ;;
    -r) reg="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$mode" = "e" ]; then
  cat > "$cfg" <<'YAML'
appservice:
  port: 29319
bridge: {}
database: {}
homeserver: {}
YAML
  exit 0
fi
if [ "$mode" = "g" ]; then
  printf 'id: linkedin\\nas_token: test-token\\n' > "$reg"
  exit 0
fi
exit 1
`
    );
    chmodSync(fakeBridge, 0o755);
    const addDeps = {
      addHomeserver: () => Promise.resolve(),
      bundledBridge: () => fakeBridge,
      needsAppKeys: () => Promise.resolve(false),
      readLogins: () => Promise.resolve([]),
      restartBridges: () => Promise.resolve(),
    };

    try {
      rmSync(bridgeDir, { force: true, recursive: true });
      mkdirSync(dirname(HOMESERVER_YAML), { recursive: true });
      writeFileSync(HOMESERVER_YAML, "app_service_config_files: []\n");
      mkdirSync(dirname(SECRETS.doublePuppet), { recursive: true });

      // Fresh install with empty gate leaves double-puppet-applied.json absent.
      rmSync(appliedPath, { force: true });
      writeFileSync(PORTAL_JOINS, JSON.stringify(FAILED));
      await ensureBridgeAdded(linkedin, { deps: addDeps });
      expect(existsSync(appliedPath)).toBe(false);
      expect(doublePuppetGiven()).toEqual([]);

      // Applied record is [], gate enables LinkedIn, add runs before reconciliation.
      rmSync(bridgeDir, { force: true, recursive: true });
      writeFileSync(appliedPath, "[]");
      writeFileSync(
        PORTAL_JOINS,
        JSON.stringify({ ...OPEN, doublePuppet: ["linkedin"] })
      );
      await ensureBridgeAdded(linkedin, { deps: addDeps });

      const config = readYaml(join(bridgeDir, "config.yaml")) as {
        double_puppet?: { secrets?: Record<string, string> };
      };
      expect(config.double_puppet?.secrets).toBeDefined();
      expect(JSON.parse(readFileSync(appliedPath, "utf8"))).toBeNull();

      // --fail arrives before the watcher heals: watcher must still reconcile.
      writeFileSync(PORTAL_JOINS, JSON.stringify(FAILED));
      expect(await pass(doublePuppetGiven(), FAILED)).toEqual(healed);
    } finally {
      rmSync(bridgeDir, { force: true, recursive: true });
      rmSync(dir, { force: true, recursive: true });
      if (savedHs) {
        writeFileSync(HOMESERVER_YAML, savedHs);
      } else {
        rmSync(HOMESERVER_YAML, { force: true });
      }
      if (savedGate) {
        writeFileSync(PORTAL_JOINS, savedGate);
      } else {
        rmSync(PORTAL_JOINS, { force: true });
      }
      if (savedApplied) {
        writeFileSync(appliedPath, savedApplied);
      } else {
        rmSync(appliedPath, { force: true });
      }
      if (savedSecret) {
        writeFileSync(SECRETS.doublePuppet, savedSecret);
      } else {
        rmSync(SECRETS.doublePuppet, { force: true });
      }
    }
  });
});
