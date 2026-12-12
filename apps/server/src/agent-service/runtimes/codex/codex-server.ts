import { tmpdir } from "node:os";
import { clock, HOUR } from "../../../core/clock";
import {
  EXIT_WITHIN_MS,
  openingOf,
  spawnFor,
  withinLaunch,
} from "../session-runtime";

// One `codex app-server` per config home, shared by its threads (3 Dec 2026, after Nod's one warm
// app-server): requests multiplexed by id, notifications routed by their thread, approvals answered by the runtime's
// own rule. A thread's connection ends with `thread/unsubscribe` (`release`), never the server's end. The server exits
// once no thread is subscribed for `keepWarm`; one older than `FRESH_FOR_MS` takes no new thread and exits once its own
// let go, so its hooks' trust and the guard's facts (read at its spawn) are read again within the hour.

/** How long a server takes new threads after its spawn. */
const FRESH_FOR_MS = HOUR;

/** What a thread hears of the server: its notifications, and the server's end. */
export interface ThreadEar {
  onExit: () => void;
  onNotice: (method: string, params: Record<string, unknown>) => void;
}

export interface CodexServer {
  /** Stops hearing thread `id` and unsubscribes it. */
  release: (id: string) => void;
  request: (
    method: string,
    params?: Record<string, unknown>,
    budget?: number
  ) => Promise<Record<string, unknown>>;
  /** Hears thread `id`'s notifications until `release` or the server's end. */
  subscribe: (id: string, ear: ThreadEar) => void;
}

interface RpcLine {
  error?: { code?: number; message?: string };
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

interface Server extends CodexServer {
  at: number;
  ready: Promise<void>;
  /** Takes no new thread, and ends once its own let go. */
  retire: () => void;
}

/**
 * The runtime's server, spawned by `spec` (its command and environment) when none takes threads; `answer` replies to
 * the server's own requests (an approval) by the runtime's rule.
 */
export function codexServerOf(
  spec: () => Promise<{ command: string[]; env: Record<string, string> }>,
  answer: (
    method: string,
    params: Record<string, unknown> | undefined
  ) => object,
  keepWarm: number,
  launchWithin: number
) {
  let current: Server | undefined;

  function spawnServer() {
    const pending = new Map<
      number,
      {
        reject: (e: Error) => void;
        resolve: (r: Record<string, unknown>) => void;
        deadline: Timer;
      }
    >();
    const threads = new Map<string, ThreadEar>();
    let nextId = 1;
    let timer: Timer | undefined;
    let write: (msg: object) => void = () => undefined;
    let close: () => Promise<void> = () => Promise.resolve();
    let isRetired = false;
    /** Set once it starts closing: no request is written to it, and it is no longer `current`. */
    let isClosed = false;
    const closeNow = () => {
      isClosed = true;
      if (current === s) {
        current = undefined;
      }
      return close().catch(() => undefined);
    };

    const s: Server = {
      at: clock().getTime(),
      ready: Promise.resolve(),
      release(id) {
        if (!threads.delete(id)) {
          return;
        }
        s.request("thread/unsubscribe", { threadId: id }).catch(
          () => undefined
        );
        whenIdle();
      },
      request: (method, params, budget = launchWithin) =>
        new Promise((resolve, reject) => {
          if (isClosed) {
            reject(new Error("codex app-server exited"));
            return;
          }
          // A request in flight keeps it warm: a slow `thread/start` on a loaded Mac once outlived `keepWarm` (#2203).
          clearTimeout(timer);
          const id = nextId;
          nextId += 1;
          const within =
            method === "turn/interrupt" || method === "thread/unsubscribe"
              ? Math.min(EXIT_WITHIN_MS, budget)
              : budget;
          const deadline = setTimeout(() => {
            s.retire();
            replied(id, {
              error: {
                message: `codex app-server ${method} did not answer within ${within} ms`,
              },
            });
          }, within);
          pending.set(id, { deadline, reject, resolve });
          write({ id, method, ...(params ? { params } : {}) });
        }),
      retire() {
        isRetired = true;
        if (current === s) {
          current = undefined;
        }
        whenIdle();
      },
      subscribe(id, ear) {
        clearTimeout(timer);
        threads.set(id, ear);
      },
    };

    /** With no thread left and no request waiting: a retired server ends now, the current one after `keepWarm`. */
    const whenIdle = () => {
      if (isClosed || threads.size > 0 || pending.size > 0) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(closeNow, isRetired ? 0 : keepWarm);
    };

    /** The server's reply to request `id`. */
    const replied = (id: number, msg: RpcLine) => {
      const wait = pending.get(id);
      if (!wait) {
        return;
      }
      clearTimeout(wait.deadline);
      pending.delete(id);
      whenIdle();
      if (msg.error) {
        wait.reject(
          new Error(msg.error.message ?? `RPC error ${msg.error.code}`)
        );
      } else {
        wait.resolve(msg.result ?? {});
      }
    };

    const heard = (line: string) => {
      let msg: RpcLine;
      try {
        msg = JSON.parse(line) as RpcLine;
      } catch {
        return;
      }
      if (msg.id !== undefined && msg.method) {
        write({ id: msg.id, ...answer(msg.method, msg.params) });
      } else if (typeof msg.id === "number") {
        replied(msg.id, msg);
      } else if (msg.method) {
        const p = msg.params ?? {};
        threads
          .get(String(p.threadId ?? p.conversationId))
          ?.onNotice(msg.method, p);
      }
    };

    s.ready = (async () => {
      const { command, env } = await spec();
      // Of no one agent, in no one's folder: each thread has its own (`cwd`), its tools their agent (`shell_environment_policy.set`).
      const p = spawnFor({ folder: tmpdir() }, command, env, openingOf());
      /** Why it ended: the spawn's error, else its exit code and signal. */
      const whyOf = (e: Error | undefined) =>
        e?.message ?? `code ${p.child.exitCode}, signal ${p.child.signalCode}`;
      const notStarted = p.exited.then((e) => {
        throw new Error(`codex app-server exited as it started (${whyOf(e)})`);
      });
      notStarted.catch(() => undefined);
      write = (msg) => {
        if (!p.child.stdin.destroyed) {
          p.child.stdin.write(`${JSON.stringify(msg)}\n`);
        }
      };
      close = () => p.close();
      let buffer = "";
      p.child.stdout.setEncoding("utf8");
      p.child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const l of lines) {
          if (l.trim()) {
            heard(l);
          }
        }
      });
      p.exited.then((e) => {
        isClosed = true;
        clearTimeout(timer);
        if (current === s) {
          current = undefined;
        }
        for (const id of pending.keys()) {
          replied(id, {
            error: { message: `codex app-server exited (${whyOf(e)})` },
          });
        }
        for (const ear of threads.values()) {
          ear.onExit();
        }
        threads.clear();
      });
      await withinLaunch(
        s.request("initialize", {
          capabilities: { experimentalApi: true },
          clientInfo: { name: "life-desk", version: "1" },
        }),
        "codex app-server",
        launchWithin,
        () => close(),
        [notStarted]
      );
      write({ method: "initialized" });
      whenIdle();
    })();
    s.ready.catch(() => {
      if (current === s) {
        current = undefined;
      }
    });
    return s;
  }

  /** The server taking threads now: spawned when none does, one past `FRESH_FOR_MS` retired. */
  return async (): Promise<CodexServer> => {
    if (current && clock().getTime() - current.at > FRESH_FOR_MS) {
      const old = current;
      current = undefined;
      old.ready.then(old.retire).catch(() => undefined);
    }
    current ??= spawnServer();
    const s = current;
    await s.ready;
    return s;
  };
}
