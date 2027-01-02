import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";
import { AddressLabel } from "@life/web-relay/wire";
import { z } from "zod";

import { activeConnectedLifeNames } from "../../agent-service-reads/peer-reads";
import { clock, HOUR } from "../../core/clock";
import {
  LiveVoiceKeys,
  readLiveVoiceKeys,
  writeLiveVoiceKeys,
} from "../../core/live-voice-providers";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR } from "../../core/paths";
import { syncPiOpenRouterAuth } from "../../core/pi-login";
import { PLUGIN_SECRET_KEY_PATTERN, PluginId } from "../../core/plugin-id";
import type { exec } from "../../core/proc";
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
} from "../connector/oauth-handoff";
import { hasPairedPhone, readAppPairingIds } from "../connector/oauth-store";
import { readOnePasswordConnection } from "../site-sign-in/one-password-vault";
import { makeMoveStaging } from "./move-lease";
import type { HandoffPart } from "./move-receipt";
import { MoveUsed } from "./move-receipt";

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
  fromMacId: z.string().regex(/^[0-9a-f]{64}$/),
  originalAddress: z.string().optional(),
  pick: z.string().optional(),
  signature: z.string().min(1).max(128),
});
export type RelayTransferVoucher = z.infer<typeof RelayTransferVoucher>;

export const MoveHandoffPayload = z.object({
  liveVoiceKeys: LiveVoiceKeys.optional(),
  oauth: MoveOAuthHandoff.optional(),
  openRouterKey: z.string().min(1).optional(),
  relayTransfer: RelayTransferVoucher.optional(),
  /** What the old computer used that this payload can't carry (`move-receipt.ts`); none from an older Life. */
  used: MoveUsed.optional(),
  version: z.literal(1),
});
export type MoveHandoffPayload = z.infer<typeof MoveHandoffPayload>;

export interface ApplyHandoffResult {
  /** The parts that were carried and couldn't be applied: one never keeps the others back. */
  failed: HandoffPart[];
  oauthClientsMerged: number;
  oauthRefreshMerged: number;
  openRouterKeyRestored: boolean;
  relayTransferStaged: boolean;
}

export const relayAddressOf = (voucher: RelayTransferVoucher): string =>
  `${voucher.name}${RELAY_DOMAIN_SUFFIX}`;

/** The parts `payload` carries. */
export const handoffPartsOf = (payload: MoveHandoffPayload): HandoffPart[] => [
  ...(payload.relayTransfer === undefined ? [] : ["address" as const]),
  ...(payload.oauth === undefined ? [] : ["apps" as const]),
  ...(payload.liveVoiceKeys === undefined ? [] : ["liveVoice" as const]),
  ...(payload.openRouterKey === undefined ? [] : ["openrouter" as const]),
];

/** The web address this computer has, and whether one that moved is still on its way. */
export function readHeldAddress(stateDir = LIFE_STATE_DIR) {
  const web = readJsonObject(
    join(
      statePathOf(stateDir, SECRET_DIRS.webAddress, "web-address"),
      "state.json"
    )
  );
  return {
    address: typeof web.address === "string" ? web.address : undefined,
    isWaiting: web.pendingTransfer !== undefined,
  };
}

/** The apps paired with this computer but for his phone, each by its pairing. */
export const readPairedAppIds = (stateDir = LIFE_STATE_DIR): string[] =>
  readAppPairingIds(
    clock().getTime(),
    statePathOf(stateDir, SECRETS.oauth, "oauth/state.json")
  );

