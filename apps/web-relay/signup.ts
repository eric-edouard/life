import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";

import type { NewName } from "./admin";
import { verifyAndroidAttestation } from "./android-attest";
import { clientDataHashOf, verifyAttestation } from "./app-attest";
import type { Dns } from "./dns";
import { CAA_NONE, caaOf, isAccountUri } from "./dns";
import {
  blockedReasonOf,
  DOMAIN,
  isNameShape,
  nearNamesOf,
  randomName,
} from "./names";
import { slotsOf } from "./slots";
import type { Store } from "./store";
import type {
  NameStatus,
  RelayAnswer,
  SignupRequest,
  TransferRequest,
} from "./wire";
import { MacRequest } from "./wire";

// What a Mac asks the relay on `life/signup/1`, one JSON request per stream, answered with one JSON object. The Mac is
// known by its iroh key alone (`macId`, the connection's remote id): nothing it says can stand for another Mac.

/** How long a challenge holds: the phone proves right after pairing, the user may pick a name later that day. */
const CHALLENGE_MS = 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
/**
 * New names in all per week (the owner's ruling on #3019: sign-ups are invite only), each one mailed to him with a kill
 * switch (admin.ts). No limit per IP address: Macs reach the relay through iroh's relay server, so it never sees theirs;
 * the App Attest proof, once per pairing, is the gate.
 */
const NEW_PER_WEEK = 10;
/** Keys a limit keeps before it drops the ones with nothing in their window. */
const LIMIT_KEYS = 10_000;
/** Requests per Mac per minute: the setup screen checks as he types. */
const ASKS_PER_MINUTE = 60;
/** Sign-ups and domain moves waiting their turn: one per Mac, this many in all. */
const MAX_PENDING_WRITES = 32;

/** How long a signed move transfer voucher holds (offline/weekend moves). */
const TRANSFER_TTL_MS = 14 * DAY_MS;
/** Small clock-skew allowance for future-dated `issuedAt` timestamps. */
const TRANSFER_FUTURE_SKEW_MS = 5 * 60_000;
/** DER SPKI prefix for a raw 32-byte Ed25519 public key (RFC 8410). */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const transferPayloadOf = (req: {
  epoch: number;
  fromMacId: string;
  issuedAt: number;
  name: string;
  nonce: string;
}): Buffer =>
  Buffer.from(
    `transfer\n${req.fromMacId}\n${req.name}\n${req.epoch}\n${req.issuedAt}\n${req.nonce}`,
    "utf8"
  );

const isValidTransferSignature = (req: TransferRequest): boolean => {
  try {
    const rawPub = Buffer.from(req.fromMacId, "hex");
    const sig = Buffer.from(req.signature, "base64");
    if (rawPub.length !== 32 || sig.length !== 64) {
      return false;
    }
    const pubKey = createPublicKey({
      format: "der",
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
      type: "spki",
    });
    return verify(null, transferPayloadOf(req), pubKey, sig);
  } catch {
    return false;
  }
};

const isRetiredRow = (row: { retired_at: string | null } | null): boolean =>
  row !== null && row.retired_at !== null && row.retired_at !== "";

const hasRelayText = (value: string | null | undefined): value is string =>
  value !== null && value !== undefined && value !== "";

/**
 * Counts of recent events per key within `windowMs`, in memory only (a restart forgets them): `take` is whether one more
 * is allowed now, counting it if so. Keys are client-chosen (a Mac id is a free key), so at `LIMIT_KEYS` the keys with
 * nothing left in their window are dropped, then the one used least recently: it never holds more, and dropping a key
 * only forgets its count, never refuses it.
 */
export function limitOf(max: number, windowMs: number, maxKeys = LIMIT_KEYS) {
  const times = new Map<string, number[]>();
  return {
    take(key: string, now = Date.now()) {
      // Room is made only for a new key: a key already held keeps its count.
      if (times.size >= maxKeys && !times.has(key)) {
        for (const [k, list] of times) {
          if (list.every((t) => now - t >= windowMs)) {
            times.delete(k);
          }
        }
        for (const k of times.keys()) {
          if (times.size < maxKeys) {
            break;
          }
          times.delete(k);
        }
      }
      const recent = (times.get(key) ?? []).filter((t) => now - t < windowMs);
      const allowed = recent.length < max;
      // Re-inserted, so the Map's order is last use and the first key is the one used least recently.
      times.delete(key);
      times.set(key, allowed ? [...recent, now] : recent);
      return allowed;
    },
  };
}

