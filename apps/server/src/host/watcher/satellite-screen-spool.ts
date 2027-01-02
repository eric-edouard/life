import { z } from "zod";

import { clock } from "../../core/clock";
import { isScreenLookExcluded } from "../processes/remember-screen";
import {
  authedSatelliteFetch,
  checkPairingIdentity,
  MAX_SATELLITE_BATCH_BYTES,
  readSatelliteAppVersion,
} from "./satellite-client";
import type { SatelliteFetch, SpooledScreenItem } from "./satellite-store";
import {
  advanceScreenSeq,
  appendScreenSpool,
  clearPendingScreenBatch,
  dropScreenSpoolPrefix,
  purgeScreenSpool,
  readNextScreenSeq,
  readPendingScreenBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  SATELLITE_ROOT,
  writePendingScreenBatch,
  writeScreenSpool,
} from "./satellite-store";

const FLUSH_BATCH_MAX = 50;

function takeByteBoundedScreenItems(spooled: readonly SpooledScreenItem[]): {
  count: number;
  items: SpooledScreenItem[];
} {
  const items: SpooledScreenItem[] = [];
  let bytes = 64;
  for (const item of spooled.slice(0, FLUSH_BATCH_MAX)) {
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length > 0 && bytes + size > MAX_SATELLITE_BATCH_BYTES) {
      break;
    }
    if (items.length === 0 && size > MAX_SATELLITE_BATCH_BYTES) {
      const trimmed: SpooledScreenItem = {
        ...item,
        lines: item.lines.slice(0, 50),
      };
      items.push(trimmed);
      return { count: 1, items };
    }
    items.push(item);
    bytes += size;
  }
  return { count: items.length, items };
}

/**
 * Whether the host proved a lone capture can never be kept: too old or ahead of its clock, or refused by a host on this
 * very version. Any other refusal can be a version difference, and deleting on it would lose the capture.
 */
async function isProvenBadCapture(response: Response): Promise<boolean> {
  const parsed = z
    .object({ error: z.string(), version: z.string().optional() })
    .safeParse(await response.json().catch(() => null));
  return (
    response.status === 400 &&
    parsed.success &&
    (parsed.data.error === "invalid_timestamp" ||
      (parsed.data.error === "invalid_payload" &&
        parsed.data.version !== undefined &&
        parsed.data.version === readSatelliteAppVersion()))
  );
}

/**
 * Flushes one immutable pending batch of spooled screen-words items:
 * - Rechecks local enablement before uploading.
 * - Persists `pending-screen-batch.json` (`{ seq, items }`) before sending so crashes or lost responses retry the
 *   identical payload without discarding unsent captures or reusing a seq for different rows.
 * - Splits on 413/400. A lone rejected item is dropped only when `isProvenBadCapture`; otherwise it goes last.
 */
export async function flushScreenSpoolOnce(
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<
  | "disabled"
  | "empty"
  | "flushed"
  | "paused"
  | "reauth_required"
  | "revoked"
  | "transient"
> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (cfg?.collectors.screenWords !== true) {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (cfg.paused === true) {
    return "paused";
  }
  const initialTok = readSatelliteToken(root);
  if (
    !initialTok ||
    (initialTok.origin !== undefined && initialTok.origin !== cfg.origin)
  ) {
    return "reauth_required";
  }
  const expected = { clientId: initialTok.clientId, origin: cfg.origin };
  let pending = readPendingScreenBatch(root);
  if (pending?.origin !== undefined && pending.origin !== cfg.origin) {
    // Drop cross-host pending batch rather than sending another host's queued text.
    clearPendingScreenBatch(root);
    pending = undefined;
  }
  if (!pending) {
    const spooled = readScreenSpool(root, cfg.origin);
    if (spooled.length === 0) {
      return "empty";
    }
    const { count, items } = takeByteBoundedScreenItems(spooled);
    const seq = readNextScreenSeq(root);
    pending = { items, origin: cfg.origin, seq };
    // Reserve `seq` durably BEFORE sending so even if the ack is lost and collection is disabled/purged,
    // re-enabling collection allocates `seq + 1` and never reuses an already-committed sequence.
    advanceScreenSeq(seq, root);
    writePendingScreenBatch(pending, root);
    dropScreenSpoolPrefix(count, root, cfg.origin);
  }
  const wireItems = pending.items.map(({ origin: _origin, ...rest }) => rest);
  const res = await authedSatelliteFetch(
    "/satellite/screen-words",
    {
      body: JSON.stringify({ items: wireItems, seq: pending.seq }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
    { ...opts, collector: "screenWords", expected }
  );
  if (res.state === "disabled") {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (res.state === "paused") {
    return "paused";
  }
  if (res.state !== "ok") {
    return res.state === "missing" ? "reauth_required" : res.state;
  }
  if (res.response.status === 409) {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (res.response.status === 400 || res.response.status === 413) {
    if (pending.items.length > 1) {
      const mid = Math.floor(pending.items.length / 2);
      const firstHalf = pending.items.slice(0, mid);
      const rest = pending.items.slice(mid);
      // Persist the second half back to the spool BEFORE shrinking the pending batch so a crash never drops it.
      writeScreenSpool([...rest, ...readScreenSpool(root, cfg.origin)], root, {
        expectedOrigin: cfg.origin,
      });
      writePendingScreenBatch(
        { items: firstHalf, origin: cfg.origin, seq: pending.seq },
        root
      );
      return "transient";
    }
    const isBad = await isProvenBadCapture(res.response);
    // He may have turned screen words off or paired anew while the refusal was read: never bring purged words back.
    const still = checkPairingIdentity(expected, root, "screenWords");
    if (still === "disabled") {
      purgeScreenSpool(root);
      return "disabled";
    }
    if (still !== "ok") {
      return still === "paused" ? "paused" : "reauth_required";
    }
    if (readPendingScreenBatch(root)?.seq !== pending.seq) {
      return "transient";
    }
    if (!isBad) {
      // Last in the queue, before the pending copy goes: later captures pass, and this one is offered again.
      writeScreenSpool(
        [...readScreenSpool(root, cfg.origin), ...pending.items],
        root,
        { expectedOrigin: cfg.origin }
      );
      clearPendingScreenBatch(root);
      return "transient";
    }
    advanceScreenSeq(pending.seq, root);
    clearPendingScreenBatch(root);
    return "flushed";
  }
  if (!res.response.ok) {
    return "transient";
  }
  // Persist sequence advancement BEFORE clearing the pending batch so a crash between writes never reuses an acked seq.
  advanceScreenSeq(pending.seq, root);
  clearPendingScreenBatch(root);
  return "flushed";
}

/**
 * Spools one captured screen look bound strictly to the pairing `{ clientId, origin }` that supplied
 * `remoteScreenEnabled` and `leftOut` exclusions. Never re-reads a different host's origin.
 */
export function keepSatelliteScreenLook(
  look: Parameters<typeof isScreenLookExcluded>[0],
  leftOut: readonly string[],
  expected: { clientId: string; origin: string },
  {
    now = clock,
    root = SATELLITE_ROOT,
  }: { now?: () => Date; root?: string } = {}
): boolean {
  if (
    checkPairingIdentity(expected, root, "screenWords") !== "ok" ||
    readSatelliteToken(root)?.status !== "ok" ||
    isScreenLookExcluded(look, leftOut)
  ) {
    return false;
  }
  appendScreenSpool(
    {
      app: look.app,
      appName: look.appName,
      at: now().toISOString(),
      lines: look.lines,
      origin: expected.origin,
      title: look.title,
    },
    root
  );
  return true;
}
