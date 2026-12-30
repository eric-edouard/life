import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parentPort } from "node:worker_threads";
import type { Worker } from "node:worker_threads";

import { z } from "zod";

import { MODEL_ENV } from "../core/cli-env";
import { clock } from "../core/clock";
import { log } from "../core/log";
import { pathInside } from "../core/path-inside";
import {
  allowlistEnv,
  forceStopGroup,
  spawnGroupedChild,
  stopGroupedChild,
} from "../core/proc";
import { isObject } from "../core/settings-schema";
import type { PaymentsBackend } from "../payments/contract";
import { Payment, PaymentsSync } from "../payments/contract";
import { PluginSourceKindSchema } from "../records/plugin-source";
import { SourceEvent } from "../records/source";
import type { Holding } from "../sources/shared/contract";
import {
  IntegrationAppearanceSchema,
  IntegrationTermsSchema,
} from "../wire/integration";
import {
  LIVE_VOICE_MAX_PCM_BASE64_CHARS,
  LIVE_VOICE_MAX_PCM_BYTES,
} from "../wire/live-voice";
import type {
  LifePlugin,
  PluginAction,
  PluginCapability,
  PluginPillBlock,
  PluginManifest,
  PluginPermissions,
  PluginSource,
  PluginTool,
} from "./contract";
import {
  HoldingSchema,
  NewestSchema,
  PluginActionProposalSchema,
  PluginToolMetaSchema,
  parsePluginToolAnswer,
} from "./contract";
import {
  dispatchPluginHostCall,
  parsePillUpdate,
  PluginHostRpcError,
} from "./host-rpc";
import { assertPluginAuthority } from "./plugin-authority";
import { readPluginSecrets } from "./plugin-secrets";

// Include children still initializing and groups whose leader closed stdout.
const groupedChildren = new Map<number, Worker | undefined>();
const activeRunDirs = new Set<string>();
function cleanupRunDir(dir: string | undefined) {
  if (dir === undefined) return;
  activeRunDirs.delete(dir);
  try {
    rmSync(dir, { force: true, maxRetries: 3, recursive: true });
  } catch {
    // Best-effort temp cleanup.
  }
}
function forgetChild(pid: number) {
  if (groupedChildren.delete(pid))
    parentPort?.postMessage({ groupedChild: pid, started: false }, []);
}
function forceStop(pid: number) {
  forceStopGroup(pid);
  forgetChild(pid);
}
process.once("exit", () => {
  for (const pid of groupedChildren.keys()) forceStop(pid);
  for (const dir of [...activeRunDirs]) cleanupRunDir(dir);
});

// Worker teardown can skip its exit hook and any pending kill timer.
export function trackWorkerChildren(worker: Worker) {
  worker.on(
    "message",
    (message: { groupedChild?: number; started?: boolean }) => {
      const pid = message.groupedChild;
      if (pid === undefined) return;
      if (message.started === true) groupedChildren.set(pid, worker);
      else if (groupedChildren.get(pid) === worker) forgetChild(pid);
    }
  );
  worker.once("exit", () => {
    for (const [pid, owner] of groupedChildren)
      if (owner === worker) forceStop(pid);
  });
}

const DEFAULT_TIMEOUT_MS = 10_000;

