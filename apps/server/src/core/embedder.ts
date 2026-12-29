import { z } from "zod";

import { digest } from "./hash";
import { USER_PORT_OFFSET } from "./helper-environment";
import { localHttp } from "./local-http";

// Search by meaning's model, for the voice server's voice and Life's memory alike: EmbeddingGemma-300M (Q8), run on the Mac by
// llama.cpp's server, voice's `embedder` (`host/processes/voice.ts`, a launchd job). Chosen on 5 Nov 2026 against OpenAI's
// text-embedding-3-large and seven open models, on the owner's French, English and Thai queries (his data repo,
// docs/research/embedding-bench-2026-11-05). Nothing it embeds leaves the Mac.

/** The model's id, kept on every stored vector: a vector of another model is never compared with this one's. */
export const EMBEDDER_MODEL = "embeddinggemma-300m-q8";
export const EMBEDDER_DIMENSIONS = 768;
/** The model's file, pinned: downloaded on demand after setup finishes (`host/processes/embedder-model.ts`). A new file is a new `EMBEDDER_MODEL`. */
export const EMBEDDER_FILE = {
  sha256: "b5ce9d77a3fc4b3b39ccb5643c36777911cc4eb46a66962eadfa3f5f60490d63",
  url: "https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF/resolve/0f741b5a6585bd53aeb15cd1372c56f2a0f65e12/embeddinggemma-300M-Q8_0.gguf",
} as const;

/** Exact HTTPS hosts allowed when downloading `EMBEDDER_FILE` (initial URL + verified Hugging Face CDN redirects). */
export const EMBEDDER_DOWNLOAD_HOSTS = [
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "cdn-lfs-us-1.huggingface.co",
  "cdn-lfs.hf.co",
  "cdn-lfs-us-1.hf.co",
  "cas-bridge.xethub.hf.co",
  "transfer.xethub.hf.co",
  "us.aws.cdn.hf.co",
  "cdn.hf.co",
] as const;

/** Wildcard HTTPS CDN host suffixes allowed when following Hugging Face redirects (documented in SECURITY.md). */
export const EMBEDDER_DOWNLOAD_SUFFIXES = [".cdn.hf.co"] as const;

/** Whether `url` is an authorized HTTPS Hugging Face / CDN download target for `EMBEDDER_FILE`. */
export function isAllowedEmbedderUrl(
  url: URL,
  allowedHosts?: ReadonlySet<string>,
  allowLoopbackHttp = false
): boolean {
  const hosts = allowedHosts ?? new Set(EMBEDDER_DOWNLOAD_HOSTS);
  const defaultHosts = allowedHosts === undefined;
  if (url.username !== "" || url.password !== "") {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (allowLoopbackHttp && url.protocol === "http:" && host === "127.0.0.1") {
    return hosts.has(host);
  }
  if (url.protocol !== "https:" || (url.port !== "" && url.port !== "443")) {
    return false;
  }
  if (hosts.has(host)) {
    return true;
  }
  // Regional Hugging Face CDN edge nodes (e.g. `us.aws.cdn.hf.co`, `eu.aws.cdn.hf.co`).
  return (
    defaultHosts &&
    EMBEDDER_DOWNLOAD_SUFFIXES.some(
      (suffix) => host.endsWith(suffix) && host.length > suffix.length
    )
  );
}
/**
 * The longest input embedded, in UTF-8 bytes, prompt included: an input must fit voice's `--ubatch-size 2048`
 * (`host/processes/voice.test.ts` checks), and Gemma's tokenizer never makes more tokens than bytes (it falls back to bytes),
 * whatever the script. A cut by characters let some texts run past it, and the embedder refused their whole batch.
 */
const EMBEDDED_BYTES = 2040;

/** `input` cut to `EMBEDDED_BYTES`, never inside a character (`encodeInto` writes whole ones); the rest is not read. */
const inputOf = (input: string) =>
  input.slice(
    0,
    new TextEncoder().encodeInto(input, new Uint8Array(EMBEDDED_BYTES)).read
  );

/** The model card's prompts: a query and a passage are embedded differently. */
const PROMPTS = {
  passage: "title: none | text: ",
  query: "task: search result | query: ",
} as const;

export type Embedded = keyof typeof PROMPTS;

export interface Embedder {
  embed: (texts: string[], as: Embedded) => Promise<number[][]>;
  model: string;
}

const Answer = z.object({
  data: z.array(
    z.object({
      embedding: z.array(z.number()).length(EMBEDDER_DIMENSIONS),
      index: z.number(),
    })
  ),
});

const vectorsOf = (json: unknown) =>
  Answer.parse(json)
    .data.sort((a, b) => a.index - b.index)
    .map((d) => d.embedding);

/**
 * Where voice runs the embedder, on this Mac only (`embedderArgsOf`, `host/processes/voice.ts`, takes its port from here): the one
 * address the voice server's search and Life's memory both embed at, so no text leaves the Mac.
 */
export const EMBEDDER_URL = `http://127.0.0.1:${47_615 + USER_PORT_OFFSET}`;

/** How long a query's one text may take: a search waits on it, and falls back to words alone past it. */
const QUERY_TIMEOUT_MS = 5000;

/** The embedder at `url` (llama.cpp's OpenAI-shaped `/v1/embeddings`; `EMBEDDER_URL` but in tests); it throws when the embedder is down or slow. */
export function embedderAt(
  url: string,
  queryTimeoutMs = QUERY_TIMEOUT_MS,
  passageTimeoutMs = 120_000
): Embedder {
  return {
    embed: async (texts, as) => {
      const target = new URL("/v1/embeddings", url);
      const res = await fetch(target, {
        ...localHttp(target),
        body: JSON.stringify({
          input: texts.map((t) => inputOf(PROMPTS[as] + t)),
          model: EMBEDDER_MODEL,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(
          as === "query" ? queryTimeoutMs : passageTimeoutMs
        ),
      });
      if (!res.ok) {
        throw new Error(`the embedder answered ${res.status}`);
      }
      const vectors = vectorsOf(await res.json());
      if (vectors.length !== texts.length) {
        throw new Error("the embedder lost a text");
      }
      return vectors;
    },
    model: EMBEDDER_MODEL,
  };
}

/** The key a text's vector is kept under: its model and its text. */
export const textHashOf = (model: string, text: string) =>
  digest("sha256", `${model}\n${text}`, 64);

/** A vector as it is stored: little-endian float32 bytes. */
export const bytesOf = (vector: readonly number[]) =>
  new Uint8Array(new Float32Array(vector).buffer);
export const vectorOf = (bytes: Uint8Array) =>
  bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
    ? new Float32Array(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength / Float32Array.BYTES_PER_ELEMENT
      )
    : new Float32Array(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        )
      );

const Float16 = globalThis.Float16Array;

/** A vector stored as little-endian IEEE 754 float16 bytes (half the size of float32). */
export const float16BytesOf = (vector: readonly number[]) =>
  new Uint8Array(new Float16(vector).buffer);
export const float16VectorOf = (bytes: Uint8Array) =>
  bytes.byteOffset % Float16.BYTES_PER_ELEMENT === 0
    ? new Float16(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength / Float16.BYTES_PER_ELEMENT
      )
    : new Float16(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        )
      );

const BATCH = 32;
/** `texts` embedded `as` a query or a passage, one batch at a time (the embedder runs one at a time anyway): each batch and its vectors as it comes. */
export async function* embedBatches(
  embedder: Embedder,
  texts: readonly string[],
  as: Embedded
) {
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    yield [batch, await embedder.embed(batch, as)] as const;
  }
}

