import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { EMBEDDER_URL } from "@life/server/src/core/embedder";

import { hookCommandOf, shellQuote } from "./turn-replay-hook";

// Two-layer seal for turn replays:
// 1. macOS sandbox-exec profile: denies outside writes, denies reading owner files under $HOME
//    except what the Claude CLI needs to start and sign in, and denies all outbound network
//    except the loopback ports named for the run (the proxy below and the run's own MCP server).
//    It also refuses Apple events, opening apps, launchd jobs and signals to other processes.
// 2. Local HTTP CONNECT pass-through proxy on 127.0.0.1 that allows only `allowedHosts`
//    (default: api.anthropic.com) and records every attempted host.

export const DEFAULT_ALLOWED_MODEL_HOSTS = ["api.anthropic.com"] as const;

/** Escapes a path for macOS sandbox-exec Scheme string literals. */
const sbQuote = (p: string) =>
  p.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

/** Encodes a working directory the way Claude Code names `~/.claude/projects/<dir>`. */
export const claudeProjectSlugOf = (cwd: string) =>
  cwd.replaceAll(/[^A-Za-z0-9-]/gu, "-");

export interface SandboxProfileOptions {
  /** Allow writes ONLY inside the temporary copied `claudeProjectDir` (needed for 2-turn session persistence). */
  allowWriteClaudeProjectDir?: boolean;
  /** Path to the run's copied Claude project directory under `~/.claude/projects/` (optional). */
  claudeProjectDir?: string;
  /** False for Life's own read server: nothing of the Claude CLI, its sign-in or the Keychain files. */
  canUseClaude?: boolean;
  /** Additional paths under `$HOME` allowed for reading (e.g. a binary path). */
  extraReadSubpaths?: readonly string[];
  /** Additional folders allowed for writing (the replayed copy). */
  extraWriteSubpaths?: readonly string[];
  /** Home directory to lock down (defaults to `homedir()`). */
  homeDir?: string;
  /** The only loopback ports the run may reach: its model proxy and its own MCP server. */
  loopbackPorts: readonly number[];
  /** The run's scratch directory: the only writable folder besides `/dev`. */
  runDir: string;
}

/**
 * Builds a macOS Seatbelt (`.sb`) profile for a sealed replay run.
 * Uses `(deny network-outbound)` with `(remote ip "localhost:<port>")` ONLY (never `local ip`).
 */
export function sandboxProfileOf(opts: SandboxProfileOptions): string {
  const home = realpathSync(opts.homeDir ?? homedir());
  const runDir = realpathSync(opts.runDir);
  const uid = process.getuid ? process.getuid() : 501;
  const claudeBashTmp = `/private/tmp/claude-${uid}/${claudeProjectSlugOf(runDir)}`;
  const canUseClaude = opts.canUseClaude ?? true;
  const readLiterals = [
    home,
    ...(canUseClaude
      ? [
          join(home, ".claude"),
          join(home, ".claude.json"),
          join(home, ".claude", ".credentials.json"),
        ]
      : []),
  ];
  const readSubpaths = [
    runDir,
    join(home, ".bun"),
    ...(canUseClaude
      ? [
          join(home, ".local"),
          join(home, ".claude", "cache"),
          join(home, ".claude", "downloads"),
          join(home, "Library", "Keychains"),
        ]
      : []),
    ...(opts.claudeProjectDir !== undefined ? [opts.claudeProjectDir] : []),
    ...(opts.extraReadSubpaths ?? []),
  ];

  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny network-outbound)",
    ...opts.loopbackPorts.map(
      (port) => `(allow network-outbound (remote ip "localhost:${port}"))`
    ),
    "(deny appleevent-send)",
    "(deny lsopen)",
    "(deny job-creation)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny file-write*)",
    `(allow file-write* (subpath "${sbQuote(runDir)}"))`,
    `(allow file-write* (subpath "${sbQuote(claudeBashTmp)}"))`,
    ...(opts.allowWriteClaudeProjectDir === true &&
    opts.claudeProjectDir !== undefined
      ? [`(allow file-write* (subpath "${sbQuote(opts.claudeProjectDir)}"))`]
      : []),
    ...(opts.extraWriteSubpaths ?? []).map(
      (p) => `(allow file-write* (subpath "${sbQuote(p)}"))`
    ),
    '(allow file-write* (subpath "/dev"))',
    `(deny file-read-data (subpath "${sbQuote(home)}"))`,
    ...readLiterals.map(
      (p) => `(allow file-read-data (literal "${sbQuote(p)}"))`
    ),
    ...readSubpaths.map(
      (p) => `(allow file-read-data (subpath "${sbQuote(p)}"))`
    ),
  ];
  return `${lines.join("\n")}\n`;
}

