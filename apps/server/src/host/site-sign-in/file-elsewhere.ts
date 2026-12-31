import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { BlockList, isIP, isIPv4 } from "node:net";

import { clock, MIN, SECOND } from "../../core/clock";
import { notDone } from "../../core/refused";
import type { FetchedFile, ShownPage } from "./signed-in-page";

// A file the signed-in site keeps on another address: an invoice's signed link on a storage host (his yes of 31 Dec
// 2026). The worker never gives that address: it names a link Life saw on the last page it read there, or a file of the
// site itself which redirects. Life fetches it outside the browser: no cookie, no referrer, no sign-in, a GET over https to
// a public address checked at each hop and connected to as checked. Only a PDF, a picture or an Office file is kept, by its bytes.

/** A link elsewhere as the worker sees it: `save` it by its name. */
interface LinkElsewhere {
  host: string;
  save: string;
  text: string;
}
/** A page as the worker sees it. */
type WorkerPage = Omit<ShownPage, "elsewhere"> & {
  elsewhere?: LinkElsewhere[];
};
/** The site a page was read on, and the account when a kept sign-in read it. */
interface ReadOn {
  account?: string | undefined;
  origin: string;
}
interface SeenPage extends ReadOn {
  at: number;
  links: Map<string, string>;
}
/** What a fetch rests on, for tests. */
interface ElsewhereDeps {
  ca?: string;
  dial?: (address: string) => { host: string; port: number };
  limitMs?: number;
  resolve?: (name: string) => Promise<string[]>;
}

const LINK_NAME = /^file-[0-9a-f]{8}-\d{1,2}$/u;
/** How long a page's links can be saved, as long as a card's browser stays. */
const LINKS_MS = 30 * MIN;
const FETCH_MS = 60 * SECOND;
const FILE_BYTES = 10 * 1024 * 1024;
const HOPS = 5;
const HTTPS_PORT = 443;
const OK = 200;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NEEDS_SIGN_IN =
  "it may need the site's sign-in there, which Life never sends to another address";

/** IPv4's special ranges: this network, private, shared, loopback, link-local, protocol, documentation, benchmark, multicast, reserved. */
const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  NOT_PUBLIC.addSubnet(net, bits, "ipv4");
}
/** IPv6 is public only in 2000::/3, less the parts that carry an IPv4 address (Teredo, 6to4) or stand for documentation. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addSubnet("2001::", 23, "ipv6");
NOT_PUBLIC_V6.addSubnet("2001:db8::", 32, "ipv6");
NOT_PUBLIC_V6.addSubnet("2002::", 16, "ipv6");
NOT_PUBLIC_V6.addSubnet("3fff::", 20, "ipv6");

/** Whether `address` is on the public internet, never this computer or a private network. */
const isPublicAddress = (address: string): boolean =>
  isIPv4(address)
    ? !NOT_PUBLIC.check(address, "ipv4")
    : isIP(address) !== 0 &&
      PUBLIC_V6.check(address, "ipv6") &&
      !NOT_PUBLIC_V6.check(address, "ipv6");

/** The links elsewhere of the last page read for each card or assignment, in this process alone. */
const seen = new Map<string, SeenPage>();

const isLinkElsewhere = (save: string): boolean => LINK_NAME.test(save);

/** Forgets the links `reader` was shown: its page moved on. */
const forgetElsewhere = (reader: string): void => {
  seen.delete(reader);
};

/** `page` as the worker sees it: Life keeps its links' addresses for `reader`, and hands over names. */
const nameElsewhere = (
  reader: string,
  readOn: ReadOn,
  { elsewhere = [], ...page }: ShownPage
): WorkerPage => {
  const at = clock().getTime();
  for (const [key, old] of seen) {
    if (at - old.at > LINKS_MS) {
      seen.delete(key);
    }
  }
  forgetElsewhere(reader);
  if (elsewhere.length === 0) {
    return page;
  }
  const read = randomUUID().slice(0, 8);
  const links = elsewhere.map(({ href, text }, i) => ({
    host: new URL(href).host,
    href,
    save: `file-${read}-${i + 1}`,
    text,
  }));
  seen.set(reader, {
    ...readOn,
    at,
    links: new Map(links.map(({ href, save }) => [save, href])),
  });
  return {
    ...page,
    elsewhere: links.map(({ href: _href, ...link }) => link),
  };
};

/** The address behind link `name` of the last page `reader` read, and the site it was on. */
const linkElsewhereOf = (
  reader: string,
  name: string
): ReadOn & { href: string } => {
  const page = seen.get(reader);
  const href = page?.links.get(name);
  if (
    page === undefined ||
    href === undefined ||
    clock().getTime() - page.at > LINKS_MS
  ) {
    throw notDone(
      `${name} is not on the last page read there: open its page again, then save it.`
    );
  }
  return { account: page.account, href, origin: page.origin };
};

