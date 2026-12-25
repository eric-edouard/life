import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { APP_FOLDERS } from "../core/platform";
import type { CallReads } from "./contract/model-call";
import { askOnce } from "./llm";
import { resolveMockLlmUrl } from "./mock-url";

const ONE_READ = z.custom<CallReads>(() => true).parse({ memory: 1 });
const MockRequestBody = z.object({
  messages: z.array(z.object({ content: z.string(), role: z.string() })),
  meta: z
    .object({
      imageBytes: z.number().optional(),
      imagesCount: z.number().optional(),
      prompt: z.string().optional(),
    })
    .optional(),
  model: z.string(),
});

const ORIGINAL_NOW = process.env.LIFE_NOW;
const ORIGINAL_REPLAY = process.env.LIFE_REPLAY_CLOCK;
const ORIGINAL_MOCK_URL = process.env.LIFE_LLM_MOCK_URL;

const tempDirs: string[] = [];
const makeCopyDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-mock-url-test-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  if (ORIGINAL_NOW === undefined) {
    delete process.env.LIFE_NOW;
  } else {
    process.env.LIFE_NOW = ORIGINAL_NOW;
  }
  if (ORIGINAL_REPLAY === undefined) {
    delete process.env.LIFE_REPLAY_CLOCK;
  } else {
    process.env.LIFE_REPLAY_CLOCK = ORIGINAL_REPLAY;
  }
  if (ORIGINAL_MOCK_URL === undefined) {
    delete process.env.LIFE_LLM_MOCK_URL;
  } else {
    process.env.LIFE_LLM_MOCK_URL = ORIGINAL_MOCK_URL;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("resolveMockLlmUrl", () => {
  test("allows loopback http URLs on a measured non-owner copy", () => {
    const copy = makeCopyDir();
    const measured = { LIFE_NOW: "2026-12-25T12:00:00Z" };

    expect(
      resolveMockLlmUrl(
        { ...measured, LIFE_LLM_MOCK_URL: "http://127.0.0.1:4321" },
        copy
      )
    ).toBe("http://127.0.0.1:4321");
    expect(
      resolveMockLlmUrl(
        { ...measured, LIFE_LLM_MOCK_URL: "http://127.0.0.1:4321/" },
        copy
      )
    ).toBe("http://127.0.0.1:4321");
    expect(
      resolveMockLlmUrl(
        { ...measured, LIFE_LLM_MOCK_URL: "http://localhost:4321" },
        copy
      )
    ).toBe("http://localhost:4321");
    expect(
      resolveMockLlmUrl(
        { ...measured, LIFE_LLM_MOCK_URL: "http://[::1]:4321" },
        copy
      )
    ).toBe("http://[::1]:4321");
    expect(
      resolveMockLlmUrl(
        {
          LIFE_LLM_MOCK_URL: "http://127.0.0.1:4321",
          LIFE_REPLAY_CLOCK: "/tmp/replay-clock",
        },
        copy
      )
    ).toBe("http://127.0.0.1:4321");
  });

  test("returns null outside a measured copy, on owner Life, or when unset/blank", () => {
    const copy = makeCopyDir();

    // Non-measured copy (LIFE_NOW and LIFE_REPLAY_CLOCK unset)
    expect(
      resolveMockLlmUrl({ LIFE_LLM_MOCK_URL: "http://127.0.0.1:4321" }, copy)
    ).toBeNull();
    expect(
      resolveMockLlmUrl({ LIFE_LLM_MOCK_URL: "https://example.com" }, copy)
    ).toBeNull();

    // Owner Life (isOwnLife === true), even with LIFE_NOW set
    const measured = {
      LIFE_LLM_MOCK_URL: "http://127.0.0.1:4321",
      LIFE_NOW: "2026-12-25T12:00:00Z",
    };
    expect(resolveMockLlmUrl(measured, APP_FOLDERS.data)).toBeNull();
    expect(resolveMockLlmUrl(measured, join(homedir(), "Life"))).toBeNull();

    // Unset or whitespace-only URL on a measured copy
    expect(
      resolveMockLlmUrl({ LIFE_NOW: "2026-12-25T12:00:00Z" }, copy)
    ).toBeNull();
    expect(
      resolveMockLlmUrl(
        { LIFE_LLM_MOCK_URL: "   ", LIFE_NOW: "2026-12-25T12:00:00Z" },
        copy
      )
    ).toBeNull();
  });

  test("rejects non-http schemes, non-loopback hosts, and malformed URLs", () => {
    const copy = makeCopyDir();
    const check = (url: string) =>
      resolveMockLlmUrl(
        { LIFE_LLM_MOCK_URL: url, LIFE_NOW: "2026-12-25T12:00:00Z" },
        copy
      );

    expect(() => check("https://127.0.0.1:4321")).toThrow("http:");
    expect(() => check("http://example.com")).toThrow("loopback");
    expect(() => check("file:///etc/passwd")).toThrow("http:");
    expect(() => check("http://192.168.1.5:8080")).toThrow("loopback");
    expect(() => check("not a url")).toThrow("not a valid URL");
  });
});

describe("loopback end-to-end routing", () => {
  test("askOnce (text + LocalPhotoCall) round-trips via loopback Bun.serve", async () => {
    const seen: { body: z.infer<typeof MockRequestBody>; path: string }[] = [];
    const server = Bun.serve({
      fetch: async (req) => {
        const url = new URL(req.url);
        const body = MockRequestBody.parse(await req.json());
        seen.push({ body, path: url.pathname });
        const content =
          body.model === "local-photo"
            ? "A coffee mug on a sunny wooden desk."
            : JSON.stringify({ ok: true, prompt: body.meta?.prompt });
        return Response.json({
          choices: [{ message: { content } }],
          usage: { completion_tokens: 17, prompt_tokens: 42 },
        });
      },
      hostname: "127.0.0.1",
      port: 0,
    });

    try {
      process.env.LIFE_NOW = "2026-12-25T12:00:00Z";
      process.env.LIFE_LLM_MOCK_URL = `http://127.0.0.1:${server.port}`;

      // 1. askOnce text call
      const textReply = await askOnce({
        dir: makeCopyDir(),
        ephemeral: true,
        images: ["/tmp/a.jpg", "/tmp/b.png"],
        input: { hello: "world" },
        llm: { engine: "claude", model: "claude-test" },
        prompt: "answer-first.v3",
        reads: ONE_READ,
        run: "run-1",
        system: "Return JSON only.",
        timeoutMs: 5000,
      });
      expect(textReply).toEqual({ ok: true, prompt: "answer-first.v3" });

      // 2. askOnce LocalPhotoCall
      const photoReply = await askOnce({
        input: new Uint8Array([1, 2, 3, 4]),
        kind: "local-photo",
        prompt: "Describe this photo.",
        url: "http://127.0.0.1:1",
      });
      expect(photoReply).toBe("A coffee mug on a sunny wooden desk.");

      expect(seen).toHaveLength(2);
      expect(seen.every((s) => s.path === "/v1/chat/completions")).toBe(true);
      expect(seen[0]?.body).toMatchObject({
        meta: { imagesCount: 2, prompt: "answer-first.v3" },
        model: "claude-test",
      });
      expect(seen[1]?.body).toMatchObject({
        meta: { imageBytes: 4, imagesCount: 1, prompt: "Describe this photo." },
        model: "local-photo",
      });
    } finally {
      await server.stop(true);
    }
  });
});
