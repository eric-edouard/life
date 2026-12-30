import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../apps/server/src/core/paths";
import { macLinkRelayModeOf } from "../../apps/server/src/host/connector/mac-link";
import { signInCodex } from "../../apps/server/src/models/providers/codex/codex";
import { execSyncResult } from "../shared/script-cli";
import { createCleanEnv, installMarkerShim, readMarkerLog } from "./clean-env";
import {
  assertNoBundledToolShadow,
  runPackagedOnboarding,
} from "./packaged-onboarding";
import {
  assertNativePairingQr,
  parseLsofUdpAddresses,
  parseProcNetListeningInodes,
  parseProcNetUdpAddresses,
} from "./pair-fixture";

test("the offline phone accepts only the native QR matching the opaque handle and screen", () => {
  const reply = "life://pair?code=ABC123&qr=abcd-1234\nexit: 0\n";
  const direct = `life://pair?code=ABC123&life=https://host.invalid&phoneProof=${"p".repeat(43)}`;
  const native = `${direct}&mac=${"a".repeat(64)}&relay=https://relay.invalid`;
  assertNativePairingQr(reply, "ABC123", native);
  assertNativePairingQr(
    reply.replace("ABC123", "DEF456"),
    "DEF456",
    native.replace("ABC123", "DEF456")
  );
  for (const [response, code, qr] of [
    [reply, null, native],
    [reply, "ABC123", direct],
    [reply, "ABC123", reply],
    [reply, "ABC123", native.replace("ABC123", "ABC1234")],
    [reply, "DEF456", native.replace("ABC123", "DEF456")],
    [reply, "ABC123", native.replace("phoneProof=", "phoneProof=!")],
    [reply, "ABC123", native.replace("mac=", "mac=!")],
    [reply, "ABC123", native.split("&relay=")[0] ?? ""],
    [reply.replace("&qr=", "&activityProof=secret&qr="), "ABC123", native],
  ] as const) {
    expect(() => assertNativePairingQr(response, code, qr)).toThrow(
      "Expected an opaque setup handle and matching native phone QR"
    );
  }
});