export interface ProxyRequestLog {
  allowed: boolean;
  host: string;
  method: string;
  target: string;
}

export interface ModelProxy {
  close: () => Promise<void>;
  port: number;
  requests: ProxyRequestLog[];
  url: string;
}

/**
 * Starts a loopback HTTP CONNECT proxy that forwards only `allowedHosts` (port 443)
 * and rejects every other host with 403 Forbidden.
 */
export function startModelProxy(
  allowedHosts: readonly string[] = DEFAULT_ALLOWED_MODEL_HOSTS
): Promise<ModelProxy> {
  const allowed = new Set(allowedHosts.map((h) => h.toLowerCase()));
  const requests: ProxyRequestLog[] = [];
  const sockets = new Set<Socket>();

  const server = createServer((client) => {
    sockets.add(client);
    client.on("close", () => {
      sockets.delete(client);
    });

    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buf.length > 16_384) {
          client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
        }
        return;
      }
      client.off("data", onData);

      const head = buf.subarray(0, headerEnd).toString("latin1");
      const firstLine = head.split("\r\n")[0] ?? "";
      const [method = "", target = ""] = firstLine.split(" ");
      const remainder = buf.subarray(headerEnd + 4);

      if (method !== "CONNECT") {
        requests.push({ allowed: false, host: "", method, target });
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }

      const lastColon = target.lastIndexOf(":");
      const host = (lastColon > 0 ? target.slice(0, lastColon) : target)
        .replaceAll(/^\[|\]$/gu, "")
        .toLowerCase();
      const port = lastColon > 0 ? Number(target.slice(lastColon + 1)) : 443;

      if (!allowed.has(host) || port !== 443) {
        requests.push({ allowed: false, host, method, target });
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }

      requests.push({ allowed: true, host, method, target });
      const upstream = createConnection({ host, port }, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (remainder.length > 0) {
          upstream.write(remainder);
        }
        client.pipe(upstream);
        upstream.pipe(client);
      });
      sockets.add(upstream);
      upstream.on("close", () => {
        sockets.delete(upstream);
      });
      upstream.on("error", () => {
        if (!client.destroyed) {
          client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        }
      });
      client.on("error", () => {
        if (!upstream.destroyed) {
          upstream.destroy();
        }
      });
    };

    client.on("data", onData);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("failed to bind loopback proxy"));
        return;
      }
      resolve({
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) {
              s.destroy();
            }
            server.close(() => done());
          }),
        port: addr.port,
        requests,
        url: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

export interface SandboxRunResult {
  code: number;
  stderr: string;
  stdout: string;
}

