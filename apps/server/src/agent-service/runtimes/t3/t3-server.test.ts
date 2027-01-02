import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { z } from "zod";

import { memoryCodexHome } from "../../../core/codex-login";
import { held, takeOwned } from "../../../core/lock";
import { agentEnvOf } from "../send-guard-env";
import {
  mainHelperRefusalOf,
  providerAskRefusalOf,
  providerPublishRefusalOf,
  readsRefusalOf,
  sendRefusalOf,
  T3_ENVIRONMENT_ID_FILE_ENV,
} from "../tool-guard";
import type { T3Launch, T3ServerDeps } from "./t3-server";
import {
  bootstrapTokenOf,
  containWindowsT3,
  embeddedT3FilesOf,
  isReadinessProof,
  readinessProofOf,
  startT3Server,
  T3_ENV_KEYS,
  T3_SETTINGS_LIFE_HOLDS,
  T3ServerRefused,
  t3LaunchOf,
  t3SettingsOf,
} from "./t3-server";
import { writeT3Settings } from "./t3-settings";

const files = embeddedT3FilesOf("/Applications/Life.app/Contents/Resources/t3");
const secrets = {
  bootstrapSecret: "b".repeat(64),
  readinessSecret: "r".repeat(64),
};
const bases: string[] = [];
const newBase = () => {
  const base = mkdtempSync(join(tmpdir(), "t3-server-"));
  bases.push(base);
  return base;
};
afterEach(() => {
  for (const b of bases.splice(0)) {
    rmSync(b, { force: true, recursive: true });
  }
});

/**
 * A fake boundary: a "server" that proves itself (or not) and exits on SIGTERM (or not). No process, no port.
 * `signals` records each group signal; `launches` each launch handed to spawn and what came down its bootstrap pipe.
 */
function fakeDeps(o: {
  answers?: "proof" | "wrong" | "none";
  exitsBeforeReady?: boolean;
  ignoresTerm?: boolean;
  job?: boolean;
  portFree?: boolean;
  spawnThrows?: boolean;
}) {
  let clock = 1_000_000;
  let exit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => {
    exit = resolve;
  });
  const signals: string[] = [];
  const launches: { bootstrap: string; launch: T3Launch }[] = [];
  let readiness = "";
  const pipe = join(newBase(), "pipe");
  const deps: T3ServerDeps = {
    askReadiness: (_url, challenge) => {
      if (o.answers === "none") {
        return Promise.resolve(undefined);
      }
      const secret = o.answers === "wrong" ? "not-this-launch" : readiness;
      return Promise.resolve(readinessProofOf(secret, challenge));
    },
    isPortFree: () => Promise.resolve(o.portFree ?? true),
    killGroup: (group, signal) => {
      signals.push(`${group}:${signal}`);
      if (signal === "SIGKILL" || o.ignoresTerm !== true) {
        exit(signal === "SIGKILL" ? null : 0);
      }
      return true;
    },
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    spawn: (launch) => {
      if (o.spawnThrows === true) {
        throw new Error("no node");
      }
      readiness = z
        .object({ desktopReadinessSecret: z.string() })
        .parse(JSON.parse(launch.bootstrap)).desktopReadinessSecret;
      launches.push({ bootstrap: launch.bootstrap, launch });
      if (o.exitsBeforeReady === true) {
        exit(1);
      }
      if (o.job === true) {
        return {
          closeJob: () => {
            signals.push("job closed");
            exit(null);
          },
          exited,
          pid: 4242,
        };
      }
      return { bootstrapFd: openSync(pipe, "w"), exited, pid: 4242 };
    },
  };
  return { deps, launches, pipe, signals };
}

/** A T3 setting about provider checks or updates (`autoUpdateProviders`, its update checks). */
const isProviderKey = (key: string) => /Provider/u.test(key);