test("clean-env isolates directories, disables reporting via real settings + fail-closed proxy, and breaks raw git commit", () => {
  const clean = createCleanEnv({ hostileGit: true });
  try {
    const repo = join(clean.root, "raw-repo");
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "note.txt"), "hello\n");

    const {
      GIT_DIR: _d,
      GIT_INDEX_FILE: _i,
      GIT_WORK_TREE: _w,
      ...envWithHostileHome
    } = clean.env;

    const init = Bun.spawnSync(["git", "-C", repo, "init"], {
      env: envWithHostileHome,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(init.exitCode).toBe(0);
    Bun.spawnSync(["git", "-C", repo, "add", "note.txt"], {
      env: envWithHostileHome,
      stderr: "pipe",
      stdout: "pipe",
    });
    const rawCommit = Bun.spawnSync(
      [
        "git",
        "-C",
        repo,
        "commit",
        "-m",
        "should fail under hostile gitconfig",
      ],
      {
        env: envWithHostileHome,
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    expect(rawCommit.exitCode).not.toBe(0);

    // Real outbound reporting opt-out (strict Reporting schema) + fail-closed proxy (loopback allowed).
    const seeded = z
      .object({
        reporting: z.object({
          analytics: z.boolean(),
          diagnostics: z.boolean(),
          setup: z.boolean(),
        }),
      })
      .parse(
        JSON.parse(readFileSync(join(clean.stateDir, "settings.json"), "utf8"))
      );
    expect(seeded.reporting).toStrictEqual({
      analytics: false,
      diagnostics: false,
      setup: false,
    });
    expect(clean.env.NODE_ENV).toBeUndefined();
    expect(clean.env.LIFE_NOW).toBeDefined();
    expect(clean.env.LIFE_MACHINE_DIR).toBe(clean.machineDir);
    expect(clean.env.HTTPS_PROXY).toBe("http://127.0.0.1:9");
    expect(clean.env.NO_PROXY).toBe("127.0.0.1,localhost,::1");
    expect(clean.env.HOME).toBe(clean.homeDir);
    expect(clean.env.LIFE_OWNER_DATA_DIR).toBe(clean.dataDir);
    expect(clean.env.LIFE_STATE_DIR).toBe(clean.stateDir);
  } finally {
    clean.cleanup();
  }
});

test("macLinkRelayModeOf disables public iroh relay in measured copies (zero UDP/relay egress)", () => {
  const calls: string[] = [];
  const fakeRelayMode = {
    customFromUrls: (urls: string[]) => {
      calls.push(`custom:${urls.join(",")}`);
      return "custom";
    },
    disabled: () => {
      calls.push("disabled");
      return "disabled";
    },
  };

  expect(macLinkRelayModeOf(fakeRelayMode, true)).toBe("disabled");
  expect(macLinkRelayModeOf(fakeRelayMode, false)).toBe("custom");
  expect(calls[0]).toBe("disabled");
  expect(calls[1]).toContain("custom:https://");
});

test("installMarkerShim handles embedded JSON quotes, UTF-8 BOMs, and exposes shadowing across platforms", () => {
  const clean = createCleanEnv();
  try {
    const shimDir = join(clean.root, "shims");
    const shadowDir = join(clean.root, "bundled-shadow");
    const markerFile = join(clean.root, "markers.jsonl");
    const shadowMarkerFile = join(clean.root, "shadow-markers.jsonl");

    const shimBin = "gog";
    installMarkerShim(shimDir, shimBin, markerFile, {
      exitCode: 0,
      stdout: '{"loggedIn":true,"authMethod":"oauth"}\n',
    });
    installMarkerShim(shadowDir, shimBin, shadowMarkerFile, {
      exitCode: 0,
      stdout: "bundled-gog\n",
    });

    // When shimDir leads PATH, the synthetic shim marker is recorded with valid JSON array argv & JSON stdout intact.
    const direct = execSyncResult([shimBin, "auth", "status"], {
      env: { ...clean.env, PATH: `${shimDir}${delimiter}${clean.env.PATH}` },
    });
    expect(direct.code).toBe(0);
    expect(JSON.parse(direct.stdout)).toStrictEqual({
      authMethod: "oauth",
      loggedIn: true,
    });
    expect(readMarkerLog(markerFile)).toMatchObject([
      { argv: ["auth", "status"], bin: shimBin },
    ]);

    // BOM-prefixed Windows PowerShell logs parse cleanly too.
    const bomFile = join(clean.root, "bom-markers.jsonl");
    writeFileSync(
      bomFile,
      `\uFEFF${JSON.stringify({ argv: ["a"], bin: "codex", cwd: "C:\\tmp", pid: 1, ts: "2026-12-20T00:00:00Z" })}\r\n`
    );
    expect(readMarkerLog(bomFile)).toMatchObject([
      { argv: ["a"], bin: "codex" },
    ]);

    // When a bundled tool precedes shimDir on PATH, marker assertion detects that shimDir was NOT invoked.
    const shadowed = execSyncResult([shimBin, "auth", "status"], {
      env: {
        ...clean.env,
        PATH: `${shadowDir}${delimiter}${shimDir}${delimiter}${clean.env.PATH}`,
      },
    });
    expect(shadowed.code).toBe(0);
    expect(readMarkerLog(markerFile)).toHaveLength(1);
    expect(readMarkerLog(shadowMarkerFile)).toHaveLength(1);
  } finally {
    clean.cleanup();
  }
});

test("signInCodex drives real marker-emitting codex shim through cancel, retry, and no-repeat login", async () => {
  const clean = createCleanEnv();
  try {
    const shimDir = join(clean.root, "shims");
    const markerFile = join(clean.root, "codex-markers.jsonl");
    const codexHome = join(clean.root, "codex-home");

    // 1. Blocking login -> cancel mid-login via AbortController.
    const codexShim = installMarkerShim(shimDir, "codex", markerFile, {
      exitCode: 0,
      rules: [
        { exitCode: 1, matchArgv: ["login", "status"] },
        { exitCode: 0, matchArgv: ["login"], sleepMs: 30_000 },
      ],
    });
    const fakeResolve = () =>
      Promise.resolve({
        binary: {
          identity: {
            ctimeMs: 0,
            dev: 0,
            ino: 0,
            mtimeMs: 0,
            path: codexShim,
            sha256: "0".repeat(64),
            size: 0,
          },
          sourcePath: codexShim,
          stagedPath: codexShim,
        },
        ok: true as const,
        rejections: [],
      });
    const controller = new AbortController();
    const cancelRun = signInCodex({
      codexHome,
      resolveBinary: fakeResolve,
      signal: controller.signal,
    });
    const waitDeadline = Date.now() + 10_000;
    while (
      !readMarkerLog(markerFile).some(
        (m) => m.bin === "codex" && m.argv.length === 1 && m.argv[0] === "login"
      ) &&
      Date.now() < waitDeadline
    ) {
      await Bun.sleep(50);
    }
    controller.abort();
    expect(await cancelRun).toBe(1);

    // 2. Retry when signed in -> succeeds and never re-invokes `codex login`.
    installMarkerShim(shimDir, "codex", markerFile, {
      exitCode: 0,
      rules: [
        { exitCode: 0, matchArgv: ["login", "status"] },
        {
          exitCode: 99,
          matchArgv: ["login"],
          stderr: "unexpected repeat login",
        },
      ],
    });
    expect(
      await signInCodex({
        codexHome,
        resolveBinary: fakeResolve,
      })
    ).toBe(0);

    const markers = readMarkerLog(markerFile).filter((m) => m.bin === "codex");
    const loginStarts = markers.filter(
      (m) => m.argv.length === 1 && m.argv[0] === "login"
    );
    expect(markers).toHaveLength(3);
    expect(loginStarts).toHaveLength(1);
  } finally {
    clean.cleanup();
  }
}, 30_000);

test("assertNoBundledToolShadow refuses synthetic provider runs against packaged helpers or bundled gog/claude", () => {
  const clean = createCleanEnv();
  try {
    const winApp = join(clean.root, "win-app");
    const winTools = join(winApp, "tools", "bin");
    mkdirSync(winTools, { recursive: true });
    writeFileSync(join(winApp, "life.exe"), "");
    writeFileSync(join(winTools, "gog.exe"), "");
    expect(() =>
      assertNoBundledToolShadow([join(winApp, "life.exe")], ["gog", "claude"])
    ).toThrow(/shadow synthetic shim/u);

    const macHelpers = join(clean.root, "Life.app", "Contents", "Helpers");
    mkdirSync(macHelpers, { recursive: true });
    writeFileSync(join(macHelpers, "life"), "");
    expect(() =>
      assertNoBundledToolShadow([join(macHelpers, "life")], ["gog", "claude"])
    ).toThrow(/compiled helper/u);

    // Checkout bun runtime has no bundled gog/claude beside it and is allowed.
    expect(() =>
      assertNoBundledToolShadow(
        [
          process.execPath,
          join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        ],
        ["gog", "claude"]
      )
    ).not.toThrow();
  } finally {
    clean.cleanup();
  }
});

test("parseLsofUdpAddresses extracts direct loopback IPv4 and IPv6 addresses on macOS", () => {
  const sample = [
    "COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
    "life    12345 demo   18u  IPv4 0x1234567890abcdef      0t0  UDP *:54321",
    "life    12345 demo   19u  IPv6 0x1234567890abcde0      0t0  UDP [::]:54322",
    "life    12345 demo   20u  IPv4 0x1234567890abcde1      0t0  UDP 127.0.0.1:54323",
    "life    12345 demo   21u  IPv4 0x1234567890abcde2      0t0  UDP 10.0.0.5:9999",
  ].join("\n");
  expect(parseLsofUdpAddresses(sample)).toStrictEqual([
    "127.0.0.1:54321",
    "[::1]:54322",
    "127.0.0.1:54323",
  ]);
});

test("Linux /proc/net socket parsers find listening TCP inodes and loopback UDP endpoints", () => {
  const tcpSample = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:C15C 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 123456 1 0000000000000000 100 0 0 10 0",
    "   1: 0100007F:C15C 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 999999 1 0000000000000000 100 0 0 10 0",
    "   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 555555 1 0000000000000000 100 0 0 10 0",
  ].join("\n");
  // 0xC15C === 49500
  expect([...parseProcNetListeningInodes(tcpSample, 49_500)]).toStrictEqual([
    "123456",
  ]);

  const pidInodes = new Set(["2001", "2002", "2003", "2004"]);
  const udp4Sample = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 00000000:D431 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 2001 2 0000000000000000 0",
    "   1: 0100007F:D433 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 2002 2 0000000000000000 0",
    "   2: 0500000A:270F 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 2003 2 0000000000000000 0",
    "   3: 00000000:1111 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 8888 2 0000000000000000 0",
  ].join("\n");
  expect(
    parseProcNetUdpAddresses(udp4Sample, pidInodes, "ipv4", true)
  ).toStrictEqual(["127.0.0.1:54321", "127.0.0.1:54323"]);

  const udp6Sample = [
    "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 00000000000000000000000000000000:D432 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 2004 2 0000000000000000 0",
  ].join("\n");
  expect(
    parseProcNetUdpAddresses(udp6Sample, pidInodes, "ipv6", true)
  ).toStrictEqual(["[::1]:54322"]);
});

