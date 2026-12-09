import { randomBytes } from "node:crypto";
import { z } from "zod";
import { clientDataHashOf, verifyAttestation } from "./app-attest";
import { type Dns, isAccountUri } from "./dns";
import {
  type BlockedReason,
  blockedReasonOf,
  DOMAIN,
  isNameShape,
  nearNamesOf,
  randomName,
} from "./names";
import type { Store } from "./store";

// What a Mac asks the relay on `life/signup/1`, one JSON request per stream, answered with one JSON object. The Mac is
// known by its iroh key alone (`macId`, the connection's remote id): nothing it says can stand for another Mac.

const CHALLENGE_MS = 5 * 60_000;
const DAY_MS = 24 * 3_600_000;
/** New names per IP address per day, and in all per week: under Let's Encrypt's 50 new certificates a week. */
const NEW_PER_IP_DAY = 3;
const NEW_PER_WEEK = 40;
/** Requests per Mac per minute: the setup screen checks as he types. */
const ASKS_PER_MINUTE = 60;

/** A Mac's request, read with zod: anything else is refused before any rule runs. */
const REQUEST = z.discriminatedUnion("op", [
  z.object({ op: z.literal("challenge") }),
  z.object({ name: z.string().max(64), op: z.literal("check") }),
  z.object({
    accountUri: z.string().max(200),
    attestation: z.string().max(16_384),
    challenge: z.string().max(64),
    keyId: z.string().max(64),
    name: z.string().max(64).optional(),
    op: z.literal("signup"),
  }),
  z.object({ domain: z.string().max(253), op: z.literal("own-domain") }),
]);

export type Request = z.infer<typeof REQUEST>;
type SignupRequest = Extract<Request, { op: "signup" }>;

