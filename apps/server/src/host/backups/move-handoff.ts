import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";
import { AddressLabel } from "@life/web-relay/wire";
import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR } from "../../core/paths";
import { syncPiOpenRouterAuth } from "../../core/pi-login";
import { exec } from "../../core/proc";
import {
  interpretResticBackup,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_COMPLETE_TAG,
  resticCompleteTagArgs,
} from "../../core/restic";
import {
  readOpenRouterKey,
  SECRET_DIRS,
  SECRETS,
  writePrivate,
} from "../../core/secret";
import { askWebRelay, signWithMacLinkKey } from "../connector/mac-link";
import {
  exportMoveOAuthHandoff,
  mergeMoveOAuthHandoff,
  MoveOAuthHandoff,
} from "../connector/oauth-store";

// Move-only encrypted handoff payload: staged ONLY by `prepareMove()` into an encrypted restic
// `move-handoff` snapshot (in a temporary 0700 directory removed in `finally`), and read back ONLY
// by `restoreFromMove()`. Strictly separate from `export.ts` (`bun life export` emits zero secrets).

const HANDOFF_HOST = "move-handoff";
const HANDOFF_TAG = "move-handoff";
const HANDOFF_FILE = "handoff.json";
const RELAY_DOMAIN_SUFFIX = ".hostedbyme.app";

export const RelayTransferVoucher = z.object({
  domain: z.string().optional(),
  domainSince: z.string().optional(),
  epoch: z.number().int().min(0),
  isRandomPick: z.boolean().optional(),
  issuedAt: z.number().int().min(0),
  name: AddressLabel,
  nonce: z.string().min(16).max(64),
  oldMacId: z.string().regex(/^[0-9a-f]{64}$/),
  originalAddress: z.string().optional(),
  pick: z.string().optional(),
  signature: z.string().min(1).max(128),
});
export type RelayTransferVoucher = z.infer<typeof RelayTransferVoucher>;

export const MoveHandoffPayload = z.object({
  oauth: MoveOAuthHandoff.optional(),
  openRouterKey: z.string().min(1).optional(),
  relayTransfer: RelayTransferVoucher.optional(),
  version: z.literal(1),
});
export type MoveHandoffPayload = z.infer<typeof MoveHandoffPayload>;

export interface ApplyHandoffResult {
  oauthClientsMerged: number;
  oauthRefreshMerged: number;
  openRouterKeyRestored: boolean;
  relayTransferStaged: boolean;
}

const statePathOf = (stateDir: string, livePath: string, fallback: string) =>
  join(stateDir, pathInside(LIFE_STATE_DIR, livePath) ?? fallback);

const readJsonObject = (path: string): Record<string, unknown> => {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed = z
      .record(z.string(), z.unknown())
      .safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
};

function buildRelayTransferVoucher(
  stateDir: string,
  nowMs: number
): RelayTransferVoucher | undefined {
  const webStatePath = join(
    statePathOf(stateDir, SECRET_DIRS.webAddress, "web-address"),
    "state.json"
  );
  const webState = readJsonObject(webStatePath);
  const address =
    typeof webState.address === "string" ? webState.address : undefined;
  if (address === undefined || !address.endsWith(RELAY_DOMAIN_SUFFIX)) {
    return undefined;
  }
  const label = address.slice(0, -RELAY_DOMAIN_SUFFIX.length);
  if (!AddressLabel.safeParse(label).success) {
    return undefined;
  }
  const epoch =
    typeof webState.transferEpoch === "number" &&
    Number.isInteger(webState.transferEpoch) &&
    webState.transferEpoch >= 0
      ? webState.transferEpoch
      : 0;
  const nonce = randomBytes(16).toString("hex");
  const keyPath = statePathOf(stateDir, SECRETS.macLinkKey, "mac-link.key");
  const signed = signWithMacLinkKey(
    (macId) => `transfer\n${macId}\n${label}\n${epoch}\n${nowMs}\n${nonce}`,
    keyPath
  );
  if (signed === null) {
    return undefined;
  }
  return {
    ...(typeof webState.domain === "string" ? { domain: webState.domain } : {}),
    ...(typeof webState.domainSince === "string"
      ? { domainSince: webState.domainSince }
      : {}),
    epoch,
    ...(typeof webState.isRandomPick === "boolean"
      ? { isRandomPick: webState.isRandomPick }
      : {}),
    issuedAt: nowMs,
    name: label,
    nonce,
    oldMacId: signed.macId,
    ...(typeof webState.originalAddress === "string"
      ? { originalAddress: webState.originalAddress }
      : {}),
    ...(typeof webState.pick === "string" ? { pick: webState.pick } : {}),
    signature: signed.signature,
  };
}

