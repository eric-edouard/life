// Loopback mock LLM resolver (`LIFE_LLM_MOCK_URL`).
// Active only on a measured copy (`isMeasuredCopy() && !isOwnLife(dataDir)`); strictly loopback `http:` only so
// nothing can ever leave the Mac.
import { isMeasuredCopy } from "../core/clock";
import { isOwnLife } from "../core/platform";

export {
  fetchMockCompletion,
  type MockCompletionResult,
} from "./providers/mock-completion";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Resolves `LIFE_LLM_MOCK_URL` to a validated loopback `http:` base URL (no trailing slash), or `null` when
 * disabled or outside a measured copy (`isMeasuredCopy() && !isOwnLife(dataDir)`).
 */
export function resolveMockLlmUrl(
  env: Record<string, string | undefined> = process.env,
  dataDir?: string
): string | null {
  const measured =
    env === process.env
      ? isMeasuredCopy()
      : (env.LIFE_NOW !== undefined && env.LIFE_NOW !== "") ||
        (env.LIFE_REPLAY_CLOCK !== undefined && env.LIFE_REPLAY_CLOCK !== "");
  if (!measured || isOwnLife(dataDir)) {
    return null;
  }
  const raw = env.LIFE_LLM_MOCK_URL?.trim();
  if (raw === undefined || raw === "") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`LIFE_LLM_MOCK_URL is not a valid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:") {
    throw new Error(
      `LIFE_LLM_MOCK_URL must use http: protocol, got ${parsed.protocol}`
    );
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `LIFE_LLM_MOCK_URL must target loopback (127.0.0.1, localhost, or [::1]), got ${parsed.hostname}`
    );
  }
  const path = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${path}`;
}