const DOMAIN_SHAPE = /^(?=.{4,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

export type NameStatus =
  | { status: "free" }
  | { status: "taken"; suggestions: string[] }
  | { status: "retired" }
  | { reason: BlockedReason; status: "blocked" }
  | { status: "malformed" };

export type Answer =
  | { challenge: string }
  | NameStatus
  | { address: string; name: string }
  | { domain: string }
  | { error: string };

// ponytail: a key's list stays until it is asked again; sweep old keys if the relay's memory ever grows with Macs.
/** Counts of recent events per key within `windowMs`, in memory only (a restart forgets them): `take` is whether one more is allowed now, counting it if so. */
export function limitOf(max: number, windowMs: number) {
  const times = new Map<string, number[]>();
  return {
    take(key: string, now = Date.now()) {
      const recent = (times.get(key) ?? []).filter((t) => now - t < windowMs);
      const allowed = recent.length < max;
      times.set(key, allowed ? [...recent, now] : recent);
      return allowed;
    },
  };
}

export interface SignupDeps {
  appId: string;
  dns: Dns;
  now?: () => Date;
  rootPem?: string;
  store: Store;
}

/** The relay's answers to Macs, with its challenges and limits held for the process's life. */
export function signupDesk(deps: SignupDeps) {
  const { store, dns } = deps;
  const now = () => deps.now?.() ?? new Date();
  const challenges = new Map<string, { at: number; macId: string }>();
  const asks = limitOf(ASKS_PER_MINUTE, 60_000);
  const perIp = limitOf(NEW_PER_IP_DAY, DAY_MS);
  const perWeek = limitOf(NEW_PER_WEEK, 7 * DAY_MS);
  /** Sign-ups and domain moves, one at a time: two asking for one name never both write its CAA record. */
  let writes: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(run: () => Promise<T>): Promise<T> => {
    const next = writes.then(run, run);
    writes = next.catch(() => undefined);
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
    return row.retired_at
      ? { status: "retired" }
      : {
          status: "taken",
          suggestions: nearNamesOf(name)
            .filter((n) => !store.byName(n))
            .slice(0, 3),
        };
  };

  const takeChallenge = (challenge: string, macId: string) => {
    const held = challenges.get(challenge);
    challenges.delete(challenge);
    return (
      !!held && held.macId === macId && now().getTime() - held.at < CHALLENGE_MS
    );
  };

  /** Why this sign-up's proof fails (its challenge, then its attestation), or null when it holds. */
  const refusalOf = (request: SignupRequest, macId: string) => {
    if (!takeChallenge(request.challenge, macId)) {
      return "challenge unknown or expired";
    }
    try {
      verifyAttestation({
        appId: deps.appId,
        attestation: Buffer.from(request.attestation, "base64"),
        clientDataHash: clientDataHashOf(
          Buffer.from(request.challenge, "base64"),
          macId,
          request.accountUri
        ),
        keyId: Buffer.from(request.keyId, "base64"),
        now: now(),
        rootPem: deps.rootPem,
      });
      return null;
    } catch (e) {
      return `attestation refused: ${(e as Error).message}`;
    }
  };

  const addressOf = (name: string) => ({ address: `${name}.${DOMAIN}`, name });

  async function signup(
    request: SignupRequest,
    macId: string,
    ip: string | null
  ): Promise<Answer> {
    const { accountUri, name } = request;
    if (!isAccountUri(accountUri)) {
      return { error: "not a Let's Encrypt account" };
    }
    const held = store.byMac(macId);
    if (held?.retired_at) {
      return { error: "this Mac's address was retired" };
    }
    if (held && held.account_uri === accountUri) {
      store.seen(macId);
      return addressOf(held.name);
    }
    const refused = refusalOf(request, macId);
    if (refused) {
      return { error: refused };
    }
    if (held) {
      // A returning Mac with a new ACME account: same name, its CAA record now names the new account.
      await dns.setCaa(held.name, accountUri);
      store.setAccount(macId, accountUri);
      store.seen(macId);
      return addressOf(held.name);
    }
    if (name && statusOf(name).status !== "free") {
      return { error: "name not free" };
    }
    const at = now().getTime();
    if (!((ip === null || perIp.take(ip, at)) && perWeek.take("all", at))) {
      return { error: "too many new addresses, try later" };
    }
    const picked = name ?? freshName();
    // The record first: a name stored with no CAA would let any Let's Encrypt account have it.
    await dns.setCaa(picked, accountUri);
    store.add(picked, macId, accountUri);
    return addressOf(picked);
  }

  const freshName = () => {
    for (;;) {
      const name = randomName();
      if (!store.byName(name)) {
        return name;
      }
    }
  };

  async function ownDomain(domain: string, macId: string): Promise<Answer> {
    const held = store.byMac(macId);
    if (!held || held.retired_at) {
      return { error: "no address yet" };
    }
    const host = domain.toLowerCase();
    if (!DOMAIN_SHAPE.test(host) || host.endsWith(`.${DOMAIN}`)) {
      return { error: "not a domain" };
    }
    if (!(await dns.txt(`_hostedbyme.${host}`)).includes(macId)) {
      return { error: `TXT _hostedbyme.${host} doesn't hold this Mac's id` };
    }
    // The TXT record is the proof: whichever Mac it names now holds the domain.
    const before = store.macOfHost(null, host);
    if (before && before !== macId) {
      store.setOwnDomain(before, null);
    }
    store.setOwnDomain(macId, host);
    return { domain: host };
  }

  return {
    /** One request from the Mac `macId` (its iroh key), reached from `ip` when it came direct, else null. */
    async answer(
      raw: unknown,
      macId: string,
      ip: string | null
    ): Promise<Answer> {
      if (!asks.take(macId, now().getTime())) {
        return { error: "too many requests" };
      }
      const parsed = REQUEST.safeParse(raw);
      if (!parsed.success) {
        return { error: "malformed request" };
      }
      const request = parsed.data;
      switch (request.op) {
        case "challenge": {
          for (const [key, held] of challenges) {
            if (now().getTime() - held.at >= CHALLENGE_MS) {
              challenges.delete(key);
            }
          }
          const challenge = randomBytes(32).toString("base64");
          challenges.set(challenge, { at: now().getTime(), macId });
          return { challenge };
        }
        case "check":
          return statusOf(request.name);
        case "signup":
          return await oneAtATime(() => signup(request, macId, ip));
        default:
          return await oneAtATime(() => ownDomain(request.domain, macId));
      }
    },
  };
}