/** What a computer is signed in to that no backup or handoff brings, as plain facts. */
export function readMoveUsed(
  stateDir = LIFE_STATE_DIR,
  now = clock().getTime()
): MoveUsed {
  const pluginsDir = statePathOf(
    stateDir,
    SECRET_DIRS.pluginSecrets,
    "plugin-secrets"
  );
  return {
    connectedLives:
      activeConnectedLifeNames(
        statePathOf(stateDir, SECRET_DIRS.peers, "peers")
      ).length > 0,
    onePassword:
      readOnePasswordConnection(
        statePathOf(stateDir, SECRETS.onePassword, "1password.json")
      ) !== undefined,
    phone: hasPairedPhone(
      now,
      statePathOf(stateDir, SECRETS.oauth, "oauth/state.json")
    ),
    plugins: existsSync(pluginsDir)
      ? readdirSync(pluginsDir)
          .filter((file) => file.endsWith(".json"))
          .map((file) => file.slice(0, -".json".length))
          .filter((id) => PluginId.safeParse(id).success)
          .flatMap((id) =>
            Object.entries(readJsonObject(join(pluginsDir, `${id}.json`)))
              .filter(
                ([key, value]) =>
                  PLUGIN_SECRET_KEY_PATTERN.test(key) &&
                  typeof value === "string" &&
                  value.trim() !== ""
              )
              .map(([key]) => `${id}/${key}`)
          )
          .toSorted()
      : [],
  };
}

const statePathOf = (stateDir: string, livePath: string, fallback: string) =>
  join(stateDir, pathInside(LIFE_STATE_DIR, livePath) ?? fallback);

const liveVoiceKeysIn = (stateDir: string) =>
  statePathOf(stateDir, SECRETS.liveVoiceKeys, "live-voice-keys.json");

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
    fromMacId: signed.macId,
    ...(typeof webState.originalAddress === "string"
      ? { originalAddress: webState.originalAddress }
      : {}),
    ...(typeof webState.pick === "string" ? { pick: webState.pick } : {}),
    signature: signed.signature,
  };
}

/** His live voice keys; none when the file can't be read, which never stops a move. */
function readCarriedLiveVoiceKeys(stateDir: string): LiveVoiceKeys | undefined {
  try {
    const keys = readLiveVoiceKeys(liveVoiceKeysIn(stateDir));
    return Object.keys(keys).length > 0 ? keys : undefined;
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.handoff.live-voice" });
    return undefined;
  }
}

/**
 * Collects the move-only handoff payload from the outgoing host: signed relay transfer voucher, authorized non-phone
 * OAuth grants, the live voice keys and the dedicated Life OpenRouter key, each only when there is one.
 */
export function collectMoveHandoff({
  now = clock().getTime(),
  stateDir = LIFE_STATE_DIR,
}: {
  now?: number;
  stateDir?: string;
} = {}): MoveHandoffPayload {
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
  const liveVoiceKeys = readCarriedLiveVoiceKeys(stateDir);

  return {
    ...(liveVoiceKeys !== undefined ? { liveVoiceKeys } : {}),
    ...(hasOAuth ? { oauth } : {}),
    ...(openRouterKey !== undefined ? { openRouterKey } : {}),
    ...(relayTransfer !== undefined ? { relayTransfer } : {}),
    used: readMoveUsed(stateDir, now),
    version: 1,
  };
}

/** Stages `payload` in a private folder of Life's own, snapshots it into restic, and removes the temp dir in `finally`. */
export async function snapshotMoveHandoff({
  env,
  machineDir,
  payload,
  resticBin,
  runExec,
}: {
  env: Record<string, string | undefined>;
  machineDir?: string;
  payload: MoveHandoffPayload;
  resticBin: string;
  runExec: typeof exec;
}): Promise<string> {
  const staging = makeMoveStaging("handoff", machineDir);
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

/** What the backup's handoff turned out to be: `none`, the old computer never prepared; `unreadable`, it is there and can't be read. */
export type ReadHandoff =
  | { payload: MoveHandoffPayload; state: "read" }
  | { state: "none" | "unreadable" };

const UNREADABLE = { state: "unreadable" } as const;

/** Reads the latest encrypted `move-handoff` snapshot from restic. */
export async function unpackMoveHandoffFromRepo({
  env,
  machineDir,
  resticBin,
  runExec,
}: {
  env: Record<string, string | undefined>;
  machineDir?: string;
  resticBin: string;
  runExec: typeof exec;
}): Promise<ReadHandoff> {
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
    return UNREADABLE;
  }
  let snapshots: { id: string; time: string }[];
  try {
    snapshots = HandoffSnapshotList.parse(JSON.parse(listed.stdout));
  } catch {
    return UNREADABLE;
  }
  snapshots.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const latest = snapshots[0];
  if (!latest) {
    return { state: "none" };
  }
  const targetDir = makeMoveStaging("handoff-unpack", machineDir);
  try {
    chmodSync(targetDir, 0o700);
    const out = await runExec(
      [resticBin, "restore", latest.id, "--target", targetDir],
      { env, timeout: HOUR }
    );
    if (out.code !== 0) {
      return UNREADABLE;
    }
    const file = findHandoffFile(targetDir);
    if (file === undefined) {
      return UNREADABLE;
    }
    const parsed = MoveHandoffPayload.safeParse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    return parsed.success
      ? { payload: parsed.data, state: "read" }
      : UNREADABLE;
  } catch {
    return UNREADABLE;
  } finally {
    rmSync(targetDir, { force: true, recursive: true });
  }
}

