import { join } from "node:path";
import { z } from "zod";
import { clock, isMeasuredCopy } from "./clock";
import { readJson } from "./files";

// Only a public Life EU ingestion token belongs here. No project means no network.
declare const LIFE_POSTHOG_PROJECT: string;
const PROJECT: string =
  typeof LIFE_POSTHOG_PROJECT === "string" ? LIFE_POSTHOG_PROJECT : "";
declare const LIFE_RELEASE: string;
const RELEASE: string =
  typeof LIFE_RELEASE === "string" ? LIFE_RELEASE : "development";
// The start stays local so delayed phone uploads cannot cross consent periods.
const Consent = z.tuple([z.uuidv4(), z.int().nonnegative()]);
const Reporting = z
  .object({
    analytics: Consent.optional(),
    diagnostics: Consent.optional(),
  })
  .strict();

const Failures = z.enum([
  "crash",
  "hang",
  "cpu_exception",
  "disk_write_exception",
  "app_error",
  "server_error",
  "host_crash",
  "run_error",
]);
const Features = z.enum(["life_asked", "messages_searched"]);
type Event = z.infer<typeof Failures> | z.infer<typeof Features>;
const projectKey = Object.fromEntries([["api_key", PROJECT]]);
const MAX_PENDING = 8;
const DEADLINE = 1500;
let pending: Promise<void>[] = [];

// Privacy: only fixed events and an independent random ID per switch to PostHog EU.
// Turn either off in Settings → General. No SDK, automatic properties, profiles or queue.
const captureOf = (
  reporting: z.infer<typeof Reporting> | undefined,
  event: Event,
  at: number
): { event: string; properties: Record<string, unknown> } | undefined => {
  const isDiagnostic = Failures.safeParse(event).success;
  const consent = isDiagnostic ? reporting?.diagnostics : reporting?.analytics;
  if (
    !(
      consent &&
      at >= consent[1] &&
      (isDiagnostic || Features.safeParse(event).success)
    )
  ) {
    return undefined;
  }
  const properties: Record<string, unknown> = Object.fromEntries([
    ["$app_version", RELEASE],
    ["$ip", "0.0.0.0"],
    ["distinct_id", consent[0]],
    ["$process_person_profile", false],
    ["$geoip_disable", true],
  ]);
  if (isDiagnostic) {
    properties.$exception_list = [
      {
        type: event,
        value: event,
        mechanism: {
          type: "generic",
          handled: event !== "crash" && event !== "host_crash",
        },
      },
    ];
    properties.$exception_fingerprint = event;
  }
  return { event: isDiagnostic ? "$exception" : event, properties };
};

const reportToDeveloper = (
  state: string | undefined,
  event: Event,
  at = clock().getTime()
): void => {
  if (
    !PROJECT ||
    state === undefined ||
    state === "" ||
    Bun.env.NODE_ENV === "test" ||
    isMeasuredCopy() ||
    pending.length >= MAX_PENDING
  ) {
    return;
  }
  try {
    const raw = readJson<{ reporting?: unknown }>(join(state, "settings.json"));
    const payload = captureOf(
      Reporting.optional().parse(raw?.reporting),
      event,
      at
    );
    if (!payload) {
      return;
    }
    const request: Promise<void> = fetch("https://eu.i.posthog.com/i/v0/e/", {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, ...projectKey }),
      signal: AbortSignal.timeout(DEADLINE),
    })
      .then(async (response: Response): Promise<void> => {
        await response.body?.cancel();
      })
      .catch((): void => {
        /* Offline reports expire here. */
      })
      .finally((): void => {
        pending = pending.filter(
          (item: Promise<void>): boolean => item !== request
        );
      });
    pending.push(request);
  } catch {
    // Optional reporting must never break a local write or recursively log failures.
  }
};

const drainReporting = async (): Promise<void> => {
  if (pending.length > 0) {
    await Promise.race([Promise.allSettled(pending), Bun.sleep(DEADLINE)]);
  }
};

export { captureOf, drainReporting, Reporting, reportToDeveloper };
