import { randomUUID } from "node:crypto";

import { z } from "zod";

import { localHttp } from "../../../core/local-http";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { bootstrapTokenOf } from "./t3-server";
import type {
  T3PromptSuggestion,
  T3RuntimeRequestDecision,
  T3StreamItem,
} from "./t3-wire";
import {
  streamItemOf,
  T3_METHODS,
  T3_ORCHESTRATION_PROTOCOL,
  T3Frame,
  T3LaunchResult,
  T3Projection,
  T3PromptSuggestion as T3PromptSuggestionSchema,
} from "./t3-wire";

// Life's one client of the embedded T3 server:
// it signs in with this launch's desktop bootstrap token, holds one WebSocket to the orchestration RPC and speaks the
// pinned protocol (`t3-wire.ts`): launch a thread, dispatch a command (a message, a steer, Stop, a provider session's
// detach), read a projection, follow a thread's stream. A lost socket fails the calls in flight (never retried: a
// command may have landed) and every followed thread resumes, on the next socket, after the last sequence it saw. It
// holds no state of Life's and makes no decision: the runtime (`t3-runtime.ts`) does.

/** Why a call failed: the server's answer (`refused`), or none came (`lost`: the socket, a timeout; it may have landed). */
export class T3CallFailed extends Error {
  override name = "T3CallFailed";
  readonly kind: "lost" | "refused";
  constructor(message: string, kind: "lost" | "refused" = "lost") {
    super(message);
    this.kind = kind;
  }
}

/** The server a client signs in to: its address and this launch's bootstrap secret (`T3Server`). */
export interface T3Endpoint {
  bootstrapSecret: string;
  url: string;
}

/** A WebSocket as the client uses it (Bun's, or a test's). */
export interface T3Socket {
  close: () => void;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onopen: ((e: unknown) => void) | null;
  readyState: number;
  send: (data: string) => void;
}

export interface T3ClientDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  openSocket: (url: string) => T3Socket;
}

/** Logs a socket step that failed after its calls were already answered or failed. */
/** The icon of every project Life makes in T3: apart from the Life repo's own "L" in the owner's T3 app. */
export const LIFE_PROJECT_ICON = {
  color: "violet",
  kind: "lucide",
  name: "bot",
};

const observed = (what: string) => (error: unknown) => {
  log("agent-service.runtime", {
    runtime: "t3",
    step: what,
    what: "t3.socket_step_failed",
    ...errorOf(error),
  });
};

/** Bun's WebSocket as a `T3Socket`: its events handed to the client's handlers as they are set. */
function socketOf(ws: WebSocket): T3Socket {
  const s: T3Socket = {
    close: () => ws.close(),
    onclose: null,
    onerror: null,
    onmessage: null,
    onopen: null,
    get readyState() {
      return ws.readyState;
    },
    send: (data) => ws.send(data),
  };
  ws.onclose = (e) => s.onclose?.(e);
  ws.onerror = (e) => s.onerror?.(e);
  ws.onmessage = (e) => s.onmessage?.({ data: e.data });
  ws.onopen = (e) => s.onopen?.(e);
  return s;
}

export const REAL_T3_CLIENT_DEPS: T3ClientDeps = {
  fetch: (url, init) => fetch(url, { ...init, ...localHttp(new URL(url)) }),
  now: Date.now,
  openSocket: (url) => socketOf(new WebSocket(url)),
};

const OPEN = 1;
const CALL_TIMEOUT_MS = 60_000;

/** One followed thread: what it heard last, and who hears it. */
interface Following {
  afterSequence: number | undefined;
  hear: (item: T3StreamItem | { kind: "ended"; why: string }) => void;
  /** The socket it is subscribed on: subscribed once per socket. */
  on?: T3Socket;
  requestId: string;
  threadId: string;
}

/** One prompt-suggestion watcher: no reconnect on socket loss (the caller gives up and detaches). */
interface PromptWatcher {
  hear: (
    item:
      | { kind: "ended"; why: string }
      | { kind: "suggestion"; suggestion: T3PromptSuggestion }
  ) => void;
  requestId: string;
  threadId: string;
}