test("genuine onboarding suite runs zero-fake init, loopback pairing, /mcp reads, clean stop, and persisted restart (packaged helper when LIFE_PACKAGED_HELPER is set)", async () => {
  // Packaged helpers run the genuine zero-fake suite only (never combined with synthetic provider shims).
  const packaged = process.env.LIFE_PACKAGED_HELPER;
  const cmd =
    packaged !== undefined && packaged !== ""
      ? [packaged]
      : [
          process.execPath,
          join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        ];
  const report = await runPackagedOnboarding({
    cmd,
    lifeCodeDir: LIFE_CODE_DIR,
    syntheticProviders: false,
  });
  expect(report.genuinePassed).toBe(true);
  expect(report.dataRepoHasZeroRemotes).toBe(true);
  expect(report.mcpReadsVerified).toBe(5);
  expect(report.pairedAndPersisted).toBe(true);
  expect(report.unpairedRestartVerified).toBe(true);
  expect(report.staleLockFiles).toStrictEqual([]);
  expect(report.metrics.launchToFirstActionMs).toBeGreaterThanOrEqual(0);
  expect(report.metrics.launchToPairMs).toBeGreaterThanOrEqual(0);
  expect(report.metrics.pairToFirstStatusReadMs).toBeGreaterThanOrEqual(0);
  expect(report.metrics.gatewayAliveAfterMcpReads).toBe(true);
  expect(typeof report.capableMacLocalVoiceSeeded).toBe("boolean");
}, 90_000);

test("synthetic provider onboarding drives checkout Life CLI through Claude + Google cancel/retry/no-repeat-consent", async () => {
  const report = await runPackagedOnboarding({
    cmd: [
      process.execPath,
      join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
    ],
    lifeCodeDir: LIFE_CODE_DIR,
    syntheticProviders: true,
  });
  expect(report.genuinePassed).toBe(true);
  expect(report.syntheticClaudeMarkers).toBeGreaterThanOrEqual(3);
  expect(report.syntheticGogMarkers).toBeGreaterThanOrEqual(6);
  expect(report.noRepeatConsentVerified).toBe(true);
}, 90_000);