interface PendingCall {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SubprocessHandle {
  isClosed: () => boolean;
  checkAuthority: () => void;
  close: () => void;
  wakePill: () => Promise<void>;
}

const InitSourceSchema = z.object({
  appearance: IntegrationAppearanceSchema.optional(),
  events: z.array(SourceEvent).optional(),
  holding: HoldingSchema.nullable().optional(),
  integration: IntegrationTermsSchema,
  kind: PluginSourceKindSchema,
  label: z.string().min(1).max(80),
  newest: z.union([z.boolean(), NewestSchema]).optional(),
});

const SourceSyncSchema = z.union([
  z.array(SourceEvent),
  z.object({
    events: z.array(SourceEvent).optional(),
    holding: HoldingSchema.nullable().optional(),
  }),
]);

function resolveCommand(
  command: readonly string[],
  realPluginDir: string
): string[] {
  const [cmd0, ...rest] = command;
  if (cmd0 === undefined) {
    throw new Error("plugin command must not be empty");
  }
  if (isAbsolute(cmd0) || /[/\\:]/.test(cmd0)) {
    const resolved = resolve(realPluginDir, cmd0);
    const preRel = pathInside(realPluginDir, resolved);
    if (preRel === null || preRel === "") {
      throw new Error(`command "${cmd0}" escapes plugin folder`);
    }
    const realCmd = realpathSync(resolved);
    const rel = pathInside(realPluginDir, realCmd);
    if (rel === null || rel === "") {
      throw new Error(`command "${cmd0}" escapes plugin folder`);
    }
    return [realCmd, ...rest];
  }
  return [cmd0, ...rest];
}

function buildPluginEnv(
  manifest: PluginManifest,
  dataDir: string,
  storedSecrets: Record<string, string>
): Record<string, string | undefined> {
  const declaredSecrets = manifest.permissions?.secrets ?? [];
  const overrides: Record<string, string> = {
    LIFE_PLUGIN_ID: manifest.id,
    ...(manifest.permissions?.dataDir === false
      ? {}
      : { LIFE_PLUGIN_DATA_DIR: dataDir }),
  };
  if (declaredSecrets.length > 0) {
    for (const key of declaredSecrets) {
      if (
        process.env[key] === undefined &&
        Object.hasOwn(storedSecrets, key) &&
        storedSecrets[key] !== undefined
      ) {
        overrides[key] = storedSecrets[key];
      }
    }
  }
  return allowlistEnv([...MODEL_ENV, ...declaredSecrets], overrides);
}

function formatRpcError(error: unknown): string {
  if (isObject(error) && typeof error.message === "string") {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

const MAX_STDOUT_BUFFER = 16 * 1024 * 1024;
const MAX_CONCURRENT_HOST_CALLS = 4;
const MAX_CONCURRENT_ASK_LIFE = 3;
const DEFAULT_BACKOFF_BASE_MS = 500;
const MAX_BACKOFF_MS = 30_000;

const LIVE_VOICE_NOTIFICATIONS = new Set([
  "liveVoice.ended",
  "liveVoice.exchanged",
  "liveVoice.heard",
  "liveVoice.interrupted",
  "liveVoice.said",
  "liveVoice.sound",
]);

/** Validates base64-encoded 16-bit mono PCM bounded to `maxBytes` decoded bytes. */
export function isValidPcmBase64(
  value: unknown,
  maxBytes = LIVE_VOICE_MAX_PCM_BYTES
): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > LIVE_VOICE_MAX_PCM_BASE64_CHARS
  ) {
    return false;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    return false;
  }
  const bytes = Buffer.from(value, "base64").byteLength;
  return bytes > 0 && bytes <= maxBytes && bytes % 2 === 0;
}

export interface LiveVoiceProcessCallbacks {
  onAskLife: (params: unknown) => Promise<unknown>;
  onExit: (reason: string) => void;
  onLookUpName: (params: unknown) => Promise<unknown>;
  onNotification: (method: string, params: unknown) => void;
}

export interface LiveVoiceProcessHandle extends SubprocessHandle {
  call: (
    method: string,
    params?: unknown,
    timeoutMs?: number
  ) => Promise<unknown>;
  notify: (
    method: string,
    params?: unknown,
    timeoutMs?: number
  ) => Promise<void>;
}

class PluginProcess implements SubprocessHandle {
  private backoffUntilMs = 0;
  private readonly capabilities: readonly PluginCapability[] | undefined;
  private readonly cmd: string[];
  private crashCount = 0;
  private readonly cwd: string;
  private readonly dataRoot: string;
  private readonly defaultTimeoutMs: number;
  private readonly env: Record<string, string | undefined>;
  private readonly id: string;
  private readonly installId?: string;
  private inFlightAskLife = 0;
  pillBlock: PluginPillBlock | null = null;
  private inFlightHostCalls = 0;
  private readonly initParams: unknown;
  private initPromise: Promise<unknown> | null = null;
  private closed = false;
  private exitNotified = false;
  private readonly liveVoice: LiveVoiceProcessCallbacks | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly permissions: PluginPermissions | undefined;
  private readonly pluginsDir: string;
  private proc: Bun.Subprocess<"pipe", "pipe", "ignore"> | null = null;
  private readonly runDir: string | undefined;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    id: string,
    cmd: string[],
    cwd: string,
    pluginsDir: string,
    env: Record<string, string | undefined>,
    defaultTimeoutMs: number,
    initParams: unknown,
    permissions: PluginPermissions | undefined,
    capabilities: readonly PluginCapability[] | undefined,
    dataRoot: string,
    installId?: string,
    runDir?: string,
    liveVoice?: LiveVoiceProcessCallbacks
  ) {
    this.id = id;
    this.installId = installId;
    this.cmd = cmd;
    this.cwd = cwd;
    this.pluginsDir = pluginsDir;
    this.env = env;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.initParams = initParams;
    this.permissions = permissions;
    this.capabilities = capabilities;
    this.dataRoot = dataRoot;
    this.runDir = runDir;
    this.liveVoice = liveVoice;
  }