export interface T3Client {
  /** Closes the socket for good: calls in flight fail, followed threads stop. */
  close: () => void;
  /** Current server configuration, including its live instance catalog. */
  config: () => Promise<unknown>;
  /** Creates project `projectId` on folder `workspaceRoot`; an existing one is kept. */
  createProject: (
    projectId: string,
    title: string,
    workspaceRoot: string
  ) => Promise<void>;
  /** Dispatches `command` (`OrchestrationV2Command`), its command id added. */
  dispatch: (
    command: Record<string, unknown> & { type: string }
  ) => Promise<unknown>;
  /**
   * Follows `threadId`'s stream from after `afterSequence` (none: a snapshot first), the thread made already; undoes
   * with the function. `ended` when the server ends the stream.
   */
  follow: (
    threadId: string,
    hear: (item: T3StreamItem | { kind: "ended"; why: string }) => void,
    afterSequence?: number
  ) => () => void;
  /** Launches a thread (`launchThread`): its id. */
  launch: (input: Record<string, unknown>) => Promise<{ threadId: string }>;
  /** A one-use pairing credential for `scopes` (`/api/auth/pairing-token`). */
  pairingCredential: (
    scopes: string[],
    label: string
  ) => Promise<{ credential: string; expiresAt: string }>;
  /** Thread `threadId`'s projection now. */
  projection: (threadId: string) => Promise<T3Projection>;
  /** Has T3 check instance `instanceId` again now (`server.refreshProviders`), as T3's own app does. */
  refreshProvider: (instanceId: string) => Promise<unknown>;
  /** One call of T3's RPC `tag` with `payload`, its value as T3 gives it (provider setup, `t3-provider-setup.ts`). */
  rpc: (tag: string, payload: unknown) => Promise<unknown>;
  /** The first value of T3's streaming RPC `tag` (its current state, as `provider.auth.subscribe` gives it), then the stream interrupted. */
  firstOf: (tag: string, payload: unknown) => Promise<unknown>;
  /**
   * Gives thread `threadId` its own instructions, revision `revision` (`T3Instructions`), through T3's host channel:
   * only this client, signed in by the bootstrap secret Life alone holds, may set them; T3 hands them to that thread
   * alone at instruction priority on its next provider turn. Resolves once T3 holds that revision; refused when T3
   * holds a later one.
   */
  setInstructions: (instructions: T3Instructions) => Promise<void>;
  /** Sets thread `threadId`'s runtime mode (`thread.runtime-mode.set`). */
  setRuntimeMode?: (
    threadId: string,
    runtimeMode: "approval-required" | "full-access"
  ) => Promise<void>;
  /** Responds to a pending runtime approval request (`runtime-request.respond`). */
  respondRuntimeRequest?: (
    threadId: string,
    requestId: string,
    decision: T3RuntimeRequestDecision
  ) => Promise<void>;
  /** Life's patch 0015: arms host-managed loopback MCP doors for `threadId` for one turn. */
  armMcpDoors?: (input: {
    armedRuns?: string[];
    doors: Record<string, { bearer: string; url: string }>;
    threadId: string;
    updateRunsOnly?: boolean;
  }) => Promise<void>;
  /** Life's patch 0015: disarms host-managed MCP doors, aborting open relays and reporting quiescence. */
  disarmMcpDoors?: (
    threadId: string
  ) => Promise<{ hadStrayWhileDisarmed: boolean; inFlightAtDisarm: number }>;
  /** Life's patch 0015: strictly unloads `threadId` across all active provider sessions, revoking MCP credentials and propagating errors. */
  unloadThread?: (threadId: string) => Promise<void>;
  /** Life's patch 0022: registers Life's loopback claim-and-arm URLs and per-launch shared bearer secret. */
  registerTurnAdmission?: (input: {
    claimUrl: string;
    releaseUrl: string;
    secret: string;
  }) => Promise<void>;
  /** Uploads raw attachment bytes to a signed T3 upload `relativeUrl`. */
  upload?: (
    relativeUrl: string,
    bytes: Uint8Array,
    mimeType: string,
    signal?: AbortSignal
  ) => Promise<void>;
  /** Reads bytes from a signed T3 asset `relativeUrl`. */
  fetchAsset?: (relativeUrl: string, signal?: AbortSignal) => Promise<Response>;
  /**
   * Watches `threadId`'s ephemeral prompt suggestion (`orchestration.subscribePromptSuggestion`). Does not reconnect on
   * socket loss: notifies `{ kind: "ended" }` instead so a post-turn wait gives up and detaches cleanly.
   */
  watchPromptSuggestion: (
    threadId: string,
    hear: (
      item:
        | { kind: "ended"; why: string }
        | { kind: "suggestion"; suggestion: T3PromptSuggestion }
    ) => void
  ) => () => void;
}

