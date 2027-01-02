import { afterEach, expect, test } from "bun:test";

import { z } from "zod";

import { CAA_NONE, porkbunDns } from "./dns";

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const StringRecord = z.record(z.string(), z.string());
const parseBody = (init?: RequestInit): Record<string, string> =>
  StringRecord.parse(
    JSON.parse(typeof init?.body === "string" ? init.body : "{}")
  );
const urlStringOf = (input: string | URL | Request): string => {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
};
const stubFetch = (
  handler: (url: string, init?: RequestInit) => Promise<Response>
): typeof fetch =>
  Object.assign(
    (input: string | URL | Request, init?: RequestInit) =>
      handler(urlStringOf(input), init),
    { preconnect: real.preconnect }
  );

/** Porkbun as the calls made (and their bodies), answering each path with `answers[its longest matching prefix]`. */
function fakePorkbun(
  answers: Record<string, object>,
  bodies: Record<string, string>[] = []
) {
  const calls: string[] = [];
  globalThis.fetch = stubFetch((url, init) => {
    const path = url.split("/dns/")[1] ?? "";
    calls.push(path);
    bodies.push(parseBody(init));
    const [prefix] = Object.keys(answers)
      .filter((p) => path.startsWith(p))
      .sort((a, b) => b.length - a.length);
    return Promise.resolve(
      Response.json(
        (prefix !== undefined && prefix !== ""
          ? answers[prefix]
          : undefined) ?? { status: "ERROR" }
      )
    );
  });
  return calls;
}

/** The zone's wildcard addresses, and a name that already has them. */
const ADDRESSES = {
  "retrieveByNameType/hostedbyme.app/A/": {
    records: [{ content: "203.0.113.7", id: 21 }],
    status: "SUCCESS",
  },
  "retrieveByNameType/hostedbyme.app/AAAA/": {
    records: [{ content: "2001:db8::7", id: 22 }],
    status: "SUCCESS",
  },
};
const ADDRESS_READS = [
  "retrieveByNameType/hostedbyme.app/A/*",
  "retrieveByNameType/hostedbyme.app/A/sam",
  "retrieveByNameType/hostedbyme.app/AAAA/*",
  "retrieveByNameType/hostedbyme.app/AAAA/sam",
];

test("a name's new CAA record is written before its old one goes, so it never has none", async () => {
  const calls = fakePorkbun({
    ...ADDRESSES,
    create: { id: 9, status: "SUCCESS" },
    delete: { status: "SUCCESS" },
    "retrieveByNameType/hostedbyme.app/CAA/": {
      records: [{ content: "old", id: 3 }],
      status: "SUCCESS",
    },
  });
  await porkbunDns("k", "s").setNameRecords("sam", CAA_NONE);
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "create/hostedbyme.app",
    "delete/hostedbyme.app/3",
    ...ADDRESS_READS,
  ]);
});

test("a retry finds its record already written: no second create, only the old one goes", async () => {
  const calls = fakePorkbun({
    ...ADDRESSES,
    delete: { status: "SUCCESS" },
    "retrieveByNameType/hostedbyme.app/CAA/": {
      records: [
        { content: "old", id: 3 },
        { content: CAA_NONE, id: "9" },
      ],
      status: "SUCCESS",
    },
  });
  await porkbunDns("k", "s").setNameRecords("sam", CAA_NONE);
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "delete/hostedbyme.app/3",
    ...ADDRESS_READS,
  ]);
});

test("a failed create touches nothing else", async () => {
  const calls = fakePorkbun({
    create: { status: "ERROR" },
    "retrieveByNameType/hostedbyme.app/CAA/": {
      records: [{ content: "old", id: 3 }],
      status: "SUCCESS",
    },
  });
  await expect(
    porkbunDns("k", "s").setNameRecords("sam", CAA_NONE)
  ).rejects.toThrow("Porkbun create");
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "create/hostedbyme.app",
  ]);
});

// Regression case: relay-name-addresses (a name with its own CAA record no longer matched the wildcard's A and AAAA,
// so Let's Encrypt found no address for it).
test("a name gets the wildcard's addresses beside its CAA record, and loses any other", async () => {
  const bodies: Record<string, string>[] = [];
  const calls = fakePorkbun({
    create: { id: 40, status: "SUCCESS" },
    delete: { status: "SUCCESS" },
    "retrieveByNameType/hostedbyme.app/A/*":
      ADDRESSES["retrieveByNameType/hostedbyme.app/A/"],
    "retrieveByNameType/hostedbyme.app/A/sam": {
      records: [{ content: "198.51.100.1", id: 31 }],
      status: "SUCCESS",
    },
    "retrieveByNameType/hostedbyme.app/AAAA/*":
      ADDRESSES["retrieveByNameType/hostedbyme.app/AAAA/"],
    "retrieveByNameType/hostedbyme.app/AAAA/sam": { status: "SUCCESS" },
    "retrieveByNameType/hostedbyme.app/CAA/": {
      records: [{ content: CAA_NONE, id: 9 }],
      status: "SUCCESS",
    },
  });
  const fake = globalThis.fetch;
  globalThis.fetch = stubFetch((url, init) => {
    bodies.push(parseBody(init));
    return fake(url, init);
  });
  await porkbunDns("k", "s").setNameRecords("sam", CAA_NONE);
  expect(calls.filter((c) => !c.startsWith("retrieve"))).toEqual([
    "create/hostedbyme.app",
    "delete/hostedbyme.app/31",
    "create/hostedbyme.app",
  ]);
  expect(
    bodies
      .filter((b) => b.type !== undefined && b.type !== "")
      .map(({ content, name, type }) => ({ content, name, type }))
  ).toEqual([
    { content: "203.0.113.7", name: "sam", type: "A" },
    { content: "2001:db8::7", name: "sam", type: "AAAA" },
  ]);
});

test("with no wildcard address in the zone, nothing of the name's is deleted", async () => {
  const calls = fakePorkbun({
    "retrieveByNameType/hostedbyme.app/A/*": { status: "SUCCESS" },
    "retrieveByNameType/hostedbyme.app/CAA/": {
      records: [{ content: CAA_NONE, id: 9 }],
      status: "SUCCESS",
    },
  });
  await expect(
    porkbunDns("k", "s").setNameRecords("sam", CAA_NONE)
  ).rejects.toThrow("no wildcard A record");
  expect(calls.some((c) => c.startsWith("delete"))).toBe(false);
});

test("relay-empty-name-apex: porkbunDns refuses an empty or malformed name before calling Porkbun", async () => {
  const calls = fakePorkbun({});
  await expect(
    porkbunDns("k", "s").setNameRecords("", CAA_NONE)
  ).rejects.toThrow("invalid name");
  await expect(
    porkbunDns("k", "s").setNameRecords("-bad", CAA_NONE)
  ).rejects.toThrow("invalid name");
  expect(calls).toEqual([]);
});

test("relay-txt-wait: a TXT lookup that never answers gives up after its wait, as no record", async () => {
  const dns = porkbunDns("k", "s", {
    resolveTxt: () =>
      new Promise(() => {
        // Never settles.
      }),
    txtWaitMs: 1,
  });
  expect(await dns.txt("_hostedbyme.example.com")).toEqual([]);
});