/**
 * Collects the move-only handoff payload from the outgoing host:
 * signed relay transfer voucher, authorized non-phone OAuth grants, and dedicated Life OpenRouter key.
 * Returns `null` when none of the three are present.
 */
export function collectMoveHandoff({
  now = clock().getTime(),
  stateDir = LIFE_STATE_DIR,
}: {
  now?: number;
  stateDir?: string;
} = {}): MoveHandoffPayload | null {
  const relayTransfer = buildRelayTransferVoucher(stateDir, now);
  const oauthPath = statePathOf(stateDir, SECRETS.oauth, "oauth/state.json");
  const oauth = exportMoveOAuthHandoff(now, oauthPath);
  const hasOAuth =
    Object.keys(oauth.clients).length > 0 ||
    Object.keys(oauth.refresh).length > 0;
  const signInKeysPath = statePathOf(
    stateDir,
    SECRETS.signInKeys,
    "sign-in-keys.json"
  );
  const rawKeys = readJsonObject(signInKeysPath);
  const stringKeys: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(rawKeys).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
  const openRouterKey =
    stateDir === LIFE_STATE_DIR
      ? readOpenRouterKey()
      : readOpenRouterKey(stringKeys, {});

  if (relayTransfer === undefined && !hasOAuth && openRouterKey === undefined) {
    return null;
  }
  return {
    ...(hasOAuth ? { oauth } : {}),
    ...(openRouterKey !== undefined ? { openRouterKey } : {}),
    ...(relayTransfer !== undefined ? { relayTransfer } : {}),
    version: 1,
  };
}

/** Stages `payload` in a private temporary directory, snapshots it into restic, and removes the temp dir in `finally`. */
export async function snapshotMoveHandoff({
  env,
  payload,
  resticBin,
  runExec,
}: {
  env: Record<string, string | undefined>;
  payload: MoveHandoffPayload;
  resticBin: string;
  runExec: typeof exec;
}): Promise<string> {
  const staging = mkdtempSync(join(tmpdir(), "life-move-handoff-"));
  try {
    chmodSync(staging, 0o700);
    writePrivate(
      join(staging, HANDOFF_FILE),
      `${JSON.stringify(payload, null, 2)}\n`
    );
    const backed = await runExec(
      [
        resticBin,
        "backup",
        "--json",
        "--quiet",
        "--tag",
        HANDOFF_TAG,
        "--host",
        HANDOFF_HOST,
        "--ignore-inode",
        "--ignore-ctime",
        staging,
      ],
      { env, timeout: HOUR }
    );
    const outcome = interpretResticBackup(backed.code, backed.stderr);
    const parsed = outcome.complete
      ? parseResticSummary(backed.stdout)
      : undefined;
    if (!outcome.complete || !parsed) {
      throw new Error(
        outcome.error ?? "restic backup: missing move-handoff snapshot summary"
      );
    }
    const tagged = await runExec(
      [resticBin, ...resticCompleteTagArgs(parsed.snapshot_id), "--json"],
      { env, timeout: HOUR }
    );
    if (tagged.code !== 0) {
      throw new Error(
        `restic tag move-handoff failed: ${tagged.stderr.trim().slice(-300)}`
      );
    }
    return parseResticTaggedSnapshotId(tagged.stdout, parsed.snapshot_id);
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

function findHandoffFile(dir: string): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name === HANDOFF_FILE) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findHandoffFile(full);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  return undefined;
}

const HandoffSnapshotList = z.array(
  z.object({ id: z.string(), time: z.string() })
);

/** Reads the latest encrypted `move-handoff` snapshot from restic, or `null` if absent. */
export async function unpackMoveHandoffFromRepo({
  env,
  resticBin,
  runExec,
}: {
  env: Record<string, string | undefined>;
  resticBin: string;
  runExec: typeof exec;
}): Promise<MoveHandoffPayload | null> {
  const listed = await runExec(
    [
      resticBin,
      "snapshots",
      "--json",
      "--host",
      HANDOFF_HOST,
      "--tag",
      `${HANDOFF_TAG},${RESTIC_COMPLETE_TAG}`,
    ],
    { env, timeout: HOUR }
  );
  if (listed.code !== 0) {
    return null;
  }
  let snapshots: { id: string; time: string }[];
  try {
    const parsed = HandoffSnapshotList.safeParse(JSON.parse(listed.stdout));
    snapshots = parsed.success ? parsed.data : [];
  } catch {
    return null;
  }
  snapshots.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const latest = snapshots[0];
  if (!latest) {
    return null;
  }
  const targetDir = mkdtempSync(join(tmpdir(), "life-move-handoff-unpack-"));
  try {
    chmodSync(targetDir, 0o700);
    const out = await runExec(
      [resticBin, "restore", latest.id, "--target", targetDir],
      { env, timeout: HOUR }
    );
    if (out.code !== 0) {
      return null;
    }
    const file = findHandoffFile(targetDir);
    if (file === undefined) {
      return null;
    }
    const parsed = MoveHandoffPayload.safeParse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    rmSync(targetDir, { force: true, recursive: true });
  }
}