/** Every text embedded as a passage (`embedBatches`). */
export async function embedAll(embedder: Embedder, texts: string[]) {
  const vectors: number[][] = [];
  for await (const [, batch] of embedBatches(embedder, texts, "passage")) {
    vectors.push(...batch);
  }
  return vectors;
}

/** Items each ranking (meaning, words) hands to the fusion. */
export const CANDIDATES = 200;
/**
 * Below this cosine an item is too far in meaning to be a hit: on the owner's queries (5 Nov 2026) it kept 39 of the
 * bench's 40 right answers and dropped half the queries that had none.
 */
const MIN_SIMILARITY = 0.25;

/** Two vectors' dot product (a missing entry counts 0): the cosine when both are unit vectors, as embeddings are. */
export const dotOf = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
};

/** How close two texts are in meaning: the cosine of their vectors, from -1 to 1. */
export function similarityOf(a: ArrayLike<number>, b: ArrayLike<number>) {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return dot / Math.sqrt(aa * bb);
}

/** Nearest ids per section: score a shared vector once, retaining at most CANDIDATES per section. */
export function nearestGroups(
  query: readonly number[],
  items: Iterable<
    readonly [readonly (readonly [number, string])[], ArrayLike<number>]
  >,
  count: number
) {
  return collectNearestGroups(items, count, (vector) =>
    similarityOf(query, vector)
  );
}

/**
 * Nearest ids per section for pre-normalized unit vectors (e.g. `vectors.sqlite` `VECTOR_FORMAT`):
 * normalizes `query` once and scores via dot product, skipping per-vector norms and `Math.sqrt`.
 */
export function nearestGroupsUnit(
  query: readonly number[],
  items: Iterable<
    readonly [readonly (readonly [number, string])[], ArrayLike<number>]
  >,
  count: number
) {
  let normSq = 0;
  for (const v of query) {
    if (!Number.isFinite(v)) {
      return Array.from({ length: count }, () => [] as string[]);
    }
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (!(norm > 0 && Number.isFinite(norm))) {
    return Array.from({ length: count }, () => [] as string[]);
  }
  const unit = new Float32Array(query.length);
  for (let i = 0; i < query.length; i += 1) {
    unit[i] = (query[i] ?? 0) / norm;
  }
  const len = unit.length;
  return collectNearestGroups(items, count, (vector) => {
    const n = vector.length < len ? vector.length : len;
    let dot = 0;
    for (let i = 0; i < n; i += 1) {
      dot += (unit[i] ?? 0) * (vector[i] ?? 0);
    }
    return dot;
  });
}

function collectNearestGroups(
  items: Iterable<
    readonly [readonly (readonly [number, string])[], ArrayLike<number>]
  >,
  count: number,
  score: (vector: ArrayLike<number>) => number
) {
  const groups = Array.from(
    { length: count },
    () => [] as { id: string; similarity: number }[]
  );
  for (const [ids, vector] of items) {
    const similarity = score(vector);
    if (!(similarity >= MIN_SIMILARITY)) {
      continue;
    }
    for (const [group, id] of ids) {
      const best = groups[group];
      if (
        !best ||
        (best.length === CANDIDATES &&
          (best.at(-1)?.similarity ?? 0) >= similarity)
      ) {
        continue;
      }
      const before = best.findIndex((b) => b.similarity < similarity);
      if (before === -1) {
        best.push({ id, similarity });
      } else {
        best.splice(before, 0, { id, similarity });
        if (best.length > CANDIDATES) {
          best.pop();
        }
      }
    }
  }
  return groups.map((best) => best.map((b) => b.id));
}
