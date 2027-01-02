import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { endianness } from "node:os";

import type { Connection, Endpoint } from "@number0/iroh";
import {
  EndpointAddr,
  EndpointId,
  Endpoint as IrohEndpoint,
  presetMinimal,
  RelayMode,
  SecretKey,
} from "@number0/iroh";
import { z } from "zod";

import { sha256Hasher } from "../../apps/server/src/core/hash";

// A test client of the host's phone protocol, as the iPhone app speaks it (apps/ios Kit: `MacLinkURLProtocol`,
// `LifeOAuth`, `MCPClient`): `life/pair/1` proves the pairing link's code and QR-only proof, then Life's sign-in and
// `/mcp` go over `life/1`, one HTTP/1.0 request per stream. It dials the host's endpoint at direct addresses with relay
// discovery off, so nothing leaves the machine (plan 2026-12-19-windows-device-free, M4). Not a server: the host is the
// shipped one. Used by `windows-setup.ts --pair`; M5 reuses `pairPhone` for its paired token.

const PAIR_ALPN = [...Buffer.from("life/pair/1")];
const LINK_ALPN = [...Buffer.from("life/1")];
/** Every dial and exchange is bounded: a host that took the dial but never answers fails the step, never hangs it. */
const STEP_MS = 15_000;
const REDIRECT = "http://127.0.0.1/life-app";
const ANSWER_BYTES = 4 * 1024 * 1024;

/** What a `life://pair?…` link gives the phone. */
interface PairLink {
  code: string;
  mac: string;
  origin: string;
  phoneProof: string;
}

const parsePairLink = (link: string): PairLink => {
  const query = new URL(link).searchParams;
  const read = (name: string) => z.string().min(1).parse(query.get(name));
  return {
    code: read("code"),
    mac: read("mac"),
    origin: read("life"),
    phoneProof: read("phoneProof"),
  };
};

/** The setup page gets a handle only. The offline phone needs the matching native QR. */
export function assertNativePairingQr(
  reply: string,
  shown: string | null,
  decoded: string
): void {
  const handle =
    /^life:\/\/pair\?code=([A-Za-z0-9]{6})&qr=[a-f0-9-]+\r?\nexit: 0$/u.exec(
      reply.trim()
    );
  const fields = URL.parse(decoded)?.searchParams;
  if (
    shown === null ||
    shown === "" ||
    handle?.[1] !== shown ||
    !decoded.startsWith("life://pair?") ||
    fields?.size !== 5 ||
    fields.get("code") !== shown ||
    !URL.canParse(fields.get("life") ?? "") ||
    !URL.canParse(fields.get("relay") ?? "") ||
    !/^[a-f0-9]{64}$/u.test(fields.get("mac") ?? "") ||
    !/^[A-Za-z0-9_-]{43}$/u.test(fields.get("phoneProof") ?? "")
  ) {
    throw new Error(
      "Expected an opaque setup handle and matching native phone QR"
    );
  }
}