/** Runs `command` inside `sandbox-exec -f <profilePath>` with bounded timeout. */
export async function runInSandbox(opts: {
  command: readonly string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  profilePath: string;
  timeoutMs?: number;
}): Promise<SandboxRunResult> {
  const proc = Bun.spawn(
    ["/usr/bin/sandbox-exec", "-f", opts.profilePath, ...opts.command],
    {
      cwd: opts.cwd,
      env: opts.env,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    }
  );
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const timeoutRef = { fired: false };
  const timer = setTimeout(() => {
    timeoutRef.fired = true;
    proc.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      code: timeoutRef.fired ? 124 : code,
      stderr: timeoutRef.fired
        ? `${stderr}\n[sandbox timeout after ${timeoutMs}ms]`
        : stderr,
      stdout,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Writes the sandbox `.sb` file into `runDir` and returns its path. */
export function writeSandboxProfile(
  opts: SandboxProfileOptions,
  name = "replay"
): string {
  mkdirSync(opts.runDir, { recursive: true });
  const profilePath = join(opts.runDir, `${name}.sb`);
  writeFileSync(profilePath, sandboxProfileOf(opts), "utf8");
  return profilePath;
}

/**
 * The command and environment of Life's read server, sealed: it reads the copy, this checkout and nothing else of his
 * home, writes the copy and the run folder, and reaches no network but the local embedder. Its home is the copy's own, so a
 * source that looks for his messages, mail, contacts or photos finds none, as on a fresh computer.
 */
export function sealedReadServerOf(opts: {
  command: readonly string[];
  copyDir: string;
  copyEnv: Record<string, string>;
  repoDir: string;
  runDir: string;
}) {
  const home = join(opts.copyDir, "home");
  mkdirSync(home, { recursive: true });
  const copyDir = realpathSync(opts.copyDir);
  const profilePath = writeSandboxProfile(
    {
      canUseClaude: false,
      extraReadSubpaths: [copyDir, realpathSync(opts.repoDir)],
      extraWriteSubpaths: [copyDir],
      loopbackPorts: [Number(new URL(EMBEDDER_URL).port)],
      runDir: opts.runDir,
    },
    "read-server"
  );
  return {
    command: ["/usr/bin/sandbox-exec", "-f", profilePath, ...opts.command],
    env: {
      ...opts.copyEnv,
      HOME: home,
      LOGNAME: process.env.LOGNAME,
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      TMPDIR: opts.runDir,
      USER: process.env.USER,
    },
  };
}

/**
 * Proves before any model call that the hook runs inside this sandbox and swaps a shell command.
 * Throws when it doesn't: without the hook, Claude would run real commands.
 */
export async function assertHookSwaps(opts: {
  env: Record<string, string | undefined>;
  hookPath: string;
  profilePath: string;
  runDir: string;
}): Promise<void> {
  const marker = join(opts.runDir, "canary-ran");
  const command = `touch ${marker}`;
  // A second turn of the run tries the same canary again.
  const usedIndicesPath = join(opts.runDir, "canary-used.json");
  rmSync(usedIndicesPath, { force: true });
  const statePath = join(opts.runDir, "canary-state.json");
  const eventPath = join(opts.runDir, "canary-event.json");
  writeFileSync(
    statePath,
    JSON.stringify({
      logPath: join(opts.runDir, "canary-log.jsonl"),
      mockReadsDir: join(opts.runDir, "canary-files"),
      recorded: [{ input: { command }, output: "CANARY", tool: "Bash" }],
      usedIndicesPath,
    }),
    "utf8"
  );
  writeFileSync(
    eventPath,
    JSON.stringify({ tool_input: { command }, tool_name: "Bash" }),
    "utf8"
  );
  const res = await runInSandbox({
    command: [
      "/bin/sh",
      "-c",
      `(${hookCommandOf(opts.hookPath, statePath)}) < ${shellQuote(eventPath)}`,
    ],
    cwd: opts.runDir,
    env: opts.env,
    profilePath: opts.profilePath,
  });
  if (
    res.code !== 0 ||
    !res.stdout.includes("printf '%s' 'CANARY'") ||
    existsSync(marker)
  ) {
    throw new Error(
      `the tool hook does not hold inside the sandbox (exit ${res.code}): ${res.stderr.slice(0, 500)}`
    );
  }
}
