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
    // Setup's progress (`host/windows/setup-reporting.ts`): on until he says no (`false`); its ID is drawn at its first event.
    setup: z.union([Consent, z.literal(false)]).optional(),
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

/** What every event carries: the release, a switch's random ID and PostHog's privacy fields. Pure. */
const basePropertiesOf = (distinctId: string): Record<string, unknown> =>
  Object.fromEntries([
    ["$app_version", RELEASE],
    ["$ip", "0.0.0.0"],
    ["distinct_id", distinctId],
    ["$process_person_profile", false],
    ["$geoip_disable", true],
  ]);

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
  const properties = basePropertiesOf(consent[0]);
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

/** One built event to PostHog EU, unless no project is built in, this is a test or a measured copy, or 8 wait already. */
const sendToDeveloper = (payload: {
  event: string;
  properties: Record<string, unknown>;
}): void => {
  if (
    !PROJECT ||
    Bun.env.NODE_ENV === "test" ||
    isMeasuredCopy() ||
    pending.length >= MAX_PENDING
  ) {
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
};

const reportToDeveloper = (
  state: string | undefined,
  event: Event,
  at = clock().getTime()
): void => {
  if (!PROJECT || state === undefined || state === "") {
    return;
  }
  try {
    const raw = readJson<{ reporting?: unknown }>(join(state, "settings.json"));
    const payload = captureOf(
      Reporting.optional().parse(raw?.reporting),
      event,
      at
    );
    if (payload) {
      sendToDeveloper(payload);
    }
  } catch {
    // Optional reporting must never break a local write or recursively log failures.
  }
};

const drainReporting = async (): Promise<void> => {
  if (pending.length > 0) {
    await Promise.race([Promise.allSettled(pending), Bun.sleep(DEADLINE)]);
  }
};

export {
  basePropertiesOf,
  Consent,
  captureOf,
  drainReporting,
  Reporting,
  reportToDeveloper,
  sendToDeveloper,
};
