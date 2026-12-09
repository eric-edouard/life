import { resolveTxt } from "node:dns/promises";
import { DOMAIN } from "./names";

// The relay's DNS: one CAA record per name, so only the Mac's own ACME account can get a certificate for it, over
// HTTP-01 (RFC 8657); and the TXT record that proves a user's own domain. The Porkbun key lives on the relay's machine
// only (a Fly secret), never on a Mac.

export interface Dns {
  /** Writes `name`'s one CAA record: `caaOf` an account, or `CAA_NONE` for a retired name. */
  setCaa: (name: string, record: string) => Promise<void>;
  txt: (host: string) => Promise<string[]>;
}

/** The CAA record a name gets: Let's Encrypt, the Mac's account, HTTP-01 only. */
export const caaOf = (accountUri: string) =>
  `0 issue "letsencrypt.org; accounturi=${accountUri}; validationmethods=http-01"`;

/** A retired name's record: no CA may issue for it, so it never falls back to the zone's. */
export const CAA_NONE = '0 issue ";"';

/** A Let's Encrypt account URL, the only kind a CAA record is written for: no quote or `;` can reach the record. */
const ACCOUNT_URI =
  /^https:\/\/acme-(?:staging-)?v02\.api\.letsencrypt\.org\/acme\/acct\/\d{1,20}$/;

export const isAccountUri = (uri: string) => ACCOUNT_URI.test(uri);

const PORKBUN = "https://api.porkbun.com/api/json/v3/dns";

/** Porkbun's DNS API v3 for `DOMAIN`, with the relay's key pair. */
export function porkbunDns(apikey: string, secretapikey: string): Dns {
  const call = async (path: string, body: Record<string, string> = {}) => {
    const answer = await fetch(`${PORKBUN}/${path}`, {
      body: JSON.stringify({ apikey, secretapikey, ...body }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    const json = (await answer.json().catch(() => ({}))) as {
      id?: number | string;
      records?: { content?: string; id: number | string }[];
      status?: string;
    };
    if (json.status !== "SUCCESS") {
      throw new Error(`Porkbun ${path.split("/")[0]}: ${answer.status}`);
    }
    return json;
  };
  return {
    // The new record first, then the name's others: never a moment with no record of its own, when the zone's
    // (Let's Encrypt, any account) would apply. A failed create leaves the old record as it was.
    async setCaa(name, record) {
      const named = `retrieveByNameType/${DOMAIN}/CAA/${name}`;
      const before = (await call(named)).records ?? [];
      // A retry after a failed delete finds its record already there: no second create.
      const kept = before.find((r) => r.content === record)?.id;
      const id =
        kept ??
        (
          await call(`create/${DOMAIN}`, {
            content: record,
            name,
            ttl: "600",
            type: "CAA",
          })
        ).id;
      for (const old of before.filter((r) => String(r.id) !== String(id))) {
        // biome-ignore lint/performance/noAwaitInLoops: one name holds one or two records
        await call(`delete/${DOMAIN}/${old.id}`);
      }
    },
    txt: async (host) =>
      (await resolveTxt(host).catch(() => [])).map((parts) => parts.join("")),
  };
}
