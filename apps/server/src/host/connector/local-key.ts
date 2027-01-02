import { same, secretIn } from "../../core/secret";
import { text } from "./connector-http";

// The local port's key: the app reads its status with it, on this Mac only (`server.ts`).

/** The key the app reads its status with on this Mac, kept in Life's state (mode 600), made on first use. */
export const localKey = () => secretIn("localKey");
const BEARER = /^Bearer /;

/**
 * The local port's gate: the key as a bearer, compared in constant time, else refused. Read once: a new key takes a
 * restart.
 */
export function keyRefusal(key = localKey()) {
  return (req: Request) => {
    const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
    return Promise.resolve(same(given, key) ? null : text("local only", 401));
  };
}

const LOOPBACK = /^(?:127\.0\.0\.1|localhost)(?::(\d+))?$/;

/** Whether `host` is loopback (`127.0.0.1` or `localhost`), pinned to `port` when given (blocks DNS rebinding). */
export const isOwnLoopbackHost = (host: string | undefined, port?: number) => {
  const own = LOOPBACK.exec(host ?? "");
  return own !== null && (port === undefined || own[1] === String(port));
};

/** Whether `origin` is this loopback server's own HTTP origin on `port`. */
export const isOwnLoopbackOrigin = (origin: string | null, port: number) =>
  origin === `http://127.0.0.1:${port}` ||
  origin === `http://localhost:${port}`;

const isAllowedOrigin = (
  policy: "none" | "own" | "own-on-mutate",
  origin: string | null,
  isMutating: boolean,
  resolvedPort: number | undefined
) => {
  if (policy === "none") {
    return origin === null || origin === "";
  }
  if (resolvedPort === undefined || resolvedPort <= 0) {
    return false;
  }
  if (policy === "own-on-mutate" && isMutating) {
    return isOwnLoopbackOrigin(origin, resolvedPort);
  }
  return origin === null || isOwnLoopbackOrigin(origin, resolvedPort);
};

/**
 * A loopback port's one admission: its own `Host` (127.0.0.1 or localhost, on `port` when given: blocks DNS
 * rebinding), `Origin` (`"none"` by default; `"own"` admits this server's own loopback origin too;
 * `"own-on-mutate"` also requires it on every non-GET/HEAD request; `"own"` and `"own-on-mutate"` fail closed
 * without a resolved port), then `refusal` (the local key, `keyRefusal`). Null: admitted.
 */
export function localAdmission(
  port?: number | (() => number),
  refusal: (req: Request) => Promise<Response | null> = keyRefusal(),
  options: {
    origin?: "none" | "own" | "own-on-mutate";
  } = {}
) {
  const originPolicy = options.origin ?? "none";
  return async (req: Request) => {
    const resolvedPort = typeof port === "function" ? port() : port;
    const host = req.headers.get("host") ?? new URL(req.url).host;
    const origin = req.headers.get("origin");
    const isMutating = req.method !== "GET" && req.method !== "HEAD";
    if (
      !isOwnLoopbackHost(host, resolvedPort) ||
      !isAllowedOrigin(originPolicy, origin, isMutating, resolvedPort)
    ) {
      return text("local only", 403);
    }
    return await refusal(req);
  };
}
