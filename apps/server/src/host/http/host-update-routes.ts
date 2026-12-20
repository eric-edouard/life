import { linkSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import { MIN, realTime, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import { HEADERS, text } from "../connector/connector-http";
import { isPhoneClient, readOAuthState } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { isHisPhone, signInBodyLimit, signInJsonOf } from "./sign-in-routes";

const DIR = join(LIFE_STATE_DIR, "host-update");
const MAX_STATUS_BYTES = 16 * 1024;
const MAX_NOTES = 2000;
const REFRESH = 10 * SECOND;
const VERSION = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+$/u);
const OFFER = z.uuidv4().lowercase();
const Status = z.strictObject({
  at: z.number().int().positive(),
  current: VERSION,
  deferred: z.boolean().optional(),
  notes: z.string().max(MAX_NOTES).optional(),
  offerId: OFFER.optional(),
  phase: z.enum([
    "current",
    "available",
    "desktop",
    "downloading",
    "waiting",
    "installing",
    "checking",
    "updated",
    "rolledBack",
    "failed",
    "manual",
  ]),
  platform: z.enum(["mac", "windows"]),
  target: VERSION.optional(),
});
const Decision = z.strictObject({
  action: z.enum(["update", "later"]),
  offerId: OFFER,
});

/** Only a fresh publication by this machine's updater, never phone-supplied release metadata. */
function readStatus(dir: string, now: number) {
  const file = join(dir, "status.json");
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_STATUS_BYTES) return;
  const parsed = Status.safeParse(readJson(file));
  if (!parsed.success) return;
  const { at, ...status } = parsed.data;
  if (at > now || now - at >= MIN) return;
  if (status.phase === "available") {
    if (!status.offerId || !status.target || status.target === status.current)
      return;
  } else if (status.offerId) return;
  return status;
}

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
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

const local = {
  dir: DIR,
  enabled: () => settings().updateChecks !== false,
  now: realTime,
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
      if (!isHisPhone(c)) return text("phone only", 403);
      const post = c.req.method === "POST";
      const parsed = post
        ? Decision.safeParse(await signInJsonOf(c))
        : undefined;
      if (parsed && !parsed.success) return text("invalid decision", 400);
      try {
        // Recheck after the last await. A phone may have been unpaired while sending its body.
        if (!host.paired(c.get("auth").clientId) || !host.enabled())
          return text("unavailable", 403);
        const now = host.now();
        const status = readStatus(host.dir, now);
        if (!parsed)
          return status
            ? Response.json(status, { headers: HEADERS })
            : new Response(null, { status: 204, headers: HEADERS });
        if (
          parsed.data.offerId !== status?.offerId ||
          !publishDecision(host.dir, parsed.data, now)
        )
          return text("offer changed", 409);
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
        !tx?.phase ||
        ![
          "installing",
          "validating",
          "restoring",
          "restored",
          "restarting",
        ].includes(tx.phase)
      )
        return;
      const response = await fetch(`http://127.0.0.1:${port}/host-update`, {
        proxy: false,
        redirect: "error",
        signal: AbortSignal.timeout(3 * SECOND),
      });
      if (response.status !== 401 || (await response.text()) !== "unauthorized")
        return;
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
  return setInterval(probe, REFRESH).unref();
}