describe("the launch", () => {
  test("desktop mode on loopback, its secrets only on the bootstrap pipe, no secret of Life's in its environment", () => {
    process.env.LIFE_TEST_SECRET = "must-not-leak";
    const launch = t3LaunchOf(
      {
        base: "/state/t3",
        files,
        now: 0,
        port: 46_204,
        secrets,
      },
      false
    );
    delete process.env.LIFE_TEST_SECRET;
    expect(launch.args).toEqual([
      files.node,
      files.bin,
      ...["--mode", "desktop", "--host", "127.0.0.1", "--port", "46204"],
      ...["--base-dir", "/state/t3", "--no-browser", "--bootstrap-fd", "3"],
    ]);
    expect(launch.args.join(" ")).not.toContain(secrets.bootstrapSecret);
    const allowed = new Set<string>([
      ...T3_ENV_KEYS,
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
      "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
      "CLAUDE_CODE_DISABLE_CRON",
      "CLAUDE_CODE_ENABLE_TODO_TOOLS",
      "CLAUDE_ENV_FILE",
      "DO_NOT_TRACK",
      "HOME",
      T3_ENVIRONMENT_ID_FILE_ENV,
      "MCP_CONNECTION_NONBLOCKING",
      "ORT_DISABLE_TELEMETRY",
      "PATH",
      "T3CODE_LAN",
      "T3CODE_TELEMETRY_ENABLED",
      "TMPDIR",
    ]);
    expect(Object.keys(launch.env).filter((k) => !allowed.has(k))).toEqual([]);
    expect(launch.env.HOME).toBe("/state/t3/home");
    expect(launch.env[T3_ENVIRONMENT_ID_FILE_ENV]).toBe(
      "/state/t3/userdata/environment-id"
    );
    expect(launch.env.DO_NOT_TRACK).toBe("1");
    expect(launch.env.ORT_DISABLE_TELEMETRY).toBe("1");
    expect(launch.env.T3CODE_TELEMETRY_ENABLED).toBe("false");
    expect(launch.env.T3CODE_LAN).toBe("false");
    // His settings file is no longer read: the window it set is held here, and Claude keeps no memory of its own.
    expect(launch.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("400000");
    expect(launch.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(launch.env.CLAUDE_CODE_ENABLE_TODO_TOOLS).toBe("1");
    // A resumed Claude session boots without waiting on MCP servers (T3 blocks on them unless told).
    expect(launch.env.MCP_CONNECTION_NONBLOCKING).toBe("1");
    // A kept Claude process holds no scheduled job of its own.
    expect(launch.env.CLAUDE_CODE_DISABLE_CRON).toBe("1");
    expect(JSON.stringify(launch.env)).not.toContain(secrets.readinessSecret);
    const bootstrap = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(launch.bootstrap));
    expect(bootstrap).toMatchObject({
      desktopAppUpdate: false,
      host: "127.0.0.1",
      mode: "desktop",
      noBrowser: true,
      port: 46_204,
      t3Home: "/state/t3",
      tailscaleServeEnabled: false,
    });
    expect(bootstrap.desktopTelemetryFd).toBeUndefined();
    expect(bootstrap.otlpTracesUrl).toBeUndefined();
    expect(launch.bootstrap.endsWith("\n")).toBe(true);
    expect(launch.bootstrap.split("\n")).toHaveLength(2);
  });

  test("Windows uses private folders and gives only stdin the launch secrets", () => {
    const base = "C:\\Life data\\t3";
    const dir = "C:\\Life app\\t3";
    const winFiles = embeddedT3FilesOf(dir, true);
    const launch = t3LaunchOf(
      { base, files: winFiles, now: 0, port: 46_204, secrets },
      true
    );
    expect(launch.args.slice(0, 2)).toEqual([
      win32.join(dir, "bin", "node.exe"),
      win32.join(dir, "dist", "bin.mjs"),
    ]);
    expect(launch.args.slice(-2)).toEqual(["--bootstrap-fd", "0"]);
    expect(launch.env.USERPROFILE).toBe(win32.join(base, "home"));
    expect(launch.env.APPDATA).toBe(
      win32.join(base, "home", "AppData", "Roaming")
    );
    expect(launch.env.LOCALAPPDATA).toBe(
      win32.join(base, "home", "AppData", "Local")
    );
    expect(launch.env.TEMP).toBe(win32.join(base, "tmp"));
    expect(launch.env[T3_ENVIRONMENT_ID_FILE_ENV]).toBe(
      win32.join(base, "userdata", "environment-id")
    );
    expect(launch.env.PATH?.split(";").slice(0, 2)).toEqual([
      win32.join(dir, "bin"),
      "C:\\Life app\\tools\\git\\cmd",
    ]);
    expect(launch.env.T3CODE_LAN).toBe("false");
    // Its agents already run Git Bash.
    expect(launch.env.CLAUDE_ENV_FILE).toBeUndefined();
    for (const secret of Object.values(secrets)) {
      expect(JSON.stringify([launch.env, launch.args])).not.toContain(secret);
      expect(launch.bootstrap).toContain(secret);
    }
    expect(launch.bootstrap.split("\n")).toHaveLength(2);
  });

  test("the agents' environment reaches T3 and its instances: his home and PATH, the guard's, the agents' mark; T3's own temp folder kept", () => {
    const agentEnv = {
      BUN_BE_BUN: "1",
      HOME: "/Users/someone",
      LIFE_AGENT_SERVICE_AGENT: "1",
      LIFE_BUN: "/Applications/Life.app/Contents/Helpers/life",
      CODEX_HOME: "/state/Life/codex",
      LIFE_SEND_FACTS: "{}",
      PATH: "/opt/someone/bin:/usr/bin",
      TMPDIR: "/private/tmp/someone",
    };
    const launch = t3LaunchOf(
      { agentEnv, base: "/state/t3", files, now: 0, port: 46_204, secrets },
      false
    );
    expect(launch.env).toMatchObject({
      ...agentEnv,
      DO_NOT_TRACK: "1",
      PATH: `/Applications/Life.app/Contents/Resources/t3/bin:${agentEnv.PATH}:/Users/someone/.bun/bin:/Applications/Life.app/Contents/Resources/t3/fallback-bin`,
      T3CODE_LAN: "false",
      T3CODE_TELEMETRY_ENABLED: "false",
      TMPDIR: "/state/t3/tmp",
    });
    const win = t3LaunchOf(
      {
        agentEnv: {
          PATH: "C:\\Users\\someone\\bin",
          USERPROFILE: "C:\\Users\\someone",
        },
        base: "C:\\Life data\\t3",
        files: embeddedT3FilesOf("C:\\Life app\\t3", true),
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    // The bundled node and git first, then his own PATH, then ~/.bun/bin fallback, then tools\git\usr\bin (no System32 shadowing), then Life's own uv and ffmpeg last.
    expect(win.env.PATH?.split(";").at(0)).toBe("C:\\Life app\\t3\\bin");
    expect(win.env.PATH?.split(";").slice(-4)).toEqual([
      "C:\\Users\\someone\\bin",
      "C:\\Users\\someone\\.bun\\bin",
      "C:\\Life app\\tools\\git\\usr\\bin",
      "C:\\Life app\\t3\\fallback-bin",
    ]);
    expect(win.env.ORT_DISABLE_TELEMETRY).toBe("1");
    expect(win.env[T3_ENVIRONMENT_ID_FILE_ENV]).toBe(
      "C:\\Life data\\t3\\userdata\\environment-id"
    );
    expect(win.env.USERPROFILE).toBe("C:\\Users\\someone");
  });

  test("Life's stand-in for Apple's developer tools is named only on a Mac that has none", () => {
    const dir = "/Applications/Life.app/Contents/Resources/t3";
    const standIn = `${dir}/developer-tools`;
    const developerDirOf = (present: string[], windows = false) =>
      t3LaunchOf(
        {
          base: "/state/t3",
          files: embeddedT3FilesOf(dir, windows),
          hasFile: (f) => present.includes(f),
          now: 0,
          port: 46_204,
          secrets,
        },
        windows
      ).env.DEVELOPER_DIR;
    expect(developerDirOf([standIn])).toBe(standIn);
    for (const apple of [
      "/Library/Developer/CommandLineTools/usr/bin/xcrun",
      "/var/db/xcode_select_link",
      "/Applications/Xcode.app",
    ]) {
      expect(developerDirOf([standIn, apple])).toBeUndefined();
    }
    expect(developerDirOf([])).toBeUndefined();
    expect(developerDirOf([standIn], true)).toBeUndefined();
  });

  test("Windows embedded T3 resolves bundled CLAUDE_CODE_GIT_BASH_PATH from paths with spaces without mutating global env", () => {
    const dir = "C:\\Program Files\\Life App\\t3";
    const binBash = "C:\\Program Files\\Life App\\tools\\git\\bin\\bash.exe";
    const usrBash =
      "C:\\Program Files\\Life App\\tools\\git\\usr\\bin\\bash.exe";
    const winFiles = embeddedT3FilesOf(dir, true);

    const launchWithBin = t3LaunchOf(
      {
        base: "C:\\Life data\\t3",
        files: winFiles,
        hasFile: (f) => f === binBash,
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    expect(launchWithBin.env.CLAUDE_CODE_GIT_BASH_PATH).toBe(binBash);

    // Falls back to usr\bin\bash.exe when bin\bash.exe is absent.
    const launchWithUsr = t3LaunchOf(
      {
        base: "C:\\Life data\\t3",
        files: winFiles,
        hasFile: (f) => f === usrBash,
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    expect(launchWithUsr.env.CLAUDE_CODE_GIT_BASH_PATH).toBe(usrBash);

    // Heals a stale CLAUDE_CODE_GIT_BASH_PATH to Life's bundled bash.exe.
    const healed = t3LaunchOf(
      {
        agentEnv: { CLAUDE_CODE_GIT_BASH_PATH: "C:\\Removed\\bash.exe" },
        base: "C:\\Life data\\t3",
        files: winFiles,
        hasFile: (f) => f === binBash,
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    expect(healed.env.CLAUDE_CODE_GIT_BASH_PATH).toBe(binBash);

    // Preserves a valid explicit CLAUDE_CODE_GIT_BASH_PATH.
    const custom = "C:\\Custom Git\\bin\\bash.exe";
    const preserved = t3LaunchOf(
      {
        agentEnv: { CLAUDE_CODE_GIT_BASH_PATH: custom },
        base: "C:\\Life data\\t3",
        files: winFiles,
        hasFile: (f) => f === custom || f === binBash,
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    expect(preserved.env.CLAUDE_CODE_GIT_BASH_PATH).toBe(custom);

    // Omits CLAUDE_CODE_GIT_BASH_PATH when neither explicit nor bundled exists (including a stale unbundled override).
    const absent = t3LaunchOf(
      {
        agentEnv: { CLAUDE_CODE_GIT_BASH_PATH: "C:\\Removed\\bash.exe" },
        base: "C:\\Life data\\t3",
        files: winFiles,
        hasFile: () => false,
        now: 0,
        port: 46_204,
        secrets,
      },
      true
    );
    expect(absent.env.CLAUDE_CODE_GIT_BASH_PATH).toBeUndefined();
  });

  test("the bootstrap token and readiness proof match T3's derivation", () => {
    // Known answers: HMAC-SHA256("secret", "t3-desktop-bootstrap:0") and ("secret", "t3-desktop-readiness:abc").
    const window0 = bootstrapTokenOf("secret", 0);
    expect(window0).toBe(bootstrapTokenOf("secret", 12 * 60 * 60 * 1000 - 1));
    expect(window0).not.toBe(bootstrapTokenOf("secret", 12 * 60 * 60 * 1000));
    const proof = readinessProofOf("secret", "abc");
    expect(isReadinessProof("secret", "abc", proof)).toBe(true);
    expect(isReadinessProof("secret", "abc", ` ${proof}\n`)).toBe(true);
    expect(isReadinessProof("secret", "abd", proof)).toBe(false);
    expect(isReadinessProof("other", "abc", proof)).toBe(false);
    expect(isReadinessProof("secret", "abc", "")).toBe(false);
  });
});

describe("starting and stopping", () => {
  test("Windows refuses uncontained launches before handing over a secret", async () => {
    const calls: string[] = [];
    const child = {
      exited: Promise.resolve(0),
      kill: () => {
        calls.push("kill");
      },
      pid: 7,
      stdin: {
        write: () => {
          calls.push("write");
          return 0;
        },
        end: () => {
          calls.push("end");
          return 0;
        },
      },
    };
    const close = () => {
      calls.push("close");
    };
    for (const result of ["no job", "refused"] as const) {
      expect(() =>
        containWindowsT3(child, { add: () => result, close }, "private")
      ).toThrow("could not contain");
      expect(calls.splice(0)).toEqual(["kill", "close"]);
    }
    const job = {
      add: () => {
        calls.push("add");
        return "contained" as const;
      },
      close,
    };
    containWindowsT3(child, job, "private");
    await Promise.resolve();
    expect(calls.splice(0)).toEqual(["add", "write", "end"]);
    containWindowsT3(
      {
        ...child,
        stdin: {
          ...child.stdin,
          end: () => Promise.reject(new Error("broken pipe")),
        },
      },
      job,
      "private"
    );
    await Bun.sleep(0);
    expect(calls).toEqual(["add", "write", "close"]);
  });

  test("a contained child releases the job on a bad proof without signalling a process group", async () => {
    const base = newBase();
    const f = fakeDeps({ answers: "wrong", job: true });
    await expect(
      startT3Server(f.deps, { base, files, port: 1, readyTimeoutMs: 2000 })
    ).rejects.toThrow("never proved it was this launch");
    expect(new Set(f.signals)).toEqual(new Set(["job closed"]));
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("starts once it proves this launch, then Stop ends its whole group and frees the base folder", async () => {
    const base = newBase();
    const f = fakeDeps({});
    const server = await startT3Server(f.deps, { base, files, port: 46_204 });
    expect(server.url).toBe("http://127.0.0.1:46204");
    expect(readFileSync(f.pipe, "utf-8")).toBe(
      f.launches[0]?.bootstrap ?? "missing"
    );
    expect(held(join(base, "launcher.lock"))?.pid).toBe(String(process.pid));
    await server.stop();
    await server.stop();
    expect(f.signals).toEqual(["4242:SIGTERM", "4242:SIGKILL"]);
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
    expect(existsSync(join(base, "userdata", "settings.json"))).toBe(true);
  });

  test("a server that ignores SIGTERM is killed past the grace, the group swept", async () => {
    const f = fakeDeps({ ignoresTerm: true });
    const server = await startT3Server(f.deps, {
      base: newBase(),
      files,
      port: 1,
    });
    await server.stop();
    // SIGTERM, SIGKILL past the grace, then the sweep at its exit.
    expect(f.signals).toEqual(["4242:SIGTERM", "4242:SIGKILL", "4242:SIGKILL"]);
    expect(await server.exited).toBeNull();
  });

  test("a listener that can't prove this launch never counts as started: stopped whole, lock released", async () => {
    for (const answers of ["wrong", "none"] as const) {
      const base = newBase();
      const f = fakeDeps({ answers });
      await expect(
        startT3Server(f.deps, { base, files, port: 1, readyTimeoutMs: 2000 })
      ).rejects.toThrow("never proved it was this launch");
      expect(f.signals).toEqual(["4242:SIGTERM", "4242:SIGKILL"]);
      expect(existsSync(join(base, "launcher.lock"))).toBe(false);
    }
  });

  test("a server that exits before it is ready fails the start, lock released", async () => {
    const base = newBase();
    const f = fakeDeps({ exitsBeforeReady: true });
    await expect(
      startT3Server(f.deps, { base, files, port: 1 })
    ).rejects.toThrow("exited (1) before it was ready");
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("a stale listener on the port is refused before anything runs", async () => {
    const base = newBase();
    const f = fakeDeps({ portFree: false });
    await expect(
      startT3Server(f.deps, { base, files, port: 1 })
    ).rejects.toBeInstanceOf(T3ServerRefused);
    expect(f.launches).toEqual([]);
    expect(f.signals).toEqual([]);
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("a second launcher is refused while the first holds the base folder, and starts once it lets go", async () => {
    const base = newBase();
    const first = fakeDeps({});
    const server = await startT3Server(first.deps, { base, files, port: 1 });
    const second = fakeDeps({});
    await expect(
      startT3Server(second.deps, { base, files, port: 1 })
    ).rejects.toThrow(
      `another launcher (pid ${process.pid}) holds the embedded T3 server`
    );
    expect(second.launches).toEqual([]);
    await server.stop();
    const again = await startT3Server(second.deps, { base, files, port: 1 });
    await again.stop();
  });

  test("a lock left by a dead launcher is taken over, never a live one's", async () => {
    const base = newBase();
    // A live holder (this process, another acquisition) refuses.
    expect(takeOwned(join(base, "launcher.lock"), "someone")).not.toBeNull();
    await expect(
      startT3Server(fakeDeps({}).deps, { base, files, port: 1 })
    ).rejects.toBeInstanceOf(T3ServerRefused);
  });

  test("a server that exits on its own is swept at once, and a later Stop never signals its id again", async () => {
    const f = fakeDeps({});
    const server = await startT3Server(f.deps, {
      base: newBase(),
      files,
      port: 1,
    });
    f.deps.killGroup(4242, "SIGINT"); // it exits on any signal but SIGKILL here
    await server.exited;
    await Promise.resolve(); // let the exit sweep, queued first, run
    f.signals.length = 0;
    await server.stop();
    expect(f.signals).toEqual([]);
  });

  test("a server that crashes unexpectedly releases launcher.lock so a restart succeeds without T3ServerRefused", async () => {
    const base = newBase();
    const first = fakeDeps({});
    const server = await startT3Server(first.deps, { base, files, port: 1 });
    expect(held(join(base, "launcher.lock"))?.pid).toBe(String(process.pid));

    // Unexpected child exit (no server.stop() called).
    first.deps.killGroup(4242, "SIGINT");
    await server.exited;
    await Promise.resolve();

    expect(existsSync(join(base, "launcher.lock"))).toBe(false);

    const second = fakeDeps({});
    const restarted = await startT3Server(second.deps, {
      base,
      files,
      port: 1,
    });
    expect(held(join(base, "launcher.lock"))?.pid).toBe(String(process.pid));

    // A late stop() on the crashed server must not release the restarted server's lock.
    await server.stop();
    expect(existsSync(join(base, "launcher.lock"))).toBe(true);

    await restarted.stop();
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("a settings file that can't be written fails the start before anything runs, lock released", async () => {
    const base = newBase();
    mkdirSync(join(base, "userdata", "settings.json"), { recursive: true });
    const f = fakeDeps({});
    await expect(
      startT3Server(f.deps, { base, files, port: 1 })
    ).rejects.toThrow();
    expect(f.launches).toEqual([]);
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("a spawn that throws releases the base folder", async () => {
    const base = newBase();
    await expect(
      startT3Server(fakeDeps({ spawnThrows: true }).deps, {
        base,
        files,
        port: 1,
      })
    ).rejects.toThrow("no node");
    expect(existsSync(join(base, "launcher.lock"))).toBe(false);
  });

  test("no build named: refused with how to make one", async () => {
    const saved = process.env.LIFE_EMBEDDED_T3_DIR;
    delete process.env.LIFE_EMBEDDED_T3_DIR;
    await expect(
      startT3Server(fakeDeps({}).deps, { base: newBase(), port: 1 })
    ).rejects.toThrow("no embedded T3 server in this build");
    if (saved !== undefined) {
      process.env.LIFE_EMBEDDED_T3_DIR = saved;
    }
  });
});

describe("the settings Life holds", () => {
  test("Life's keys win over what the server stored; the server's other keys stay; anything not an object is replaced", () => {
    const stored = {
      continueThreadsAfterServerUpdate: true,
      enablePreviewTunnel: true,
      keybindings: { x: 1 },
      promptSuggestionsEnabled: true,
    };
    expect(t3SettingsOf({ ...stored, mcpServers: { his: {} } })).toEqual({
      ...T3_SETTINGS_LIFE_HOLDS,
      disabledAgentMcpServers: ["life"],
      keybindings: { x: 1 },
      mcpServers: {},
      toolHooks: [],
    });
    for (const junk of [null, [], "text", 3]) {
      expect(t3SettingsOf(junk)).toEqual({
        ...T3_SETTINGS_LIFE_HOLDS,
        disabledAgentMcpServers: ["life"],
        mcpServers: {},
        toolHooks: [],
      });
    }
  });

  test("main-session-tools-off: Claude's Artifact, Workflow, ScheduleWakeup, ReportFindings and helper tools are left off main-session threads, whatever was stored", () => {
    expect(
      t3SettingsOf({ claudeDisallowedToolsOnThreads: {} })
        .claudeDisallowedToolsOnThreads
    ).toEqual(T3_SETTINGS_LIFE_HOLDS.claudeDisallowedToolsOnThreads);
    const disallowed = T3_SETTINGS_LIFE_HOLDS.claudeDisallowedToolsOnThreads;
    expect(disallowed["life-main-"]).toEqual([
      "Agent",
      "Artifact",
      "ReportFindings",
      "ScheduleWakeup",
      "Task",
      "Workflow",
      "mcp__t3-code__delegate_task",
      "mcp__t3_code_direct__delegate_task",
    ]);
    expect(disallowed["life-isolated-main-"]).toEqual(disallowed["life-main-"]);
    for (const name of disallowed["life-reads-"]) {
      expect(readsRefusalOf("life-reads-1", name)).toBeDefined();
    }
    expect(disallowed["life-reads-"]).toContain("mcp__t3-code__t3_thread_list");
    expect(disallowed["life-isolated-reads-"]).toEqual(
      disallowed["life-reads-"]
    );
  });

  test("t3-tools-hidden-only-when-refused: every tool left off all threads is one the send guard refuses, a linked peer's named or not", () => {
    const hidden = T3_SETTINGS_LIFE_HOLDS.claudeDisallowedToolsOnThreads[""];
    expect(hidden).toContain("mcp__t3-code__preview_open");
    expect(hidden).toContain("AskUserQuestion");
    const facts = { t3EnvironmentId: "env_self" };
    const isRefused = (tool_name: string, tool_input: object) =>
      sendRefusalOf({ tool_input, tool_name }, facts) !== undefined ||
      providerAskRefusalOf("life-worker-1", tool_name) !== undefined ||
      providerPublishRefusalOf({ input: tool_input, toolName: tool_name }) !==
        undefined;
    expect(
      hidden.filter(
        (name) =>
          !(
            isRefused(name, {}) &&
            isRefused(name, { environmentId: "env_peer" })
          )
      )
    ).toEqual([]);
    // What the guard lets through on some turn stays listed.
    for (const name of [
      "delegate_task",
      "task_status",
      "task_cancel",
      "orchestrator_capabilities",
      "t3_environment_links",
      "t3_thread_send",
      "t3_project_list",
    ]) {
      expect(
        isRefused(`mcp__t3-code__${name}`, { environmentId: "env_peer" })
      ).toBe(false);
      expect(hidden).not.toContain(`mcp__t3-code__${name}`);
    }
    expect(
      mainHelperRefusalOf("life-main-1", "mcp__t3-code__delegate_task")
    ).toBeDefined();
  });

  test("personal duplicate `life` MCP server is disabled while preserving other user-disabled MCP servers", () => {
    expect(
      t3SettingsOf({ disabledAgentMcpServers: ["figma", "life", 42] })
        .disabledAgentMcpServers
    ).toEqual(["figma", "life"]);
  });

  test("no project's own override undoes a setting Life holds (cut runs continued, Life's MCP servers off); its other project settings stay", () => {
    const s = t3SettingsOf({
      projectSettingsOverrides: {
        "proj-a": {
          continueThreadsAfterServerUpdate: true,
          scripts: [{ name: "x" }],
        },
        "proj-b": {
          defaultAutoPull: true,
          mcpServers: { agent_service: { enabled: false } },
        },
      },
    });
    expect(s.projectSettingsOverrides).toEqual({
      "proj-a": { scripts: [{ name: "x" }] },
      "proj-b": { defaultAutoPull: true },
    });
  });

  test("Life's MCP servers and tool hooks replace the stored ones; T3's own provider instances are kept", () => {
    const life = {
      mcpServers: { agent_service: { enabled: true } },
      toolHooks: [{ argv: ["bun", "guard.ts"], event: "preToolUse" }],
    };
    const own = { codex: { driver: "codex", enabled: true } };
    const s = t3SettingsOf(
      { mcpServers: { stale: {} }, providerInstances: own, toolHooks: [] },
      life
    );
    expect(s.mcpServers).toEqual(life.mcpServers);
    expect(s.toolHooks).toEqual(life.toolHooks);
    expect(s.providerInstances).toEqual(own);
  });

  test("his own instance switches stay as T3 stored them: Life holds none on or off", () => {
    const his = {
      cursor: { driver: "cursor", enabled: false },
      pi: { driver: "pi", enabled: true },
    };
    expect(t3SettingsOf({ providerInstances: his }).providerInstances).toEqual(
      his
    );
  });

  test("each feature that acts or reaches out without a turn is off; prompt suggestions are scoped to main-session threads", () => {
    expect(T3_SETTINGS_LIFE_HOLDS).toMatchObject({
      autoResumeLimitedThreads: false,
      backgroundCompactionDrivers: ["codex"],
      backgroundCompactionEnabled: true,
      claudePreparedCompactionOnThreads: ["life-main-"],
      continueThreadsAfterServerUpdate: false,
      enablePreviewTunnel: false,
      idleCompaction: "off",
      idleTimeoutMsOnThreads: { "life-main-": 1_200_000 },
      keepAwakeWhileAgentsWork: true,
      promptSuggestionsEnabled: true,
      promptSuggestionsOnThreads: ["life-main-"],
      threadGroupsEnabled: true,
      workflowsEnabled: false,
    });
    // Provider checks and updates are T3's (the owner's direction of 19 Dec 2026).
    expect(Object.keys(T3_SETTINGS_LIFE_HOLDS).filter(isProviderKey)).toEqual(
      []
    );
  });

  test("what T3 stored of its own stays, provider checks and updates included", () => {
    const kept = t3SettingsOf({
      autoUpdateProviders: false,
      textGenerationModel: "made-up",
    });
    expect(kept.autoUpdateProviders).toBe(false);
    expect(kept.textGenerationModel).toBe("made-up");
  });
});

test("embedded startup preserves a user-chosen OpenRouter backup and its options without rewriting it", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-backup-"));
  const file = join(dir, "settings.json");
  const backup = {
    instanceId: "pi",
    model: "openrouter/other",
    options: [{ id: "thinking", value: "low" }],
  };
  const original = {
    fallbackModelSelection: backup,
    providerInstances: { pi: { driver: "pi" } },
  };
  try {
    writeFileSync(file, JSON.stringify(original));
    writeT3Settings(file);
    writeT3Settings(file);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject(original);
    const copies = readdirSync(dir).filter((name) =>
      name.startsWith("settings.json.before-flash-")
    );
    expect(copies).toHaveLength(0);
    const own = { instanceId: "codex", model: "custom" };
    expect(
      t3SettingsOf({ fallbackModelSelection: own }).fallbackModelSelection
    ).toEqual(own);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the agents' environment puts Codex in Life's home, whatever home his shell exports", () => {
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = "/made-up/his-codex";
  try {
    expect(agentEnvOf().CODEX_HOME).toBe(memoryCodexHome);
  } finally {
    if (before === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = before;
    }
  }
});
