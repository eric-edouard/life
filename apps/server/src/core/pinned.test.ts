import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "./hash";
import {
  cachedDownload,
  download,
  GIT_SOURCE,
  GIT_VERSION,
  llamaRelease,
} from "./pinned";

const FROM = /bytes=(\d+)-/;
const body = Buffer.from("made-up model bytes ".repeat(1000));
const sha256 = digest("sha256", body, 64);
let server: ReturnType<typeof Bun.serve>;
const dir = mkdtempSync(join(tmpdir(), "life-pinned-"));

beforeAll(() => {
  server = Bun.serve({
    fetch(req) {
      const from = Number(FROM.exec(req.headers.get("range") ?? "")?.[1]);
      if (Number.isNaN(from)) {
        return new Response(body);
      }
      return from >= body.length
        ? new Response(null, { status: 416 })
        : new Response(body.subarray(from), { status: 206 });
    },
    port: 0,
  });
});
afterAll(() => server.stop(true));

const pin = (hash = sha256) => ({
  sha256: hash,
  url: `${server.url}model.gguf`,
});

describe("pinned build downloads", () => {
  test("the Git build pin uses the kernel archive, outside the retired mirrors tree", () => {
    const source = new URL(GIT_SOURCE.url);
    expect(source.origin).toBe("https://cdn.kernel.org");
    expect(source.pathname).toBe(
      `/pub/software/scm/git/git-${GIT_VERSION}.tar.xz`
    );
  });

  test("downloads a file once, checked against its sha256", async () => {
    const file = join(dir, "whole.gguf");
    await download(pin(), file);
    expect(readFileSync(file)).toEqual(body);
    // An existing file that still matches is kept: no request is made for it.
    expect(
      await download({ ...pin(), url: "http://127.0.0.1:1/gone" }, file)
    ).toBe(file);
  });

  // 21 Dec 2026: a restored build cache was trusted by path, so a planted file would have been signed into a release.
  test("an existing file that no longer matches is fetched again", async () => {
    const file = join(dir, "planted.gguf");
    writeFileSync(file, "planted bytes");
    await download(pin(), file);
    expect(readFileSync(file)).toEqual(body);
    // And with nothing to fetch it from, a planted file is refused and removed, never returned.
    writeFileSync(file, "planted bytes");
    await expect(
      download({ ...pin(), url: "http://127.0.0.1:1/gone" }, file)
    ).rejects.toThrow();
    expect(existsSync(file)).toBe(false);
  });

  test("a cached download is filed under its pin's sha256", async () => {
    const cache = join(dir, "cache");
    expect(await cachedDownload(pin(), cache)).toBe(
      join(cache, sha256, "model.gguf")
    );
    // A changed pin at the same file name is fetched and checked again, never answered by the older file.
    await expect(cachedDownload(pin("0".repeat(64)), cache)).rejects.toThrow(
      "does not match"
    );
  });
});

test("resumes a cut download, and a whole part", async () => {
  const cut = join(dir, "cut.gguf");
  writeFileSync(`${cut}.part`, body.subarray(0, 5000));
  await download(pin(), cut);
  expect(readFileSync(cut)).toEqual(body);
  const whole = join(dir, "whole-part.gguf");
  writeFileSync(`${whole}.part`, body);
  await download(pin(), whole);
  expect(readFileSync(whole)).toEqual(body);
});

test("refuses bytes that do not match, and leaves no file", async () => {
  const file = join(dir, "bad.gguf");
  await expect(download(pin("0".repeat(64)), file)).rejects.toThrow(
    "does not match"
  );
  expect(Bun.file(file).size).toBe(0);
  expect(Bun.file(`${file}.part`).size).toBe(0);
});

test("llama.cpp's release is named for the architecture", () => {
  expect(llamaRelease("arm64").url).toContain("macos-arm64.tar.gz");
  expect(llamaRelease("amd64").url).toContain("macos-x64.tar.gz");
});

// 28 Dec 2026: GitHub's 429 on T3's source archive failed a whole release check at once.
test("waits and tries again when the server is busy, and gives up in the end", async () => {
  const answers = [
    () => new Response("slow down", { status: 429 }),
    () => new Response("down", { status: 503 }),
    () => new Response(body),
  ];
  const flaky = Bun.serve({
    fetch: () => (answers.shift() ?? answers[0] ?? (() => new Response()))(),
    port: 0,
  });
  try {
    const file = join(dir, "flaky.gguf");
    const from = performance.now();
    await download({ sha256, url: `${flaky.url}model.gguf` }, file, [30, 30]);
    expect(performance.now() - from).toBeGreaterThanOrEqual(55);
    expect(readFileSync(file)).toEqual(body);
  } finally {
    await flaky.stop(true);
  }
});