function restoreOpenRouterKey(
  key: string,
  stateDir: string,
  syncPi: boolean
): void {
  const path = statePathOf(stateDir, SECRETS.signInKeys, "sign-in-keys.json");
  writePrivate(
    path,
    JSON.stringify({ ...readJsonObject(path), OPENROUTER_API_KEY: key })
  );
  if (!syncPi) {
    return;
  }
  try {
    syncPiOpenRouterAuth(undefined, key);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.handoff.pi-sync" });
  }
}

/** Whether the address is now waiting to be claimed: not on the computer it came from. */
function stageRelayTransfer(
  voucher: RelayTransferVoucher,
  stateDir: string
): boolean {
  const path = join(
    statePathOf(stateDir, SECRET_DIRS.webAddress, "web-address"),
    "state.json"
  );
  const keyPath = statePathOf(stateDir, SECRETS.macLinkKey, "mac-link.key");
  if (signWithMacLinkKey("check", keyPath)?.macId === voucher.fromMacId) {
    return false;
  }
  writePrivate(
    path,
    JSON.stringify(
      { ...readJsonObject(path), pendingTransfer: voucher },
      null,
      2
    )
  );
  return true;
}

/**
 * Applies a restored move-only handoff payload onto the destination host's state directory, each part on its own:
 * - Merges authorized non-phone OAuth clients + live refresh hashes (preserving destination signing key & phone trust).
 * - Restores the live voice keys, over any of the same provider here.
 * - Restores `OPENROUTER_API_KEY` with private `0600` permissions (and syncs Pi auth on live installs).
 * - Stages `pendingTransfer` in `web-address/state.json` whenever this host differs from the voucher's source Mac
 *   (including move-back onto a host that already holds a previous `address`).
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
  const result: ApplyHandoffResult = {
    failed: [],
    oauthClientsMerged: 0,
    oauthRefreshMerged: 0,
    openRouterKeyRestored: false,
    relayTransferStaged: false,
  };
  const apply = (part: HandoffPart, run: () => void) => {
    try {
      run();
    } catch (error) {
      log("run.error", { ...errorOf(error), step: `move.handoff.${part}` });
      result.failed.push(part);
    }
  };
  const { liveVoiceKeys, oauth, openRouterKey, relayTransfer } = payload;
  if (oauth !== undefined) {
    apply("apps", () => {
      const merged = mergeMoveOAuthHandoff(
        oauth,
        now,
        statePathOf(stateDir, SECRETS.oauth, "oauth/state.json")
      );
      result.oauthClientsMerged = merged.clientsMerged;
      result.oauthRefreshMerged = merged.refreshMerged;
    });
  }
  if (liveVoiceKeys !== undefined) {
    apply("liveVoice", () => {
      const path = liveVoiceKeysIn(stateDir);
      writeLiveVoiceKeys(
        { ...readLiveVoiceKeys(path), ...liveVoiceKeys },
        path
      );
    });
  }
  const key = openRouterKey?.trim() ?? "";
  if (key.length > 0) {
    apply("openrouter", () => {
      restoreOpenRouterKey(key, stateDir, syncPi);
      result.openRouterKeyRestored = true;
    });
  }
  if (relayTransfer !== undefined) {
    apply("address", () => {
      result.relayTransferStaged = stageRelayTransfer(relayTransfer, stateDir);
    });
  }
  return result;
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