  private recordCrash(): void {
    if (this.closed) {
      return;
    }
    this.crashCount += 1;
    const delay = Math.min(
      MAX_BACKOFF_MS,
      DEFAULT_BACKOFF_BASE_MS * 2 ** (this.crashCount - 1)
    );
    this.backoffUntilMs = clock().getTime() + delay;
  }

  isClosed() {
    return this.closed;
  }

  async wakePill(): Promise<void> {
    if (
      this.closed ||
      this.capabilities?.includes("pill") !== true ||
      (this.proc !== null && this.proc.exitCode === null) ||
      clock().getTime() < this.backoffUntilMs
    ) {
      return;
    }
    try {
      await this.initialize();
    } catch {
      // Backoff is already recorded on crash; the next refresh retries once it expires.
    }
  }

  checkAuthority(): void {
    if (this.closed) {
      throw new Error(`plugin "${this.id}" is closed`);
    }
    try {
      assertPluginAuthority(this.id, this.installId, this.pluginsDir);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private ensureStarted(): Bun.Subprocess<"pipe", "pipe", "ignore"> {
    this.checkAuthority();
    if (this.proc !== null && this.proc.exitCode === null) {
      return this.proc;
    }
    const remaining = this.backoffUntilMs - clock().getTime();
    if (remaining > 0) {
      throw new Error(
        `plugin "${this.id}" backing off for ${remaining}ms after ${this.crashCount} crash(es)`
      );
    }
    const proc = spawnGroupedChild(this.cmd, {
      cwd: this.cwd,
      env: this.env,
      stderr: "ignore",
      stdin: "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    groupedChildren.set(proc.pid, undefined);
    parentPort?.postMessage({ groupedChild: proc.pid, started: true }, []);
    this.proc = proc;
    this.inFlightAskLife = 0;
    this.inFlightHostCalls = 0;
    void proc.exited.then(() => {
      if (this.proc === proc)
        this.killCurrent(`plugin "${this.id}" exited unexpectedly`);
    });
    void this.readLoop(proc);
    return proc;
  }

  private writeLine(
    proc: Bun.Subprocess<"pipe", "pipe", "ignore">,
    payload: string
  ): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.proc !== proc || this.closed) {
        return;
      }
      this.checkAuthority();
      await proc.stdin.write(payload);
      await proc.stdin.flush();
    };
    const next = this.writeChain.then(run, run);
    this.writeChain = next.then(
      () => undefined,
      (error: unknown) => {
        if (!this.closed) {
          log("plugins.stdin-write-error", {
            id: this.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    );
    return next;
  }

  private async handleHostRequest(
    proc: Bun.Subprocess<"pipe", "pipe", "ignore">,
    id: number | string,
    method: string,
    params: unknown
  ): Promise<void> {
    const reply = (body: Record<string, unknown>): void => {
      const payload = `${JSON.stringify({ id, jsonrpc: "2.0", ...body })}\n`;
      void this.writeLine(proc, payload).catch((error: unknown) => {
        if (!this.closed) {
          log("plugins.host-reply-error", {
            id: this.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      });
    };
    if (this.proc !== proc || this.closed) {
      return;
    }
    if (method === "host.askLife" && this.liveVoice !== undefined) {
      if (this.inFlightAskLife >= MAX_CONCURRENT_ASK_LIFE) {
        reply({
          error: {
            code: -32_000,
            message: "too many concurrent askLife requests",
          },
        });
        return;
      }
      this.inFlightAskLife += 1;
      try {
        const result = await this.liveVoice.onAskLife(params);
        reply({ result });
      } catch (error) {
        if (error instanceof PluginHostRpcError) {
          reply({ error: { code: error.code, message: error.message } });
        } else {
          reply({
            error: {
              code: -32_603,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
      } finally {
        if (this.proc === proc) {
          this.inFlightAskLife = Math.max(0, this.inFlightAskLife - 1);
        }
      }
      return;
    }
    if (this.inFlightHostCalls >= MAX_CONCURRENT_HOST_CALLS) {
      reply({
        error: {
          code: -32_000,
          message: "too many concurrent host requests",
        },
      });
      return;
    }
    this.inFlightHostCalls += 1;
    try {
      if (method === "host.setPillBlock") {
        this.pillBlock = parsePillUpdate(this.capabilities, params);
        reply({ result: { ok: true } });
        return;
      }
      if (method === "host.lookUpName" && this.liveVoice !== undefined) {
        reply({ result: await this.liveVoice.onLookUpName(params) });
        return;
      }
      const result = await dispatchPluginHostCall(
        this.id,
        this.permissions,
        method,
        params,
        this.capabilities,
        this.dataRoot,
        this.installId
      );
      reply({ result });
    } catch (error) {
      if (error instanceof PluginHostRpcError) {
        reply({ error: { code: error.code, message: error.message } });
      } else {
        reply({
          error: {
            code: -32_603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    } finally {
      if (this.proc === proc) {
        this.inFlightHostCalls = Math.max(0, this.inFlightHostCalls - 1);
      }
    }
  }

  private handleLine(
    proc: Bun.Subprocess<"pipe", "pipe", "ignore">,
    rawLine: string
  ): void {
    const line = rawLine.trim();
    if (line.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(parsed)) {
      return;
    }
    if (this.proc !== proc || this.closed) return;
    this.checkAuthority();
    // Check incoming host requests before pending replies to avoid ID collisions.
    if (
      typeof parsed.method === "string" &&
      (typeof parsed.id === "number" || typeof parsed.id === "string")
    ) {
      void this.handleHostRequest(
        proc,
        parsed.id,
        parsed.method,
        parsed.params
      );
      return;
    }
    if (
      typeof parsed.method === "string" &&
      parsed.id === undefined &&
      this.liveVoice !== undefined &&
      LIVE_VOICE_NOTIFICATIONS.has(parsed.method)
    ) {
      this.liveVoice.onNotification(parsed.method, parsed.params);
      return;
    }
    if (typeof parsed.id !== "number") {
      return;
    }
    const entry = this.pending.get(parsed.id);
    if (!entry) {
      return;
    }
    this.pending.delete(parsed.id);
    clearTimeout(entry.timer);
    if (
      "error" in parsed &&
      parsed.error !== undefined &&
      parsed.error !== null
    ) {
      entry.reject(
        new Error(
          `plugin "${this.id}" RPC error: ${formatRpcError(parsed.error)}`
        )
      );
      return;
    }
    entry.resolve(parsed.result);
  }

  private async readLoop(
    proc: Bun.Subprocess<"pipe", "pipe", "ignore">
  ): Promise<void> {
    let buffer = "";
    try {
      for await (const chunk of proc.stdout.pipeThrough(
        new TextDecoderStream()
      )) {
        buffer += chunk;
        if (buffer.length > MAX_STDOUT_BUFFER) {
          this.killCurrent(
            `plugin "${this.id}" exceeded ${MAX_STDOUT_BUFFER} byte stdout buffer`
          );
          return;
        }
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
          this.handleLine(proc, buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf("\n");
        }
      }
      if (buffer.trim().length > 0) {
        this.handleLine(proc, buffer);
      }
    } catch {
      // Stream closed or terminated.
    } finally {
      if (this.proc === proc) {
        this.killCurrent(`plugin "${this.id}" exited unexpectedly`);
      }
    }
  }

  private rejectAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private killCurrent(reason: string): void {
    const proc = this.proc;
    this.proc = null;
    this.pillBlock = null;
    this.initPromise = null;
    if (!this.closed) {
      this.recordCrash();
    }
    this.rejectAll(new Error(reason));
    if (proc !== null) {
      if (groupedChildren.has(proc.pid))
        stopGroupedChild(proc, () => forgetChild(proc.pid));
    }
    if (this.liveVoice !== undefined && !this.exitNotified) {
      this.exitNotified = true;
      this.liveVoice.onExit(reason);
    }
  }

  async notify(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<void> {
    let proc: Bun.Subprocess<"pipe", "pipe", "ignore">;
    if (this.liveVoice !== undefined) {
      this.checkAuthority();
      if (this.proc === null || this.proc.exitCode !== null) {
        throw new Error(`plugin "${this.id}" is not running`);
      }
      proc = this.proc;
    } else {
      proc = this.ensureStarted();
    }
    const payload = `${JSON.stringify({
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
    })}\n`;
    const writePromise = this.writeLine(proc, payload);
    if (timeoutMs === undefined) {
      await writePromise;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        writePromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const reason = `plugin "${this.id}" stdin stalled for ${timeoutMs}ms on "${method}"`;
            this.killCurrent(reason);
            reject(new Error(reason));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private sendRpc(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<unknown> {
    const ms = timeoutMs ?? this.defaultTimeoutMs;
    const proc = this.ensureStarted();
    const id = this.nextId++;
    const payload = `${JSON.stringify({
      id,
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
    })}\n`;

    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.killCurrent(
          `plugin "${this.id}" timed out after ${ms}ms on "${method}"`
        );
      }, ms);

      this.pending.set(id, {
        reject: rejectPromise,
        resolve: resolvePromise,
        timer,
      });

      this.writeLine(proc, payload).catch((error: unknown) => {
        if (this.proc === proc && !this.closed) {
          this.killCurrent(`plugin "${this.id}" exited unexpectedly`);
          return;
        }
        const entry = this.pending.get(id);
        if (!entry) {
          return;
        }
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  initialize(timeoutMs?: number): Promise<unknown> {
    if (
      this.initPromise !== null &&
      this.proc !== null &&
      this.proc.exitCode === null
    ) {
      return this.initPromise;
    }
    const promise = this.sendRpc(
      "initialize",
      this.initParams,
      timeoutMs
    ).catch((error: unknown) => {
      if (this.initPromise === promise) {
        this.initPromise = null;
      }
      throw error;
    });
    this.initPromise = promise;
    return promise;
  }

  async call(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<unknown> {
    await this.initialize(timeoutMs);
    const result = await this.sendRpc(method, params, timeoutMs);
    this.crashCount = 0;
    this.backoffUntilMs = 0;
    return result;
  }

  close(): void {
    this.closed = true;
    this.killCurrent(`plugin "${this.id}" closed`);
    cleanupRunDir(this.runDir);
  }
}

function buildSubprocessSource(
  proc: PluginProcess,
  rawSource: unknown
): PluginSource {
  const parsed = InitSourceSchema.parse(rawSource);
  let cachedEvents: SourceEvent[] = parsed.events ?? [];
  let cachedHolding: Holding | null = parsed.holding ?? null;
  const hasHolding = parsed.holding !== undefined;
  const hasNewest = parsed.newest !== undefined && parsed.newest !== false;

  const read = (since: Date, before?: Date): SourceEvent[] => {
    proc.checkAuthority();
    const sinceMs = since.getTime();
    const beforeMs = before?.getTime();
    return cachedEvents.filter((event) => {
      const at = Date.parse(event.at);
      return at >= sinceMs && (beforeMs === undefined || at < beforeMs);
    });
  };

  const sync = async (): Promise<void> => {
    const res = SourceSyncSchema.parse(await proc.call("source.sync"));
    if (Array.isArray(res)) {
      cachedEvents = res;
      return;
    }
    if (res.events !== undefined) {
      cachedEvents = res.events;
    }
    if (res.holding !== undefined) {
      cachedHolding = res.holding;
    }
  };

  return {
    ...(parsed.appearance === undefined
      ? {}
      : { appearance: parsed.appearance }),
    ...(hasHolding
      ? {
          holding: () => {
            proc.checkAuthority();
            return cachedHolding;
          },
        }
      : {}),
    integration: parsed.integration,
    kind: parsed.kind,
    label: parsed.label,
    ...(hasNewest
      ? {
          newest: async () =>
            NewestSchema.parse(await proc.call("source.newest")),
        }
      : {}),
    read,
    sync,
  };
}

function buildSubprocessTools(
  proc: PluginProcess,
  rawTools: unknown
): PluginTool[] {
  const metas = z.array(PluginToolMetaSchema).parse(rawTools);
  return metas.map((meta) => ({
    description: meta.description,
    ...(meta.input === undefined ? {} : { input: meta.input }),
    name: meta.name,
    run: async (args) =>
      parsePluginToolAnswer(
        meta.name,
        await proc.call("tools.call", { args, name: meta.name })
      ),
  }));
}

function buildSubprocessActions(
  proc: PluginProcess,
  rawActions: unknown
): PluginAction[] {
  const metas = z.array(PluginToolMetaSchema).max(20).parse(rawActions);
  return metas.map((meta) => ({
    description: meta.description,
    execute: async (payload) =>
      parsePluginToolAnswer(
        meta.name,
        await proc.call("actions.execute", { name: meta.name, payload })
      ),
    ...(meta.input === undefined ? {} : { input: meta.input }),
    name: meta.name,
    propose: async (args) =>
      PluginActionProposalSchema.parse(
        await proc.call("actions.propose", { args, name: meta.name })
      ),
  }));
}

function prepareRunDir(
  id: string,
  realPluginDir: string,
  resolvedCmd: readonly string[]
): { cmd: string[]; cwd: string; runDir: string } {
  const runDir = realpathSync(
    mkdtempSync(join(tmpdir(), `life-plugin-${id}-`))
  );
  try {
    cpSync(realPluginDir, runDir, { recursive: true });
  } catch (error) {
    cleanupRunDir(runDir);
    throw error;
  }
  activeRunDirs.add(runDir);
  const [cmd0, ...rest] = resolvedCmd;
  const rel = cmd0 === undefined ? null : pathInside(realPluginDir, cmd0);
  const cmd =
    cmd0 !== undefined && rel !== null && rel !== ""
      ? [join(runDir, rel), ...rest]
      : [...resolvedCmd];
  return { cmd, cwd: runDir, runDir };
}

/**
 * Spawns one isolated subprocess for a live voice conversation, runs `initialize`,
 * and returns a handle supporting notifications, `host.askLife` and `host.lookUpName`.
 */
export async function startLiveVoiceProcess(
  manifest: PluginManifest,
  realPluginDir: string,
  dataDir: string,
  settings: Record<string, unknown>,
  installId: string | undefined,
  secrets: Record<string, string>,
  callbacks: LiveVoiceProcessCallbacks,
  timeoutMs?: number
): Promise<LiveVoiceProcessHandle> {
  if (!manifest.command) throw new Error("This plugin has no command.");
  const resolvedCmd = resolveCommand(manifest.command, realPluginDir);
  const { cmd, cwd, runDir } = prepareRunDir(
    manifest.id,
    realPluginDir,
    resolvedCmd
  );
  const env = buildPluginEnv(manifest, dataDir, secrets);
  const proc = new PluginProcess(
    manifest.id,
    cmd,
    cwd,
    dirname(realPluginDir),
    env,
    manifest.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    {
      dataDir: manifest.permissions?.dataDir === false ? null : dataDir,
      id: manifest.id,
      settings,
    },
    manifest.permissions,
    manifest.capabilities,
    dirname(dataDir),
    installId,
    runDir,
    callbacks
  );
  try {
    const init = await proc.initialize(timeoutMs);
    if (!isObject(init) || init.id !== manifest.id) {
      throw new Error(
        `plugin initialize id does not match manifest id "${manifest.id}"`
      );
    }
    return proc;
  } catch (error) {
    proc.close();
    throw error;
  }
}

/** Spawns a short-lived process for one `liveVoice.voices` or `liveVoice.sample` call and always closes it. */
export async function runLiveVoiceShortCall(
  manifest: PluginManifest,
  realPluginDir: string,
  dataDir: string,
  settings: Record<string, unknown>,
  installId: string | undefined,
  secrets: Record<string, string>,
  method: "liveVoice.voices" | "liveVoice.sample",
  params: Record<string, unknown>,
  timeoutMs = 15_000
): Promise<unknown> {
  if (!manifest.command) throw new Error("This plugin has no command.");
  const resolvedCmd = resolveCommand(manifest.command, realPluginDir);
  const { cmd, cwd, runDir } = prepareRunDir(
    manifest.id,
    realPluginDir,
    resolvedCmd
  );
  const env = buildPluginEnv(manifest, dataDir, secrets);
  const proc = new PluginProcess(
    manifest.id,
    cmd,
    cwd,
    dirname(realPluginDir),
    env,
    timeoutMs,
    {
      dataDir: manifest.permissions?.dataDir === false ? null : dataDir,
      id: manifest.id,
      settings,
    },
    manifest.permissions,
    manifest.capabilities,
    dirname(dataDir),
    installId,
    runDir
  );
  try {
    const init = await proc.initialize(timeoutMs);
    if (!isObject(init) || init.id !== manifest.id) {
      throw new Error(
        `plugin initialize id does not match manifest id "${manifest.id}"`
      );
    }
    return await proc.call(method, params, timeoutMs);
  } finally {
    proc.close();
  }
}

/**
 * Spawns an out-of-process stdio JSON-RPC plugin, runs `initialize`, and adapts its declared
 * capabilities (`actions`, `payments`, `source`, `tools`) to the `LifePlugin` contract.
 */
export async function createSubprocessPlugin(
  manifest: PluginManifest,
  realPluginDir: string,
  dataDir: string,
  settings: Record<string, unknown> = {},
  installId?: string,
  secrets = readPluginSecrets(manifest.id)
): Promise<{
  handle: SubprocessHandle & { readonly pillBlock: PluginPillBlock | null };
  plugin: LifePlugin;
}> {
  if (!manifest.command) throw new Error("This plugin has no command.");
  const resolvedCmd = resolveCommand(manifest.command, realPluginDir);
  // Run from an isolated temp copy so replacing or removing state/plugins/<id> never hits EBUSY on Windows.
  const { cmd, cwd, runDir } = prepareRunDir(
    manifest.id,
    realPluginDir,
    resolvedCmd
  );
  const env = buildPluginEnv(manifest, dataDir, secrets);
  const proc = new PluginProcess(
    manifest.id,
    cmd,
    cwd,
    dirname(realPluginDir),
    env,
    manifest.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    {
      dataDir: manifest.permissions?.dataDir === false ? null : dataDir,
      id: manifest.id,
      settings,
    },
    manifest.permissions,
    manifest.capabilities,
    dirname(dataDir),
    installId,
    runDir
  );

  try {
    const init = await proc.initialize();
    if (!isObject(init)) {
      throw new TypeError("plugin initialize must return an object");
    }
    if (init.id !== manifest.id) {
      throw new Error(
        `plugin initialize id "${String(init.id)}" does not match manifest id "${manifest.id}"`
      );
    }
    if (typeof init.name !== "string" || init.name.length === 0) {
      throw new TypeError("plugin initialize name must be a non-empty string");
    }

    let payments: PaymentsBackend | undefined;
    if (init.payments !== undefined) {
      if (!isObject(init.payments)) {
        throw new TypeError("plugin payments capability must be an object");
      }
      const integration = IntegrationTermsSchema.parse(
        init.payments.integration
      );
      payments = {
        between: async (from, to, o) =>
          z
            .array(Payment)
            .parse(
              await proc.call("payments.between", { from, to }, o?.timeoutMs)
            ),
        integration,
        readSync: async (o) =>
          PaymentsSync.parse(
            await proc.call("payments.readSync", undefined, o?.timeoutMs)
          ),
      };
    }

    const actions =
      init.actions === undefined
        ? undefined
        : buildSubprocessActions(proc, init.actions);
    const source =
      init.source === undefined
        ? undefined
        : buildSubprocessSource(proc, init.source);
    const tools =
      init.tools === undefined
        ? undefined
        : buildSubprocessTools(proc, init.tools);

    const onEvent =
      manifest.events !== undefined && manifest.events.length > 0
        ? (event: Parameters<NonNullable<LifePlugin["onEvent"]>>[0]) =>
            proc.call("events.notify", event).then(() => undefined)
        : undefined;

    return {
      handle: proc,
      plugin: {
        ...(actions === undefined ? {} : { actions }),
        id: manifest.id,
        name: init.name,
        ...(onEvent === undefined ? {} : { onEvent }),
        ...(payments === undefined ? {} : { payments }),
        ...(source === undefined ? {} : { source }),
        ...(tools === undefined ? {} : { tools }),
      },
    };
  } catch (error) {
    proc.close();
    throw error;
  }
}
