import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";

import type { ParsedTarEntry } from "modern-tar";
import { createTarDecoder } from "modern-tar";
import { z } from "zod";

import { MIN } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { codexHostName, hostPlatform, targetTripleOf } from "./codex-binary";

// Only explicit installation and enabled update checks send public package requests to npm.
// No login, machine identifier, Life data, redirect or package install script.
const REGISTRY = "https://registry.npmjs.org/@openai%2fcodex/";
const MIB = 1_048_576;
const MAX_DOWNLOAD: number = 268_435_456;
const MAX_EXPANDED: number = 805_306_368;
const MAX_ENTRIES = 2048;
const DOWNLOAD_MINUTES = 5;
const DEADLINE: number = DOWNLOAD_MINUTES * MIN;
const STABLE = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/u;
const UNSAFE_PATH = /(?:^|\/)\.\.(?:\/|$)|[\\:]/u;
const pkg = z.object({ name: z.literal("@openai/codex"), version: z.string() });
const platformPackage = pkg.extend({
  dist: z.object({
    integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/u),
    tarball: z.string(),
  }),
});

type PackageFetch = (url: string, options: RequestInit) => Promise<Response>;
const request = async (
  url: string,
  load: PackageFetch
): Promise<ReadableStream<Uint8Array>> => {
  const res = await load(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(DEADLINE),
  });
  if (!(res.ok && res.body) || res.redirected) {
    throw new Error("Could not fetch the Codex package from npm.");
  }
  return res.body;
};

const bounded = (
  limit: number,
  hash?: Bun.CryptoHasher
): TransformStream<Uint8Array, Uint8Array> => {
  let total = 0;
  return new TransformStream({
    transform(
      chunk: Uint8Array,
      controller: TransformStreamDefaultController<Uint8Array>
    ): void {
      total += chunk.byteLength;
      if (total > limit) {
        throw new Error("Codex download exceeds the size limit.");
      }
      hash?.update(chunk);
      controller.enqueue(chunk);
    },
  });
};
/**
 * Writes `stream` to a new file (never over one) and closes it. A plain read loop on a file descriptor: Node's stream
 * `pipeline` from a web stream never finished in the Windows build of Bun 1.5 (the installed `life.exe` hung in the
 * download for good), and a `FileHandle` there is an error when left to the garbage collector.
 */
const saveStream = async (
  stream: ReadableStream<Uint8Array>,
  path: string,
  mode: number
): Promise<void> => {
  const fd = openSync(path, "wx", mode);
  try {
    const reader = stream.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      n += value.length;
      if (false) { console.error(`[trace] ${new Date().toISOString()} bytes ${n}`); }
      for (let at = 0; at < value.length; ) {
        at += writeSync(fd, value, at);
      }
    }
  } finally {
    closeSync(fd);
  }
};
const metadata = async (tag: string, load: PackageFetch): Promise<string> => {
  const body = await request(REGISTRY + tag, load);
  return await new Response(body.pipeThrough(bounded(MIB))).text();
};

const codexVersion = z.string().regex(STABLE);
const latestCodexVersion = async (
  load: PackageFetch = fetch
): Promise<string> =>
  parseJsonWith(
    await metadata("latest", load),
    pkg.extend({ version: codexVersion }),
    "Codex version"
  ).version;

const UNPACK_SAFE_MESSAGES = new Set([
  "Codex download exceeds the size limit.",
  "Codex package does not contain both executables for this platform.",
  "Invalid Codex executable entry.",
  "Unsafe Codex archive.",
  "Unsupported Codex platform.",
]);

class CodexUnpackError extends Error {
  override name = "CodexUnpackError";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

const isCodexUnpackError = (error: unknown): error is CodexUnpackError =>
  error instanceof CodexUnpackError;

// Read archive members as data. Never use a member name as a destination.
const unpackCodex = async (
  archive: string,
  folder: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<string> => {
  const target = targetTripleOf(platform, arch);
  if (!target) {
    throw new CodexUnpackError("Unsupported Codex platform.");
  }
  const prefix = `package/vendor/${target.triple}/bin/`;
  const output = join(folder, target.exe);
  const host = codexHostName(platform);
  try {
    await extractNative(
      archive,
      new Map([
        [prefix + target.exe, output],
        [prefix + host, join(folder, host)],
      ])
    );
  } catch (error) {
    if (error instanceof CodexUnpackError) {
      throw error;
    }
    const raw = error instanceof Error ? error.message : "";
    const message = UNPACK_SAFE_MESSAGES.has(raw)
      ? raw
      : "Could not unpack the Codex archive.";
    throw new CodexUnpackError(message, { cause: error });
  }
  return output;
};

const extractNative = async (
  archive: string,
  expected: Map<string, string>
): Promise<void> => {
  let count = 0;
  const found = new Set<string>();
  const input = Bun.file(archive)
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(bounded(MAX_EXPANDED))
    .pipeThrough(createTarDecoder({ strict: true }));
  await input.pipeTo(
    new WritableStream<ParsedTarEntry>({
      async write({ header, body }: ParsedTarEntry): Promise<void> {
        count += 1;
        console.error(`[trace] entry ${header.name} ${header.type} ${header.size}`);
        if (
          count > MAX_ENTRIES ||
          !header.name.startsWith("package/") ||
          UNSAFE_PATH.test(header.name) ||
          (header.type !== "file" && header.type !== "directory")
        ) {
          throw new Error("Unsafe Codex archive.");
        }
        const output = expected.get(header.name);
        if (output === undefined) {
          await body.cancel();
          console.error(`[trace] cancelled`);
          return;
        }
        if (
          found.has(header.name) ||
          header.type !== "file" ||
          header.size === 0
        ) {
          throw new Error("Invalid Codex executable entry.");
        }
        found.add(header.name);
        await saveStream(body, output, 0o500);
      },
    })
  );
  if (found.size !== expected.size) {
    throw new Error(
      "Codex package does not contain both executables for this platform."
    );
  }
};
const downloadCodex = async (
  folder: string,
  version: string,
  load: PackageFetch = fetch
): Promise<string> => {
  console.error(`[trace] ${new Date().toISOString()} rel start`);
  const data = await releaseOf(version, load);
  console.error(`[trace] ${new Date().toISOString()} rel end`);
  const url = data.dist.tarball;
  const archive = join(folder, "package.tgz");
  const hash = new Bun.CryptoHasher("sha512");
  const body = await request(url, load);
  console.error(`[trace] ${new Date().toISOString()} body got`);
  await saveStream(body.pipeThrough(bounded(MAX_DOWNLOAD, hash)), archive, 0o600);
  if (`sha512-${hash.digest("base64")}` !== data.dist.integrity) {
    throw new Error("Codex package integrity check failed.");
  }
  return await unpackCodex(archive, folder, hostPlatform(), process.arch);
};
const releaseOf = async (
  version: string,
  load: PackageFetch
): Promise<z.infer<typeof platformPackage>> => {
  const tag = `${codexVersion.parse(version)}-${hostPlatform()}-${process.arch}`;
  const url = `https://registry.npmjs.org/@openai/codex/-/codex-${tag}.tgz`;
  const data = parseJsonWith(
    await metadata(tag, load),
    platformPackage,
    "Codex platform"
  );
  if (data.version !== tag || data.dist.tarball !== url) {
    throw new Error("Unexpected Codex package identity.");
  }
  return data;
};

export {
  CodexUnpackError,
  codexVersion,
  downloadCodex,
  isCodexUnpackError,
  latestCodexVersion,
  unpackCodex,
};
