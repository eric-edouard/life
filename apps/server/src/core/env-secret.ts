// Declared environment variables holding capture/API backend credentials (never stored in `settings.json`).

export const CAPTURE_SECRET_ENVS = ["VOICE_TOKEN"] as const;

export type CaptureSecretEnv = (typeof CAPTURE_SECRET_ENVS)[number];

/** Reads one declared capture/API secret from the process environment; undefined when absent or blank. */
export const envSecret = (name: CaptureSecretEnv): string | undefined => {
  const value = process.env[name]?.trim();
  return value !== undefined && value !== "" ? value : undefined;
};
