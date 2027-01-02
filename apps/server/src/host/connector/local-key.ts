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

/**
 * A loopback port's one admission: its own `Host` (127.0.0.1 or localhost, on `port` when given: blocks DNS
 * rebinding), no browser `Origin` (blocks CSRF), then `refusal` (the local key, `keyRefusal`). Null: admitted.
 */
export function localAdmission(
  port?: number,
  refusal: (req: Request) => Promise<Response | null> = keyRefusal()
) {
  return async (req: Request) => {
    const host = req.headers.get("host") ?? new URL(req.url).host;
    const own = LOOPBACK.exec(host);
    const origin = req.headers.get("origin");
    if (
      !own ||
      (port !== undefined && own[1] !== String(port)) ||
      (origin !== null && origin !== "")
    ) {
      return text("local only", 403);
    }
    return await refusal(req);
  };
}
