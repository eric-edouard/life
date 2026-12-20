import { join } from "node:path";

import { z } from "zod";

import { HOUR, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";

const Pilot = z.strictObject({
  build: z.string().regex(/^\d{8}\.([01]\d|2[0-3])[0-5]\d$/u),
  expires: z.iso.datetime(),
});
const Cache = z.strictObject({
  checked: z.number().int(),
  pilot: Pilot.optional(),
});

// Privacy: GitHub sees the host IP and this fixed public path only. Disable with updateChecks.
async function readPilot() {
  const response = await fetch(
    "https://raw.githubusercontent.com/eric-edouard/life/pilot-ios/pilot-ios.json",
    {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(5 * SECOND),
    }
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return undefined;
  }
  let body = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    if (chunk.length > 1024) return undefined;
    body += decoder.decode(chunk, { stream: true });
    if (body.length > 1024) return undefined;
  }
  return JSON.parse(body + decoder.decode()) as unknown;
}

/** Never hold the desktop offer open for GitHub. The next foreground poll picks up the result. */
export function pilotBuild(
  dir: string,
  now: number,
  read: () => Promise<unknown> = readPilot
) {
  const file = join(dir, "pilot-build.json");
  try {
    const cache = Cache.safeParse(readJson(file)).data;
    if (!cache || now - cache.checked >= HOUR) {
      writeJson(file, { checked: now, pilot: cache?.pilot });
      void read()
        .then((value) => {
          const pilot = Pilot.safeParse(value).data;
          if (pilot || z.strictObject({}).safeParse(value).success) {
            writeJson(file, { checked: now, pilot });
          }
        })
        .catch((error: unknown) => {
          log("run.error", { ...errorOf(error), step: "status.pilot-build" });
        });
    }
    const pilot = cache?.pilot;
    return pilot && Date.parse(pilot.expires) > now ? pilot.build : undefined;
  } catch {
    return undefined;
  }
}
