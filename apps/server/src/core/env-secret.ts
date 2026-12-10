// Declared environment variables holding capture/API backend credentials (never stored in `settings.json`).
// Kept dependency-free (no `core/paths.ts` or Bun-only globals) so Node-loaded extensions (`pi-extension.ts`) can import
// `web-search/backend.ts` cleanly.

export const CAPTURE_SECRET_ENVS = [
  "APIFY_TOKEN",
  "BRAVE_SEARCH_API_KEY",
  "PERPLEXITY_API_KEY",
  "SERPAPI_API_KEY",
  "SERPER_API_KEY",
  "TAVILY_API_KEY",
  "VOICE_TOKEN",
] as const;

export type CaptureSecretEnv = (typeof CAPTURE_SECRET_ENVS)[number];

/** Reads one declared capture/API secret from the process environment; undefined when absent or blank. */
export const envSecret = (name: CaptureSecretEnv): string | undefined =>
  process.env[name]?.trim() || undefined;