const DOMAIN_SHAPE = /^(?=.{4,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

export interface SignupDeps {
  androidAppId?: string;
  androidRootsPem?: readonly string[];
  androidSigners?: readonly Uint8Array[];
  appId: string;
  /** Late-bound callback closing every open tunnel to `macId` once a transfer moves its address. */
  closeMac?: (macId: string) => void;
  dns: Dns;
  now?: () => Date;
  /** Told of each new name once it is stored; never awaited, so it can't hold up or fail a sign-up. */
  onNewName?: (name: NewName) => void;
  rootPem?: string;
  /** The relay's own key its challenges are signed with: nothing is kept per challenge, so a restart loses none. */
  secret: Uint8Array;
  store: Store;
}

/** The relay's answers to Macs, with its limits held for the process's life. */
export function signupDesk(deps: SignupDeps) {
  const { store, dns } = deps;
  const now = () => deps.now?.() ?? new Date();
  /** The signature of a challenge made for `macId` at `at` (ms), as 8 bytes of time then an HMAC over both. */
  const signedAt = (macId: string, at: Buffer) =>
    createHmac("sha256", deps.secret).update(at).update(macId).digest();
  const asks = limitOf(ASKS_PER_MINUTE, 60_000);
  /** Sign-ups and domain moves under way, bounded per Mac and in all. */
  const pending = slotsOf(1, MAX_PENDING_WRITES);
  const bounded = async (
    macId: string,
    run: () => Promise<RelayAnswer>
  ): Promise<RelayAnswer> => {
    const slot = pending.take(macId);
    if (!slot) {
      return { error: "too many requests" };
    }
    try {
      return await run();
    } finally {
      slot.release();
    }
  };
  /** Sign-ups one at a time: two asking for one name never both write its CAA record. */
  let writes: Promise<unknown> = Promise.resolve();
  const oneAtATime = (run: () => Promise<RelayAnswer>) => {
    const next = writes.then(run, run);
    writes = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const statusOf = (name: string): NameStatus => {
    if (!isNameShape(name)) {
      return { status: "malformed" };
    }
    const reason = blockedReasonOf(name);
    if (reason) {
      return { reason, status: "blocked" };
    }
    const row = store.byName(name);
    if (!row) {
      return { status: "free" };
    }
    return row.retired_at !== null && row.retired_at !== ""
      ? { status: "retired" }
      : {
          status: "taken",
          suggestions: nearNamesOf(name)
            .filter((n) => !store.byName(n))
            .slice(0, 3),
        };
  };

  /** Whether `challenge` is one this relay made for `macId`, within its day. */
  const isChallengeOf = (challenge: string, macId: string) => {
    const bytes = Buffer.from(challenge, "base64");
    if (bytes.length !== 40) {
      return false;
    }
    const at = bytes.subarray(0, 8);
    return (
      timingSafeEqual(bytes.subarray(8), signedAt(macId, at)) &&
      now().getTime() - Number(at.readBigUInt64BE()) < CHALLENGE_MS
    );
  };

  /** Why this sign-up's proof fails (its challenge, then its attestation), or null when it holds. */
  const refusalOf = (request: SignupRequest, macId: string) => {
    if (!isChallengeOf(request.challenge, macId)) {
      return "challenge unknown or expired";
    }
    const clientDataHash = clientDataHashOf(
      Buffer.from(request.challenge, "base64"),
      macId,
      request.accountUri
    );
    try {
      if ("kind" in request) {
        verifyAndroidAttestation({
          appId: deps.androidAppId,
          chain: request.chain,
          clientDataHash,
          now: now(),
          rootsPem: deps.androidRootsPem,
          signers: deps.androidSigners,
        });
      } else {
        verifyAttestation({
          appId: deps.appId,
          attestation: Buffer.from(request.attestation, "base64"),
          clientDataHash,
          keyId: Buffer.from(request.keyId, "base64"),
          now: now(),
          rootPem: deps.rootPem,
        });
      }
      return null;
    } catch (error) {
      return `attestation refused: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const addressOf = (name: string) => ({ address: `${name}.${DOMAIN}`, name });

  async function signup(
    request: SignupRequest,
    macId: string
  ): Promise<RelayAnswer> {
    const { accountUri, name } = request;
    if (!isAccountUri(accountUri)) {
      return { error: "not a Let's Encrypt account" };
    }
    const held = store.byMac(macId);
    if (isRetiredRow(held)) {
      return { error: "this Mac's address was retired" };
    }
    if (held !== null && held.account_uri === accountUri) {
      return addressOf(held.name);
    }
    if (held === null && store.isSignupsPaused()) {
      return { error: "signups paused" };
    }
    const refused = refusalOf(request, macId);
    if (hasRelayText(refused)) {
      return { error: refused };
    }
    if (held !== null) {
      // A returning Mac with a new ACME account: same name, its CAA record now names the new account.
      await dns.setNameRecords(held.name, caaOf(accountUri));
      const alias = store.aliasOf(macId);
      if (hasRelayText(alias)) {
        await dns.setNameRecords(alias, caaOf(accountUri));
      }
      const current = store.byMac(macId);
      if (isRetiredRow(current)) {
        await Promise.all(
          store
            .retire(held.name)
            .map((label) => dns.setNameRecords(label, CAA_NONE))
        );
        return { error: "address retired" };
      }
      store.setAccount(macId, accountUri);
      return addressOf(held.name);
    }
    return await allocate(macId, accountUri, name, false);
  }

  async function aliasFor(
    macId: string,
    original: string,
    name: string
  ): Promise<RelayAnswer> {
    const held = store.byMac(macId);
    if (
      held === null ||
      (held.retired_at !== null && held.retired_at !== "") ||
      held.name !== original ||
      !/^[a-z2-7]{10}$/.test(original)
    ) {
      return { error: "no eligible address" };
    }
    const alias = store.aliasOf(macId);
    if (hasRelayText(alias)) {
      return alias === name ? addressOf(name) : { error: "already changed" };
    }
    if (store.isSignupsPaused()) {
      return { error: "signups paused" };
    }
    return await allocate(macId, held.account_uri, name, true);
  }

  async function allocate(
    macId: string,
    accountUri: string,
    name: string | undefined,
    isAlias: boolean
  ): Promise<RelayAnswer> {
    if (name !== undefined && statusOf(name).status !== "free") {
      return { error: "name not free" };
    }
    const at = now();
    const since = new Date(at.getTime() - 7 * DAY_MS).toISOString();
    const count = store.countCreatedSince(since);
    if (count >= NEW_PER_WEEK) {
      return { error: "too many new addresses, try later" };
    }
    const picked = name ?? freshName();
    // The record first: a name stored with no CAA would let any Let's Encrypt account have it.
    await dns.setNameRecords(picked, caaOf(accountUri));
    if (isAlias) {
      const heldAgain = store.byMac(macId);
      if (isRetiredRow(heldAgain) || store.isSignupsPaused()) {
        await dns.setNameRecords(picked, CAA_NONE);
        return { error: "address retired or signups paused" };
      }
      store.addAlias(picked, macId, at.toISOString());
    } else {
      store.add(picked, macId, accountUri, at.toISOString());
    }
    deps.onNewName?.({
      at,
      cap: NEW_PER_WEEK,
      count: count + 1,
      macId,
      name: picked,
    });
    return addressOf(picked);
  }

  const freshName = () => {
    for (;;) {
      const name = randomName();
      if (!(store.byName(name) || blockedReasonOf(name))) {
        return name;
      }
    }
  };

  async function ownDomain(
    domain: string,
    macId: string
  ): Promise<RelayAnswer> {
    const held = store.byMac(macId);
    if (held === null || (held.retired_at !== null && held.retired_at !== "")) {
      return { error: "no address yet" };
    }
    const host = domain.toLowerCase();
    if (
      !DOMAIN_SHAPE.test(host) ||
      host === DOMAIN ||
      host.endsWith(`.${DOMAIN}`)
    ) {
      return { error: "not a domain" };
    }
    if (!(await dns.txt(`_hostedbyme.${host}`)).includes(macId)) {
      return { error: `TXT _hostedbyme.${host} doesn't hold this Mac's id` };
    }
    // The TXT record is the proof: whichever Mac it names now holds the domain. Only the lookup waits, outside the
    // sign-ups' turn; the store's writes below are synchronous.
    const before = store.macOfHost(null, host);
    if (hasRelayText(before) && before !== macId) {
      store.setOwnDomain(before, null);
    }
    store.setOwnDomain(macId, host);
    return { domain: host };
  }

  async function transfer(
    request: TransferRequest,
    newMacId: string
  ): Promise<RelayAnswer> {
    if (!isAccountUri(request.accountUri)) {
      return { error: "not a Let's Encrypt account" };
    }
    const existing = store.byName(request.name);
    // Idempotent retry: already transferred to this Mac under the same ACME account.
    if (
      existing !== undefined &&
      !isRetiredRow(existing) &&
      existing.mac_id === newMacId &&
      existing.account_uri === request.accountUri
    ) {
      return { ...addressOf(request.name), epoch: existing.transfer_epoch };
    }
    if (!isValidTransferSignature(request)) {
      return { error: "invalid transfer signature" };
    }
    const nowMs = now().getTime();
    if (
      nowMs - request.issuedAt > TRANSFER_TTL_MS ||
      request.issuedAt - nowMs > TRANSFER_FUTURE_SKEW_MS
    ) {
      return { error: "transfer voucher expired" };
    }
    if (existing === undefined || existing.mac_id !== request.fromMacId) {
      return { error: "no transferable address" };
    }
    if (isRetiredRow(existing)) {
      return { error: "address retired" };
    }
    if (existing.transfer_epoch !== request.epoch) {
      return { error: "transfer cancelled or superseded" };
    }
    if (store.hasTransferNonce(request.nonce, nowMs)) {
      return { error: "transfer voucher already used" };
    }
    // Update CAA records for primary name and alias (if any) before committing ownership.
    await dns.setNameRecords(existing.name, caaOf(request.accountUri));
    const alias = store.aliasOf(request.fromMacId);
    if (hasRelayText(alias)) {
      await dns.setNameRecords(alias, caaOf(request.accountUri));
    }
    // Re-check active (not retired) and commit names + aliases + replay nonce in one SQLite transaction.
    const outcome = store.transferName({
      accountUri: request.accountUri,
      expectedEpoch: request.epoch,
      fromMacId: request.fromMacId,
      name: request.name,
      newMacId,
      nonce: request.nonce,
      nonceExpiresAt: request.issuedAt + TRANSFER_TTL_MS,
      nowMs,
    });
    if (outcome === "retired") {
      await Promise.all(
        store
          .retire(existing.name)
          .map((label) => dns.setNameRecords(label, CAA_NONE))
      );
      return { error: "address retired" };
    }
    if (outcome === "epoch_mismatch") {
      return { error: "transfer cancelled or superseded" };
    }
    if (outcome === "replayed") {
      return { error: "transfer voucher already used" };
    }
    if (outcome === "not_found") {
      return { error: "no transferable address" };
    }
    if (request.fromMacId !== newMacId) {
      deps.closeMac?.(request.fromMacId);
    }
    return { ...addressOf(request.name), epoch: request.epoch + 1 };
  }

  function transferCancel(macId: string): RelayAnswer {
    const epoch = store.bumpTransferEpoch(macId);
    if (epoch === null) {
      return { error: "no address yet" };
    }
    return { epoch };
  }

  return {
    /** One request from the Mac `macId`, its iroh key. */
    async answer(raw: unknown, macId: string): Promise<RelayAnswer> {
      if (!asks.take(macId, now().getTime())) {
        return { error: "too many requests" };
      }
      const parsed = MacRequest.safeParse(raw);
      if (!parsed.success) {
        return { error: "malformed request" };
      }
      const request = parsed.data;
      switch (request.op) {
        case "challenge": {
          const at = Buffer.alloc(8);
          at.writeBigUInt64BE(BigInt(now().getTime()));
          return {
            challenge: Buffer.concat([at, signedAt(macId, at)]).toString(
              "base64"
            ),
          };
        }
        case "check": {
          return statusOf(request.name);
        }
        case "alias": {
          return await bounded(macId, () =>
            oneAtATime(() => aliasFor(macId, request.original, request.name))
          );
        }
        case "signup": {
          return await bounded(macId, () =>
            oneAtATime(() => signup(request, macId))
          );
        }
        case "transfer": {
          return await bounded(macId, () =>
            oneAtATime(() => transfer(request, macId))
          );
        }
        case "transfer-cancel": {
          return await bounded(macId, () =>
            oneAtATime(() => Promise.resolve(transferCancel(macId)))
          );
        }
        case "own-domain": {
          return await bounded(macId, () => ownDomain(request.domain, macId));
        }
        default: {
          const unexpected: never = request;
          throw new Error(`Unexpected request: ${JSON.stringify(unexpected)}`);
        }
      }
    },
  };
}
