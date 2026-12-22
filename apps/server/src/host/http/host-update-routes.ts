import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import { realTime, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HEADERS, text } from "../connector/connector-http";
import { isPhoneClient, readOAuthState } from "../connector/oauth-store";
import { OFFER, readHostUpdateStatus } from "../status/host-update-status";
import { pilotBuild } from "../status/pilot-build";
import { isUpdateChecksAllowed } from "../status/update-checks-policy";
import type { Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInJsonOf } from "./sign-in-routes";

const DIR = join(LIFE_STATE_DIR, "host-update");
const REFRESH = 10 * SECOND;
const Decision = z.strictObject({
  action: z.enum(["update", "later"]),
  offerId: OFFER,
});

// An atomic create, never replacement. Even two connectors overlapping during a restart can't
// replace the winning command. The updater binds it to its own release, expires it and rotates the id.
function publishDecision(
  dir: string,
  decision: z.infer<typeof Decision>,
  at: number
) {
  const temp = join(dir, `.decision-${crypto.randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify({ ...decision, at }), {
    flag: "wx",
    mode: 0o600,
  });
  try {
    linkSync(temp, join(dir, `decision-${decision.offerId}.json`));
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

const local = {
  dir: DIR,
  enabled: () => isUpdateChecksAllowed(),
  now: realTime,
  pilot: pilotBuild,
  paired: (client: string) => isPhoneClient(readOAuthState(), client),
};

/** A decision is a receipt only. Installation and verified recovery belong to the desktop updater. */
export function hostUpdateRoutes(host = local): Hono<Admitted> {
  const path = "/host-update";
  return new Hono<Admitted>().on(
    ["GET", "POST"],
    path,
    signInBodyLimit(),
    async (c) => {
      if (!isHisPhone(c)) {
        return text("phone only", 403);
      }
      const post = c.req.method === "POST";
      const parsed = post
        ? Decision.safeParse(await signInJsonOf(c))
        : undefined;
      if (parsed && !parsed.success) {
        return text("invalid decision", 400);
      }
      try {
        // Recheck after the last await. A phone may have been unpaired while sending its body.
        if (!host.paired(c.get("auth").clientId)) {
          return text("unavailable", 403);
        }
        const headers = new Headers(HEADERS);
        headers.set("Life-Protocol", "1-1");
        if (!host.enabled()) {
          return post
            ? text("unavailable", 403)
            : new Response(null, { status: 204, headers });
        }
        const now = host.now();
        const status = readHostUpdateStatus(host.dir, now)?.status;
        if (!parsed) {
          const build = host.pilot(host.dir, now);
          if (build !== undefined && build !== "") {
            headers.set("Life-Pilot-Build", build);
          }
          return status
            ? Response.json(status, { headers })
            : new Response(null, { status: 204, headers });
        }
        if (
          parsed.data.offerId !== status?.offerId ||
          !publishDecision(host.dir, parsed.data, now)
        ) {
          return text("offer changed", 409);
        }
        return new Response(null, { status: 202, headers: HEADERS });
      } catch {
        return text("update status unavailable", 503);
      }
    }
  );
}

/** Exercise the real public listener and its admission layer without a token or a network dependency. */
export function watchServingConnector(port: number, dir = DIR) {
  const probe = async () => {
    try {
      // No ongoing loopback traffic or health writes outside a recovery rehearsal or update.
      const tx = readJson<{ phase?: string }>(join(dir, "transaction.json"));
      if (
        tx?.phase === undefined ||
        ![
          "installing",
          "preflight",
          "migrating",
          "validating",
          "restoring",
          "restored",
          "restarting",
        ].includes(tx.phase)
      ) {
        return;
      }
      const response = await fetch(`http://127.0.0.1:${port}/host-update`, {
        proxy: false,
        redirect: "error",
        signal: AbortSignal.timeout(3 * SECOND),
      });
      if (
        response.status !== 401 ||
        (await response.text()) !== "unauthorized"
      ) {
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeJson(join(dir, "serving.json"), {
        at: realTime(),
        pid: process.pid,
      });
    } catch {
      // No response or storage failure means no fresh evidence for the recovery process.
    }
  };
  void probe();
  return setInterval(() => {
    void probe();
  }, REFRESH).unref();
}
