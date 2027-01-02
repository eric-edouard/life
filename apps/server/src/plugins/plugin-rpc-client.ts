import { parentPort } from "node:worker_threads";

import { clock } from "../core/clock";
import { log } from "../core/log";
import { spawnGroupedChild, stopGroupedChild } from "../core/proc";
import { isObject } from "../core/settings-schema";
import type {
  PluginCapability,
  PluginPermissions,
  PluginPillBlock,
} from "./contract";
import {
  dispatchPluginHostCall,
  parsePillUpdate,
  PluginHostRpcError,
} from "./host-rpc";
import { assertPluginAuthority } from "./plugin-authority";
import { cleanupRunDir, forgetChild, groupedChildren } from "./plugin-sandbox";

interface PendingCall {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SubprocessHandle {
  isClosed: () => boolean;
  checkAuthority: () => void;
  close: () => void;
  wakePill: () => Promise<void>;
}

function formatRpcError(error: unknown): string {
  if (isObject(error) && typeof error.message === "string") {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

const MAX_STDOUT_BUFFER = 16 * 1024 * 1024;
const MAX_CONCURRENT_HOST_CALLS = 4;
const DEFAULT_BACKOFF_BASE_MS = 500;
const MAX_BACKOFF_MS = 30_000;

export class PluginProcess implements SubprocessHandle {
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
  pillBlock: PluginPillBlock | null = null;
  private inFlightHostCalls = 0;
  private readonly initParams: unknown;
  private initPromise: Promise<unknown> | null = null;
  private closed = false;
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
    runDir?: string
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
