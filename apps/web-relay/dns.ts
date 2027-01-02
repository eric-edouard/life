import { resolveTxt as resolveTxtByDns } from "node:dns/promises";

import { z } from "zod";

import { DOMAIN, isNameShape } from "./names";

// The relay's DNS: one CAA record per name, so only the Mac's own ACME account can get a certificate for it, over
// HTTP-01 (RFC 8657), beside a copy of the wildcard's A and AAAA records (a name with a record of its own no longer
// matches the wildcard, RFC 4592); and the TXT record that proves a user's own domain. The Porkbun key lives on the relay's machine
// only (a Fly secret), never on a Mac.

export interface Dns {
  /** Writes `name`'s one CAA record (`caaOf` an account, or `CAA_NONE` for a retired name), then its address records. */
  setNameRecords: (name: string, record: string) => Promise<void>;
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
/** A domain's TXT lookup gives up after this: a slow DNS server only ever holds its own Mac's ask. */
const TXT_WAIT_MS = 5000;

const PorkbunResponse = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  records: z
    .array(
      z.object({
        content: z.string().optional(),
        id: z.union([z.number(), z.string()]),
      })
    )
    .optional(),
  status: z.string().optional(),
});

/** Porkbun's DNS API v3 for `DOMAIN`, with the relay's key pair. */
export function porkbunDns(
  apikey: string,
  secretapikey: string,
  { resolveTxt = resolveTxtByDns, txtWaitMs = TXT_WAIT_MS } = {}
): Dns {
  const call = async (path: string, body: Record<string, string> = {}) => {
    const answer = await fetch(`${PORKBUN}/${path}`, {
      body: JSON.stringify({ apikey, secretapikey, ...body }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    const raw: unknown = await answer.json().catch(() => ({}));
    const parsed = PorkbunResponse.safeParse(raw);
    const json = parsed.success ? parsed.data : {};
    if (json.status !== "SUCCESS") {
      throw new Error(`Porkbun ${path.split("/")[0]}: ${answer.status}`);
    }
    return json;
  };
  return {
    // The new record first, then the name's others: never a moment with no record of its own, when the zone's
    // (Let's Encrypt, any account) would apply. A failed create leaves the old record as it was.
    async setNameRecords(name, record) {
      if (!isNameShape(name)) {
        throw new Error(`invalid name for DNS record: "${name}"`);
      }
      const before =
        (await call(`retrieveByNameType/${DOMAIN}/CAA/${name}`)).records ?? [];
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
        await call(`delete/${DOMAIN}/${old.id}`);
      }
      // The wildcard's addresses, copied (a CNAME can't sit beside the CAA record): if the relay's IPs change, each
      // name's copy goes stale until this runs for it again.
      for (const type of ["A", "AAAA"]) {
        const zone = (await call(`retrieveByNameType/${DOMAIN}/${type}/*`))
          .records;
        if (zone === undefined || zone.length === 0) {
          throw new Error(`Porkbun: no wildcard ${type} record to copy`);
        }
        const own =
          (await call(`retrieveByNameType/${DOMAIN}/${type}/${name}`))
            .records ?? [];
        const wanted = zone.map((r) => r.content);
        for (const content of wanted.filter(
          (c) => !own.some((r) => r.content === c)
        )) {
          await call(`create/${DOMAIN}`, {
            content: `${content}`,
            name,
            ttl: "600",
            type,
          });
        }
        for (const old of own.filter((r) => !wanted.includes(r.content))) {
          await call(`delete/${DOMAIN}/${old.id}`);
        }
      }
    },
    txt: async (host) =>
      (
        await Promise.race([
          resolveTxt(host),
          new Promise<never>((_, reject) => {
            setTimeout(() => {
              reject(new Error("TXT lookup timed out"));
            }, txtWaitMs).unref();
          }),
        ]).catch(() => [])
      ).map((parts) => parts.join("")),
  };
}