/** One revision of a thread's own instructions: immutable once set, superseded only by a later revision. */
export interface T3Instructions {
  revision: number;
  /** Who they are for (the agent's id): T3 keeps it beside them. */
  subject: string;
  text: string;
  threadId: string;
}

const AccessToken = z.object({ access_token: z.string() });
const Ticket = z.object({ ticket: z.string() });

/** The client of `endpoint`, connecting on its first call. */
export function t3ClientOf(
  endpoint: T3Endpoint,
  deps: T3ClientDeps = REAL_T3_CLIENT_DEPS
): T3Client {
  const attachmentRequest = async (relativeUrl: string, init: RequestInit) => {
    const target = URL.parse(relativeUrl, endpoint.url);
    if (
      !relativeUrl.startsWith("/") ||
      !target ||
      target.origin !== new URL(endpoint.url).origin ||
      target.username ||
      target.password
    ) {
      throw new T3CallFailed("Invalid attachment address", "refused");
    }
    try {
      return await deps.fetch(target.href, init);
    } catch {
      init.signal?.throwIfAborted();
      throw new T3CallFailed("Attachment transfer failed");
    }
  };
  let token: Promise<string> | undefined;
  let socket: Promise<T3Socket> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let isClosed = false;
  let next = 0;
  const calls = new Map<
    string,
    {
      /** A streaming RPC read for its first value alone (`firstOf`). */
      isStream?: true;
      reject: (e: Error) => void;
      resolve: (v: unknown) => void;
      timer: Timer;
    }
  >();
  const following = new Map<string, Following>();
  const promptWatchers = new Map<string, PromptWatcher>();

  const headersOf = (access: string) => ({
    authorization: `Bearer ${access}`,
    "content-type": "application/json",
    "x-t3-orchestration-protocol": T3_ORCHESTRATION_PROTOCOL,
  });

  const accessToken = () => {
    if (!token) {
      const nextToken = (async () => {
        const r = await deps.fetch(`${endpoint.url}/oauth/token`, {
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
            requested_token_type:
              "urn:ietf:params:oauth:token-type:access_token",
            subject_token: bootstrapTokenOf(
              endpoint.bootstrapSecret,
              deps.now()
            ),
            subject_token_type:
              "urn:t3:params:oauth:token-type:environment-bootstrap",
          }),
          method: "POST",
        });
        if (!r.ok) {
          throw new T3CallFailed(
            `T3 refused Life's sign-in (${r.status})`,
            "refused"
          );
        }
        return AccessToken.parse(await r.json()).access_token;
      })();
      token = nextToken;
      nextToken.catch(() => {
        if (token === nextToken) {
          token = undefined;
        }
      });
    }
    return token;
  };

  const sendPost = (path: string, body: unknown, access: string) =>
    deps.fetch(`${endpoint.url}${path}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: headersOf(access),
      method: "POST",
    });

  const post = async (path: string, body?: Record<string, unknown>) => {
    const used = accessToken();
    let r = await sendPost(path, body, await used);
    if (r.status === 401) {
      if (token === used) {
        token = undefined;
      }
      r = await sendPost(path, body, await accessToken());
    }
    if (!r.ok) {
      // T3 reports an already-created project as invalid_command. Keep it without echoing the refusal.
      if (
        body?.type === "project.create" &&
        (await r.text()).slice(0, 300).includes("invalid_command")
      )
        return null;
      throw new T3CallFailed(`${path}: ${r.status}`, "refused");
    }
    const answer: unknown = await r.json();
    return answer;
  };

  const lost = (why: string) => {
    socket = undefined;
    for (const [id, call] of calls) {
      clearTimeout(call.timer);
      call.reject(new T3CallFailed(why));
      calls.delete(id);
    }
    for (const [id, watcher] of promptWatchers) {
      promptWatchers.delete(id);
      watcher.hear({ kind: "ended", why });
    }
    // Followed threads go on, on the next socket, after what they heard.
    if (!isClosed && following.size > 0 && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        if (isClosed || following.size === 0) {
          return;
        }
        connect().catch(() => lost("the embedded T3 server is unreachable"));
      }, 500);
      reconnectTimer.unref();
    }
  };

  const subscribe = (s: T3Socket, f: Following) => {
    if (f.on === s) {
      return;
    }
    f.on = s;
    s.send(
      JSON.stringify({
        _tag: "Request",
        headers: [],
        id: f.requestId,
        payload: {
          acceptTextDeltas: true,
          threadId: f.threadId,
          ...(f.afterSequence === undefined
            ? {}
            : { afterSequence: f.afterSequence }),
        },
        tag: T3_METHODS.subscribeThread,
      })
    );
  };

  const onChunk = (
    s: T3Socket,
    frame: Extract<z.infer<typeof T3Frame>, { _tag: "Chunk" }>
  ) => {
    s.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
    const first = calls.get(frame.requestId);
    if (first?.isStream === true && frame.values.length > 0) {
      calls.delete(frame.requestId);
      clearTimeout(first.timer);
      s.send(JSON.stringify({ _tag: "Interrupt", requestId: frame.requestId }));
      first.resolve(frame.values[0]);
      return;
    }
    const watcher = promptWatchers.get(frame.requestId);
    if (watcher) {
      for (const v of frame.values) {
        const suggestion = T3PromptSuggestionSchema.safeParse(v);
        if (suggestion.success) {
          watcher.hear({ kind: "suggestion", suggestion: suggestion.data });
        }
      }
      return;
    }
    const follow = following.get(frame.requestId);
    if (!follow) {
      return;
    }
    for (const v of frame.values) {
      const item = streamItemOf(v);
      if (item.kind === "other") {
        continue;
      }
      // Never heard twice: a resumed stream may repeat what came before its gap.
      if (
        follow.afterSequence !== undefined &&
        item.sequence <= follow.afterSequence
      ) {
        continue;
      }
      follow.afterSequence = item.sequence;
      follow.hear(item);
    }
  };

  const onExit = (
    frame: Extract<z.infer<typeof T3Frame>, { _tag: "Exit" }>
  ) => {
    const endedWatcher = promptWatchers.get(frame.requestId);
    if (endedWatcher) {
      promptWatchers.delete(frame.requestId);
      endedWatcher.hear({
        kind: "ended",
        why: JSON.stringify(frame.exit).slice(0, 600),
      });
      return;
    }
    const ended = following.get(frame.requestId);
    if (ended) {
      // The server ended the stream (a thread it doesn't know, a refusal): it is not followed again.
      following.delete(frame.requestId);
      ended.hear({
        kind: "ended",
        why: JSON.stringify(frame.exit).slice(0, 600),
      });
      return;
    }
    const call = calls.get(frame.requestId);
    if (!call) {
      return;
    }
    calls.delete(frame.requestId);
    clearTimeout(call.timer);
    if (frame.exit._tag === "Success") {
      call.resolve(frame.exit.value);
    } else {
      call.reject(
        new T3CallFailed(
          JSON.stringify(frame.exit.cause).slice(0, 600),
          "refused"
        )
      );
    }
  };

  const onFrame = (s: T3Socket, raw: unknown) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      return;
    }
    const f = T3Frame.safeParse(parsed);
    if (!f.success) {
      return;
    }
    const frame = f.data;
    if (frame._tag === "Ping") {
      s.send(JSON.stringify({ _tag: "Pong" }));
    } else if (frame._tag === "Chunk") {
      onChunk(s, frame);
    } else if (frame._tag === "Exit") {
      onExit(frame);
    }
  };

  const closed = () => isClosed;

  const connect = () => {
    if (closed()) {
      return Promise.reject(new T3CallFailed("the client is closed"));
    }
    if (!socket) {
      const nextSocket = (async () => {
        const { ticket } = Ticket.parse(
          await post("/api/auth/websocket-ticket")
        );
        if (closed()) {
          throw new T3CallFailed("the client is closed");
        }
        const s = deps.openSocket(
          `${endpoint.url.replace(/^http/u, "ws")}/ws?orchestrationProtocol=${T3_ORCHESTRATION_PROTOCOL}&wsTicket=${encodeURIComponent(ticket)}`
        );
        await new Promise<void>((resolve, reject) => {
          s.onopen = () => resolve();
          s.onerror = () =>
            reject(
              new T3CallFailed("the embedded T3 server refused the socket")
            );
        });
        if (closed()) {
          s.close();
          throw new T3CallFailed("the client is closed");
        }
        s.onmessage = (e) => onFrame(s, e.data);
        s.onclose = () => lost("the socket to the embedded T3 server closed");
        s.onerror = () => s.close();
        for (const f of following.values()) {
          subscribe(s, f);
        }
        return s;
      })();
      socket = nextSocket;
      nextSocket.catch(() => {
        if (socket === nextSocket) {
          socket = undefined;
        }
      });
    }
    return socket;
  };

  const call = async (
    tag: string,
    payload: unknown,
    isStream?: true
  ): Promise<unknown> => {
    if (isClosed) {
      throw new T3CallFailed("the client is closed");
    }
    const s = await connect();
    const id = `c${++next}`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(
          new T3CallFailed(
            `${tag} gave no answer in ${CALL_TIMEOUT_MS / 1000} s`
          )
        );
      }, CALL_TIMEOUT_MS);
      calls.set(id, {
        ...(isStream ? { isStream } : {}),
        reject,
        resolve,
        timer,
      });
      s.send(
        JSON.stringify({ _tag: "Request", headers: [], id, payload, tag })
      );
    });
  };

  return {
    config: () => call("server.getConfig", {}),
    refreshProvider: (instanceId) =>
      call("server.refreshProviders", { instanceId }),
    rpc: (tag, payload) => call(tag, payload),
    firstOf: (tag, payload) => call(tag, payload, true),
    close() {
      isClosed = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      following.clear();
      // A socket that never opened has nothing to close: `connect` already failed its calls.
      socket?.then((s) => s.close()).catch(observed("close"));
      lost("the client is closed");
    },
    async createProject(projectId, title, workspaceRoot) {
      await post("/api/projects/mutate", {
        commandId: randomUUID(),
        projectId,
        title,
        type: "project.create",
        workspaceRoot,
      });
      // T3 takes no icon on create: set after it, on a kept project too. A refused icon never fails the launch.
      await post("/api/projects/mutate", {
        commandId: randomUUID(),
        projectIcon: LIFE_PROJECT_ICON,
        projectId,
        type: "project.update",
      }).catch(observed("project icon"));
    },
    dispatch: (command) =>
      call(T3_METHODS.dispatchCommand, { commandId: randomUUID(), ...command }),
    follow(threadId, hear, afterSequence) {
      const f: Following = {
        afterSequence,
        hear,
        requestId: `s${++next}`,
        threadId,
      };
      following.set(f.requestId, f);
      connect()
        .then((s) => {
          if (following.has(f.requestId) && s.readyState === OPEN) {
            subscribe(s, f);
          }
        })
        .catch(() => lost("the embedded T3 server is unreachable"));
      return () => {
        following.delete(f.requestId);
        socket
          ?.then((s) => {
            if (s.readyState === OPEN) {
              s.send(
                JSON.stringify({ _tag: "Interrupt", requestId: f.requestId })
              );
            }
          })
          .catch(observed("unfollow"));
      };
    },
    async launch(input) {
      const r = T3LaunchResult.parse(
        await call(T3_METHODS.launchThread, {
          commandId: randomUUID(),
          ...input,
        })
      );
      return { threadId: r.threadId };
    },
    async pairingCredential(scopes, label) {
      return z
        .object({ credential: z.string(), expiresAt: z.string() })
        .parse(await post("/api/auth/pairing-token", { label, scopes }));
    },
    async setInstructions({ revision, subject, text, threadId }) {
      await call(T3_METHODS.setThreadInstructions, {
        revision,
        subject,
        text,
        threadId,
      });
    },
    async setRuntimeMode(threadId, runtimeMode) {
      await call(T3_METHODS.dispatchCommand, {
        commandId: randomUUID(),
        runtimeMode,
        threadId,
        type: "thread.runtime-mode.set",
      });
    },
    async respondRuntimeRequest(threadId, requestId, decision) {
      await call(T3_METHODS.dispatchCommand, {
        commandId: randomUUID(),
        decision,
        requestId,
        threadId,
        type: "runtime-request.respond",
      });
    },
    async armMcpDoors(input) {
      await call(T3_METHODS.armMcpDoors, input);
    },
    async disarmMcpDoors(threadId) {
      return z
        .object({
          hadStrayWhileDisarmed: z.boolean(),
          inFlightAtDisarm: z.number(),
        })
        .parse(await call(T3_METHODS.disarmMcpDoors, { threadId }));
    },
    async unloadThread(threadId) {
      await call(T3_METHODS.unloadThread, { threadId });
    },
    async registerTurnAdmission(input) {
      await call(T3_METHODS.registerTurnAdmission, input);
    },
    async upload(relativeUrl, bytes, mimeType, signal) {
      const timeout = AbortSignal.timeout(30_000);
      const r = await attachmentRequest(relativeUrl, {
        body: new Uint8Array(bytes),
        headers: {
          "content-length": String(bytes.byteLength),
          "content-type": mimeType,
        },
        method: "POST",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      if (!r.ok) {
        throw new T3CallFailed(
          `Attachment upload refused (HTTP ${r.status})`,
          "refused"
        );
      }
    },
    async fetchAsset(relativeUrl, signal) {
      const timeout = AbortSignal.timeout(30_000);
      return await attachmentRequest(relativeUrl, {
        method: "GET",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    },
    async projection(threadId) {
      return T3Projection.parse(
        await call(T3_METHODS.getThreadProjection, { threadId })
      );
    },
    watchPromptSuggestion(threadId, hear) {
      const w: PromptWatcher = {
        hear,
        requestId: `p${++next}`,
        threadId,
      };
      promptWatchers.set(w.requestId, w);
      connect()
        .then((s) => {
          if (promptWatchers.has(w.requestId) && s.readyState === OPEN) {
            s.send(
              JSON.stringify({
                _tag: "Request",
                headers: [],
                id: w.requestId,
                payload: { threadId },
                tag: T3_METHODS.subscribePromptSuggestion,
              })
            );
          }
        })
        .catch(() => {
          if (promptWatchers.delete(w.requestId)) {
            w.hear({
              kind: "ended",
              why: "the embedded T3 server is unreachable",
            });
          }
        });
      return () => {
        if (!promptWatchers.delete(w.requestId)) {
          return;
        }
        socket
          ?.then((s) => {
            if (s.readyState === OPEN) {
              s.send(
                JSON.stringify({ _tag: "Interrupt", requestId: w.requestId })
              );
            }
          })
          .catch(observed("unwatchPromptSuggestion"));
      };
    },
  };
}