/** The few fields the phone reads of each answer, as `LifeOAuth` and `MCPClient` decode them. */
const RESOURCE = z.object({
  authorization_servers: z.array(z.string()).min(1),
  resource: z.string(),
});
const SERVER = z.object({
  authorization_endpoint: z.string(),
  registration_endpoint: z.string(),
  token_endpoint: z.string(),
});
const REGISTERED = z.object({ client_id: z.string() });
const TOKENS = z.object({
  access_token: z.string(),
});
const REPLY = z.object({
  error: z.object({ message: z.string() }).optional(),
  id: z.literal(1),
  jsonrpc: z.literal("2.0"),
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

const within = <T>(
  what: string,
  work: Promise<T>,
  ms = STEP_MS
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what}: no answer within ${ms / 1000} s`)),
        ms
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

/** The phone's own endpoint: a fresh key, no relay (nothing to discover through or fall back on). */
const bindPhone = async (): Promise<Endpoint> => {
  const builder = IrohEndpoint.builder();
  presetMinimal(builder);
  builder.relayMode(RelayMode.disabled());
  builder.secretKey(SecretKey.generate().toBytes());
  return await within("binding the phone", builder.bind());
};

/** `life/pair/1`: the code, the QR-only proof and this phone's id on one stream; true on the host's "ok". */
const prove = async (
  phone: Endpoint,
  link: PairLink,
  addresses: string[],
  timeoutMs = STEP_MS
): Promise<boolean> => {
  const connection = await dialHost(
    phone,
    link,
    addresses,
    PAIR_ALPN,
    timeoutMs
  );
  try {
    return await within(
      "the pairing proof",
      (async () => {
        const stream = await connection.openBi();
        await stream.send.writeAll([
          ...Buffer.from(
            [link.code, link.phoneProof, phone.id().toString()].join("\n")
          ),
        ]);
        await stream.send.finish();
        const answer = Buffer.from(await stream.recv.readToEnd(16))
          .toString("utf8")
          .trim();
        if (answer === "ok") {
          return true;
        }
        if (answer === "refused") {
          return false;
        }
        throw new Error(
          `the pairing proof: unexpected reply ${JSON.stringify(answer)}`
        );
      })()
    );
  } finally {
    connection.close(0n, []);
  }
};

function dialHost(
  phone: Endpoint,
  link: PairLink,
  addresses: string[],
  alpn: number[],
  timeoutMs = STEP_MS
): Promise<Connection> {
  return within(
    `dialing the host at ${addresses.join(", ")}`,
    phone.connect(
      new EndpointAddr(EndpointId.fromString(link.mac), null, addresses),
      alpn
    ),
    timeoutMs
  );
}

interface Answer {
  body: string;
  headers: Map<string, string>;
  status: number;
}

/** One request on its own `life/1` stream, as the phone sends it: HTTP/1.0, `Connection: close`, read to the end. */
const exchange = (
  connection: Connection,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body = "",
  timeoutMs = STEP_MS
): Promise<Answer> =>
  within(
    `${method} ${new URL(url).pathname}`,
    (async () => {
      const target = new URL(url);
      const lines = [
        `${method} ${target.pathname}${target.search} HTTP/1.0`,
        `Host: ${target.host}`,
        "Connection: close",
        ...(body !== "" || method !== "GET"
          ? [`Content-Length: ${Buffer.byteLength(body)}`]
          : []),
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      ];
      const stream = await connection.openBi();
      await stream.send.writeAll([
        ...Buffer.from(`${lines.join("\r\n")}\r\n\r\n${body}`),
      ]);
      await stream.send.finish();
      const raw = Buffer.from(
        await stream.recv.readToEnd(ANSWER_BYTES)
      ).toString();
      const end = raw.indexOf("\r\n\r\n");
      if (end === -1) {
        throw new Error(`${method} ${target.pathname}: no answer head`);
      }
      const [statusLine = "", ...fields] = raw.slice(0, end).split("\r\n");
      return {
        body: raw.slice(end + 4),
        headers: new Map(
          fields.map((field) => {
            const colon = field.indexOf(":");
            return [
              field.slice(0, colon).trim().toLowerCase(),
              field.slice(colon + 1).trim(),
            ] as [string, string];
          })
        ),
        status: Number(statusLine.split(" ")[1]),
      };
    })(),
    timeoutMs
  );

const form = (fields: Record<string, string>) =>
  new URLSearchParams(fields).toString();
const base64url = (bytes: Buffer) => bytes.toString("base64url");

export interface PairedPhone {
  ask: (method: string, path: string, body?: string) => Promise<Answer>;
  accessToken: string;
  /** One `tools/call` to `/mcp` as the phone makes it: the result's text, or a thrown error. */
  call: (
    name: string,
    args?: Record<string, unknown>,
    options?: { answerKey?: string; timeoutMs?: number }
  ) => Promise<string>;
  close: () => Promise<void>;
}

/**
 * Whether the host takes this link's code on `life/pair/1` (true on "ok"); for refusals (a dead code) and for a host
 * that does not answer (thrown, within `STEP_MS`).
 */
export async function proveCode(
  link: string,
  addresses: string[],
  timeoutMs = STEP_MS
): Promise<boolean> {
  const phone = await bindPhone();
  try {
    return await prove(phone, parsePairLink(link), addresses, timeoutMs);
  } finally {
    await within("closing the phone", phone.close()).catch(() => undefined);
  }
}

/**
 * The phone's whole pairing: the proof, then over `life/1` discovery, registration, the approval by the code and its
 * QR-only proof, and the token exchange (PKCE), as `LifeOAuth.pair` does. The phone stays connected for `call`.
 */
export async function pairPhone(
  link: string,
  addresses: string[]
): Promise<PairedPhone> {
  const pairing = parsePairLink(link);
  const phone = await bindPhone();
  try {
    if (!(await prove(phone, pairing, addresses))) {
      throw new Error("the host refused the pairing proof");
    }
    const connection = await dialHost(phone, pairing, addresses, LINK_ALPN);
    const at = (path: string) => new URL(path, pairing.origin).toString();
    const json = <T>(answer: Answer, schema: z.ZodType<T>, what: string) => {
      if (answer.status < 200 || answer.status > 299) {
        throw new Error(
          `${what}: ${answer.status} ${answer.body.slice(0, 200)}`
        );
      }
      return schema.parse(JSON.parse(answer.body));
    };
    const resource = json(
      await exchange(
        connection,
        "GET",
        at("/.well-known/oauth-protected-resource/mcp")
      ),
      RESOURCE,
      "the resource's metadata"
    );
    const issuer = new URL(resource.authorization_servers[0] ?? "");
    const server = json(
      await exchange(
        connection,
        "GET",
        at(`/.well-known/oauth-authorization-server${issuer.pathname}`)
      ),
      SERVER,
      "the sign-in's metadata"
    );
    const registered = await exchange(
      connection,
      "POST",
      server.registration_endpoint,
      { "content-type": "application/json" },
      JSON.stringify({
        client_name: "Life for iPhone",
        redirect_uris: [REDIRECT],
      })
    );
    if (registered.status !== 201) {
      throw new Error(`registration: ${registered.status} ${registered.body}`);
    }
    const clientId = json(registered, REGISTERED, "registration").client_id;
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(32));
    const approved = await exchange(
      connection,
      "POST",
      server.authorization_endpoint,
      { "content-type": "application/x-www-form-urlencoded" },
      form({
        client_id: clientId,
        code_challenge: base64url(
          Buffer.from(sha256Hasher().update(verifier).digest())
        ),
        code_challenge_method: "S256",
        pairing: pairing.code,
        phoneProof: pairing.phoneProof,
        redirect_uri: REDIRECT,
        resource: resource.resource,
        response_type: "code",
        state,
      })
    );
    const back = new URL(approved.headers.get("location") ?? "", REDIRECT);
    if (approved.status !== 302 || back.searchParams.get("state") !== state) {
      throw new Error(`the approval by the code: ${approved.status}`);
    }
    const tokens = json(
      await exchange(
        connection,
        "POST",
        server.token_endpoint,
        { "content-type": "application/x-www-form-urlencoded" },
        form({
          client_id: clientId,
          code: back.searchParams.get("code") ?? "",
          code_verifier: verifier,
          grant_type: "authorization_code",
          redirect_uri: REDIRECT,
          resource: resource.resource,
        })
      ),
      TOKENS,
      "the token exchange"
    );
    const accessToken = tokens.access_token;
    return {
      accessToken,
      ask: (method: string, path: string, body = "") =>
        exchange(connection, method, at(path), { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body),
      call: async (name, args = {}, options = {}): Promise<string> => {
        const answer = await exchange(
          connection,
          "POST",
          resource.resource,
          {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            "mcp-method": "tools/call",
            "mcp-name": name,
            "mcp-protocol-version": "2026-07-28",
          },
          JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: {
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": {
                  name: "Life for iPhone",
                  version: "1",
                },
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                ...(options.answerKey === undefined
                  ? {}
                  : { "life/answerKey": options.answerKey }),
              },
              arguments: args,
              name,
            },
          }),
          options.timeoutMs
        );
        if (answer.status !== 200) {
          throw new Error(`/mcp ${name}: ${answer.status} ${answer.body}`);
        }
        // JSON, or server-sent events whose last message is the answer.
        const data = answer.body
          .split("\n")
          .findLast((line) => line.startsWith("data:"));
        const reply = REPLY.parse(
          JSON.parse(data === undefined ? answer.body : data.slice(5))
        );
        const text = (reply.result?.content ?? [])
          .map((c) => c.text ?? "")
          .join("\n");
        if (reply.error !== undefined || reply.result?.isError === true) {
          throw new Error(
            `/mcp ${name}: ${reply.error?.message ?? text.slice(0, 300)}`
          );
        }
        if (text.trim().length === 0) {
          throw new Error(`/mcp ${name}: empty tool reply`);
        }
        return text;
      },
      close: async () => {
        connection.close(0n, []);
        await within("closing the phone", phone.close()).catch(() => undefined);
      },
    };
  } catch (error) {
    await within("closing the phone", phone.close()).catch(() => undefined);
    throw error;
  }
}

/**
 * Parses `lsof -nP -a -p <pid> -iUDP` output into direct loopback `host:port` addresses for macOS/POSIX runners.
 */
export function parseLsofUdpAddresses(stdout: string): string[] {
  const found = new Set<string>();
  for (const line of stdout.split("\n")) {
    const match = /\bUDP\s+(?<addr>[^\s]+):(?<port>\d+)\b/u.exec(line);
    if (!match?.groups) {
      continue;
    }
    const { addr, port } = match.groups;
    if (addr === "*" || addr === "0.0.0.0" || addr === "127.0.0.1") {
      found.add(`127.0.0.1:${port}`);
    } else if (addr === "[::]" || addr === "[::1]" || addr === "::1") {
      found.add(`[::1]:${port}`);
    }
  }
  return [...found];
}

const LSOF_CANDIDATES = [
  "/usr/sbin/lsof",
  "/usr/bin/lsof",
  "/sbin/lsof",
  "/bin/lsof",
];

function findLsofBinary(): string | undefined {
  const onPath = Bun.which("lsof");
  if (onPath !== null) {
    return onPath;
  }
  return LSOF_CANDIDATES.find((candidate) => existsSync(candidate));
}

function readTextIfExists(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

/** Parses `/proc/net/tcp` or `/proc/net/tcp6` lines for socket inodes listening (`st === 0A`) on `port`. */
export function parseProcNetListeningInodes(
  procNetTcpText: string,
  port: number
): Set<string> {
  const inodes = new Set<string>();
  for (const rawLine of procNetTcpText.split("\n").slice(1)) {
    const parts = rawLine.trim().split(/\s+/u);
    if (parts.length < 10 || parts[3] !== "0A") {
      continue;
    }
    const localAddress = parts[1] ?? "";
    const colon = localAddress.lastIndexOf(":");
    if (colon <= 0) {
      continue;
    }
    const localPort = Number.parseInt(localAddress.slice(colon + 1), 16);
    const inode = parts[9];
    if (localPort === port && inode !== undefined && inode !== "") {
      inodes.add(inode);
    }
  }
  return inodes;
}

/** Parses `/proc/net/udp` or `/proc/net/udp6` lines matching `inodes` into direct loopback `host:port` addresses. */
export function parseProcNetUdpAddresses(
  procNetUdpText: string,
  inodes: ReadonlySet<string>,
  family: "ipv4" | "ipv6",
  littleEndian = endianness() === "LE"
): string[] {
  const loopbackV4 = littleEndian ? "0100007F" : "7F000001";
  const loopbackV6 = littleEndian
    ? "00000000000000000000000001000000"
    : "00000000000000000000000000000001";
  const mappedV4Loopback = littleEndian
    ? "0000000000000000FFFF00000100007F"
    : "00000000000000000000FFFF7F000001";
  const mappedV4Any = littleEndian
    ? "0000000000000000FFFF000000000000"
    : "00000000000000000000FFFF00000000";

  const found = new Set<string>();
  for (const rawLine of procNetUdpText.split("\n").slice(1)) {
    const parts = rawLine.trim().split(/\s+/u);
    const inode = parts[9];
    if (parts.length < 10 || inode === undefined || !inodes.has(inode)) {
      continue;
    }
    const localAddress = parts[1] ?? "";
    const colon = localAddress.lastIndexOf(":");
    if (colon <= 0) {
      continue;
    }
    const addrHex = localAddress.slice(0, colon).toUpperCase();
    const port = Number.parseInt(localAddress.slice(colon + 1), 16);
    if (!Number.isInteger(port) || port <= 0) {
      continue;
    }
    if (family === "ipv4") {
      if (addrHex === "00000000" || addrHex === loopbackV4) {
        found.add(`127.0.0.1:${port}`);
      }
    } else if (
      addrHex === "00000000000000000000000000000000" ||
      addrHex === loopbackV6
    ) {
      found.add(`[::1]:${port}`);
    } else if (addrHex === mappedV4Any || addrHex === mappedV4Loopback) {
      found.add(`127.0.0.1:${port}`);
    }
  }
  return [...found];
}

function readPidSocketInodes(pid: number): Set<string> {
  const inodes = new Set<string>();
  const fdDir = `/proc/${pid}/fd`;
  let entries: string[];
  try {
    entries = readdirSync(fdDir);
  } catch {
    return inodes;
  }
  for (const entry of entries) {
    try {
      const target = readlinkSync(`${fdDir}/${entry}`);
      const match = /^socket:\[(?<inode>\d+)\]$/u.exec(target);
      if (match?.groups?.inode !== undefined) {
        inodes.add(match.groups.inode);
      }
    } catch {
      // fd closed or unreadable
    }
  }
  return inodes;
}

function readLinuxGatewayFromProc(
  port: number
): { addresses: string[]; pid: number } | undefined {
  const tcpInodes = new Set([
    ...parseProcNetListeningInodes(readTextIfExists("/proc/net/tcp"), port),
    ...parseProcNetListeningInodes(readTextIfExists("/proc/net/tcp6"), port),
  ]);
  if (tcpInodes.size === 0) {
    return undefined;
  }
  let procEntries: string[];
  try {
    procEntries = readdirSync("/proc");
  } catch {
    return undefined;
  }
  for (const entry of procEntries) {
    if (!/^\d+$/u.test(entry)) {
      continue;
    }
    const pid = Number(entry);
    const pidInodes = readPidSocketInodes(pid);
    const ownsListener = [...tcpInodes].some((inode) => pidInodes.has(inode));
    if (!ownsListener) {
      continue;
    }
    const addresses = [
      ...new Set([
        ...parseProcNetUdpAddresses(
          readTextIfExists("/proc/net/udp"),
          pidInodes,
          "ipv4"
        ),
        ...parseProcNetUdpAddresses(
          readTextIfExists("/proc/net/udp6"),
          pidInodes,
          "ipv6"
        ),
      ]),
    ];
    return addresses.length > 0 ? { addresses, pid } : undefined;
  }
  return undefined;
}

/**
 * The gateway on this Windows, macOS, or Linux runner (the process listening on the link's port) and its iroh
 * endpoint's direct loopback addresses, from its UDP sockets; none until the Mac link binds (up to 5 s after the first code).
 */
export async function readGateway(
  link: string
): Promise<{ addresses: string[]; pid: number } | undefined> {
  const port = Number(new URL(parsePairLink(link).origin).port);
  if (process.platform === "win32") {
    const script = `$g = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($g) { Get-NetUDPEndpoint -OwningProcess $g.OwningProcess -ErrorAction SilentlyContinue | ForEach-Object { "$($g.OwningProcess) $($_.LocalAddress) $($_.LocalPort)" } }`;
    const run = Bun.spawn(["powershell", "-NoProfile", "-Command", script], {
      stderr: "ignore",
      stdout: "pipe",
    });
    const said = await within(
      "reading the gateway's sockets",
      new Response(run.stdout).text()
    ).finally(() => run.kill());
    const lines = said
      .split("\n")
      .map((line) => line.trim().split(" "))
      .filter((parts) => parts.length === 3);
    const pid = Number(lines[0]?.[0]);
    const addresses = lines.flatMap(([, address, udp]) =>
      address === "0.0.0.0"
        ? [`127.0.0.1:${udp}`]
        : address === "::"
          ? [`[::1]:${udp}`]
          : []
    );
    return addresses.length > 0 ? { addresses, pid } : undefined;
  }

  const lsof = findLsofBinary();
  if (lsof === undefined) {
    if (process.platform === "linux") {
      return readLinuxGatewayFromProc(port);
    }
    throw new Error("lsof binary not found on PATH or standard locations");
  }

  const pidRun = Bun.spawn(
    [lsof, "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
    { stderr: "ignore", stdout: "pipe" }
  );
  const pidText = await within(
    "finding the gateway pid",
    new Response(pidRun.stdout).text()
  ).finally(() => pidRun.kill());
  const pid = Number(pidText.trim().split("\n")[0]);
  if (!Number.isInteger(pid) || pid <= 0) {
    return undefined;
  }
  const udpRun = Bun.spawn([lsof, "-nP", "-a", "-p", String(pid), "-iUDP"], {
    stderr: "ignore",
    stdout: "pipe",
  });
  const udpText = await within(
    "reading the gateway's UDP sockets",
    new Response(udpRun.stdout).text()
  ).finally(() => udpRun.kill());
  const addresses = parseLsofUdpAddresses(udpText);
  return addresses.length > 0 ? { addresses, pid } : undefined;
}