/**
 * Applies a restored move-only handoff payload onto the destination host's state directory:
 * - Merges authorized non-phone OAuth clients + live refresh hashes (preserving destination signing key & phone trust).
 * - Restores `OPENROUTER_API_KEY` with private `0600` permissions (and syncs Pi auth on live installs).
 * - Stages `pendingTransfer` in `web-address/state.json` when this host does not already hold an address.
 */
export function applyMoveHandoff(
  payload: MoveHandoffPayload,
  {
    now = clock().getTime(),
    stateDir = LIFE_STATE_DIR,
    syncPi = stateDir === LIFE_STATE_DIR,
  }: {
    now?: number;
    stateDir?: string;
    syncPi?: boolean;
  } = {}
): ApplyHandoffResult {
  let oauthClientsMerged = 0;
  let oauthRefreshMerged = 0;
  if (payload.oauth !== undefined) {
    const oauthPath = statePathOf(stateDir, SECRETS.oauth, "oauth/state.json");
    const merged = mergeMoveOAuthHandoff(payload.oauth, now, oauthPath);
    oauthClientsMerged = merged.clientsMerged;
    oauthRefreshMerged = merged.refreshMerged;
  }

  let openRouterKeyRestored = false;
  if (
    typeof payload.openRouterKey === "string" &&
    payload.openRouterKey.trim().length > 0
  ) {
    const key = payload.openRouterKey.trim();
    const signInKeysPath = statePathOf(
      stateDir,
      SECRETS.signInKeys,
      "sign-in-keys.json"
    );
    const existing = readJsonObject(signInKeysPath);
    writePrivate(
      signInKeysPath,
      JSON.stringify({ ...existing, OPENROUTER_API_KEY: key })
    );
    if (syncPi) {
      try {
        syncPiOpenRouterAuth(undefined, key);
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "move.handoff.pi-sync" });
      }
    }
    openRouterKeyRestored = true;
  }

  let relayTransferStaged = false;
  if (payload.relayTransfer !== undefined) {
    const webStatePath = join(
      statePathOf(stateDir, SECRET_DIRS.webAddress, "web-address"),
      "state.json"
    );
    const current = readJsonObject(webStatePath);
    const existingAddress =
      typeof current.address === "string" && current.address.length > 0;
    const keyPath = statePathOf(stateDir, SECRETS.macLinkKey, "mac-link.key");
    const localMacId = signWithMacLinkKey("check", keyPath)?.macId;
    if (!existingAddress && localMacId !== payload.relayTransfer.oldMacId) {
      writePrivate(
        webStatePath,
        JSON.stringify(
          { ...current, pendingTransfer: payload.relayTransfer },
          null,
          2
        )
      );
      relayTransferStaged = true;
    }
  }

  return {
    oauthClientsMerged,
    oauthRefreshMerged,
    openRouterKeyRestored,
    relayTransferStaged,
  };
}

/**
 * Best-effort `transfer-cancel` on `resumeMove()`: increments `transfer_epoch` on the relay and persists
 * the returned `epoch` in `web-address/state.json` so earlier move vouchers are invalidated.
 */
export async function cancelRelayTransferBestEffort({
  askRelay = askWebRelay,
  stateDir = LIFE_STATE_DIR,
}: {
  askRelay?: (request: MacRequest) => Promise<RelayAnswer>;
  stateDir?: string;
} = {}): Promise<number | undefined> {
  const webStatePath = join(
    statePathOf(stateDir, SECRET_DIRS.webAddress, "web-address"),
    "state.json"
  );
  const current = readJsonObject(webStatePath);
  if (typeof current.address !== "string" || current.address.length === 0) {
    return undefined;
  }
  try {
    const answer = await askRelay({ op: "transfer-cancel" });
    if ("epoch" in answer && typeof answer.epoch === "number") {
      writePrivate(
        webStatePath,
        JSON.stringify({ ...current, transferEpoch: answer.epoch }, null, 2)
      );
      return answer.epoch;
    }
  } catch (error) {
    log("run.error", {
      ...errorOf(error),
      step: "move.resume.transfer-cancel",
    });
  }
  return undefined;
}