const resolveName = async (name: string): Promise<string[]> =>
  (await lookup(name, { all: true })).map((a) => a.address);

/** The address to connect to for `url`: refused unless it is plain https and every address of its name is public. */
const addressOf = async (
  url: URL,
  resolve: (name: string) => Promise<string[]>
): Promise<string> => {
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    isIP(url.hostname.replaceAll(/[[\]]/gu, "")) !== 0
  ) {
    throw notDone("the file is on an address Life doesn't fetch from.");
  }
  const addresses = await resolve(url.hostname);
  const [first] = addresses;
  if (first === undefined || !addresses.every(isPublicAddress)) {
    throw notDone(
      "the file is on a private network, which Life never reaches."
    );
  }
  return first;
};

/** The answer of `url`, asked of `address` itself with the certificate checked for the name. */
const askAt = (
  url: URL,
  address: string,
  signal: AbortSignal,
  { ca, dial }: Pick<ElsewhereDeps, "ca" | "dial">
): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const asked = request(
      {
        agent: false,
        headers: {
          "accept-encoding": "identity",
          host: url.host,
          "user-agent": "Mozilla/5.0",
        },
        method: "GET",
        path: `${url.pathname}${url.search}`,
        servername: url.hostname,
        signal,
        ...(ca === undefined ? {} : { ca }),
        ...(dial?.(address) ?? { host: address, port: HTTPS_PORT }),
      },
      resolve
    );
    asked.once("error", reject);
    asked.end();
  });

/** What `bytes` are, when it is a kind Life keeps from another address. */
const keptTypeOf = (bytes: Buffer): string | undefined => {
  const startsWith = (...first: number[]): boolean =>
    bytes.subarray(0, first.length).equals(Buffer.from(first));
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    return "application/pdf";
  }
  if (startsWith(0xff, 0xd8, 0xff)) {
    return "image/jpeg";
  }
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return "image/png";
  }
  // An Office file is a zip whose parts keep their names in clear; one with macros is a program.
  if (
    !startsWith(0x50, 0x4b, 0x03, 0x04) ||
    !bytes.includes("[Content_Types].xml") ||
    bytes.includes("vbaProject.bin")
  ) {
    return undefined;
  }
  const kind = [
    ["word/", "wordprocessingml.document"],
    ["xl/", "spreadsheetml.sheet"],
    ["ppt/", "presentationml.presentation"],
  ].find(([part = ""]) => bytes.includes(part))?.[1];
  return kind === undefined
    ? undefined
    : `application/vnd.openxmlformats-officedocument.${kind}`;
};

/** Reads `answer` whole, refused once over `FILE_BYTES` of what is received. */
const bytesOf = async (answer: IncomingMessage): Promise<Buffer> => {
  const parts: Buffer[] = [];
  let size = 0;
  const body: AsyncIterable<Buffer> = answer;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > FILE_BYTES) {
      throw notDone("the file is over 10 MiB.");
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts);
};

const fetchHops = async (
  href: string,
  signal: AbortSignal,
  { resolve = resolveName, ...deps }: ElsewhereDeps
): Promise<FetchedFile> => {
  let url = new URL(href);
  for (let hop = 0; hop <= HOPS; hop += 1) {
    const answer = await askAt(
      url,
      await addressOf(url, resolve),
      signal,
      deps
    );
    try {
      const { location } = answer.headers;
      const status = answer.statusCode ?? 0;
      if (REDIRECTS.has(status) && location !== undefined) {
        url = new URL(location, url);
        continue;
      }
      if (status !== OK) {
        throw notDone(
          `the other address answered ${status}: ${NEEDS_SIGN_IN}.`
        );
      }
      if (
        !["", "identity"].includes(answer.headers["content-encoding"] ?? "")
      ) {
        throw notDone("the other address sent the file compressed.");
      }
      const bytes = await bytesOf(answer);
      const type = keptTypeOf(bytes);
      if (type === undefined) {
        throw notDone(
          `the other address gave no PDF, picture or Office file: ${NEEDS_SIGN_IN}.`
        );
      }
      return { bytes: new Uint8Array(bytes), type };
    } finally {
      answer.destroy();
    }
  }
  throw notDone("the file's address redirects too many times.");
};

/** The file at `href`, on an address that is not the signed-in site's: fetched by Life itself, with nothing of his. */
const fetchElsewhere = async (
  href: string,
  { limitMs = FETCH_MS, ...deps }: ElsewhereDeps = {}
): Promise<FetchedFile> => {
  const stop = new AbortController();
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(notDone("the other address took too long."));
    stop.abort();
  }, limitMs);
  try {
    return await Promise.race([
      fetchHops(href, stop.signal, deps),
      late.promise,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export type { ElsewhereDeps, WorkerPage };
export {
  fetchElsewhere,
  forgetElsewhere,
  isLinkElsewhere,
  isPublicAddress,
  LINK_NAME,
  linkElsewhereOf,
  nameElsewhere,
};
