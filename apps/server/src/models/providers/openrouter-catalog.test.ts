import { describe, expect, it, setSystemTime, spyOn } from "bun:test";

import { z } from "zod";

import { HOUR } from "../../core/clock";
import { CHARS_PER_TOKEN } from "../../core/engine";
import {
  OPENROUTER_MODEL_PATTERN,
  setSettings,
  settings,
} from "../../core/settings";
import fixture from "../../test-data/openrouter-catalog-fixture.json" with { type: "json" };
import { readModelPrivacy } from "../ai-privacy";
import { callCharsOf, llmFor, llmSpec, providerOf } from "../llm";
import { OPENROUTER_MODELS, piRouteOf } from "./api-engines";
import { askRoutes } from "./api-routes";
import type { OpenRouterCatalogSnapshot } from "./openrouter-catalog";
import {
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
  isMemoryModelPaused,
  openRouterCatalogList,
  openRouterHostsOf,
  openRouterLimits,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
  readOpenRouterRoute,
} from "./openrouter-catalog";

interface MockResponse {
  json: () => Promise<unknown>;
  ok: boolean;
}

const COLD_STEP_HOURS = 2;
const COLD_BASE_MS = Date.parse("2027-06-01T00:00:00Z");

let coldStep = 0;

const nextColdTime = (): Date => {
  coldStep += 1;
  return new Date(COLD_BASE_MS + coldStep * COLD_STEP_HOURS * HOUR);
};

const withColdClock = async <T>(run: () => Promise<T>): Promise<T> => {
  setSystemTime(nextColdTime());
  try {
    return await run();
  } finally {
    setSystemTime();
  }
};

const runWithColdClock = <T>(run: () => T): T => {
  setSystemTime(nextColdTime());
  try {
    return run();
  } finally {
    setSystemTime();
  }
};

const mockFetcher = (url: string): Promise<MockResponse> => {
  if (url.endsWith("/api/v1/models")) {
    return Promise.resolve({
      json: (): Promise<unknown> => Promise.resolve(fixture.models),
      ok: true,
    });
  }
  if (url.endsWith("/api/v1/endpoints/zdr")) {
    return Promise.resolve({
      json: (): Promise<unknown> => Promise.resolve(fixture.zdr),
      ok: true,
    });
  }
  const match = Object.entries(fixture.endpoints).find(([slug]): boolean =>
    url.endsWith(`/api/v1/models/${slug}/endpoints`)
  );
  if (match) {
    return Promise.resolve({
      json: (): Promise<unknown> => Promise.resolve(match[1]),
      ok: true,
    });
  }
  return Promise.resolve({
    json: (): Promise<unknown> => Promise.resolve({}),
    ok: false,
  });
};

const loadCatalogWithEndpoints = async (
  model: string
): Promise<OpenRouterCatalogSnapshot> => {
  const catalog = await readOpenRouterCatalog(mockFetcher);
  if (!catalog) {
    throw new Error("expected catalog");
  }
  await ensureModelEndpoints(model, catalog, mockFetcher);
  return catalog;
};

describe("openrouter model pattern", (): void => {
  it("accepts valid deepseek slugs and rejects routing injection", (): void => {
    expect(
      OPENROUTER_MODEL_PATTERN.test("deepseek/deepseek-v4.1-flash-1214")
    ).toBe(true);
    expect(
      OPENROUTER_MODEL_PATTERN.test("~deepseek/deepseek-flash-latest")
    ).toBe(true);
    expect(OPENROUTER_MODEL_PATTERN.test("deepseek/deepseek-v4-pro-0813")).toBe(
      true
    );
    expect(
      OPENROUTER_MODEL_PATTERN.test("other:deepseek/deepseek-v4.1-flash-1214")
    ).toBe(false);
    expect(
      OPENROUTER_MODEL_PATTERN.test("deepseek/deepseek-v4.1-flash-1214@evil")
    ).toBe(false);
    expect(
      OPENROUTER_MODEL_PATTERN.test("deepseek/deepseek-v4.1-flash-1214=high")
    ).toBe(false);
    expect(OPENROUTER_MODEL_PATTERN.test("openai/gpt-5")).toBe(false);
  });
});

describe("openrouter catalog discovery", (): void => {
  it("never counts a host that may keep prompts for abuse checks as zero retention", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const model = "deepseek/deepseek-v4.1-flash-1214";
      const row = { model_id: model, safety_retention: true };
      const catalog = await readOpenRouterCatalog(
        (url: string): Promise<MockResponse> =>
          url.endsWith("/api/v1/endpoints/zdr")
            ? Promise.resolve({
                json: (): Promise<unknown> =>
                  Promise.resolve({
                    data: [
                      { ...row, tag: "google-vertex/global" },
                      { ...row, tag: "deepinfra/fp8" },
                      { model_id: model, tag: "morph/fp8" },
                      { ...row, safety_retention: false, tag: "modal/fast" },
                    ],
                  }),
                ok: true,
              })
            : mockFetcher(url)
      );
      expect([...(catalog?.zdrByModel.get(model) ?? [])]).toStrictEqual([
        "modal/fast",
      ]);
      expect(piRouteOf({ speed: "cheapest" }).hosts).toEqual([]);
      // No endpoints loaded: the fixed hosts must not bring an excluded one back.
      expect(
        openRouterHostsOf(model, "cheapest", false, catalog)
      ).toBeUndefined();
    });
  });

  it("lists eligible models with 200k+ context, images and reasoning", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const catalog = await readOpenRouterCatalog(mockFetcher);
      if (!catalog) {
        throw new Error("expected catalog");
      }
      expect(catalog.models.map((entry): string => entry.id)).toContain(
        "deepseek/deepseek-v4.1-flash-1214"
      );
      expect(
        catalog.zdrByModel
          .get("deepseek/deepseek-v4.1-flash-1214")
          ?.has("bad@host=evil")
      ).toBe(false);
      const eps = await ensureModelEndpoints(
        DEFAULT_OPENROUTER_MODEL,
        catalog,
        mockFetcher
      );
      expect(
        eps?.filter((ep) => ep.isZdr).map((entry): string => entry.tag)
      ).toStrictEqual([
        "inferact-vllm",
        "deepinfra/fp8",
        "morph/fp8",
        "modal/fast",
      ]);
    });
  });
});

describe("openrouter host ranking", (): void => {
  it("ranks balanced, cheapest, and fastest hosts from loaded endpoints", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const catalog = await loadCatalogWithEndpoints(DEFAULT_OPENROUTER_MODEL);
      const balanced = openRouterHostsOf(
        DEFAULT_OPENROUTER_MODEL,
        "balanced",
        false,
        catalog
      );
      const cheapest = openRouterHostsOf(
        DEFAULT_OPENROUTER_MODEL,
        "cheapest",
        false,
        catalog
      );
      const fastest = openRouterHostsOf(
        DEFAULT_OPENROUTER_MODEL,
        "fastest",
        false,
        catalog
      );
      expect(balanced?.hosts).toStrictEqual(["deepinfra/fp8", "morph/fp8"]);
      expect(balanced?.isStaticFallback).toBe(false);
      expect(cheapest?.hosts).toStrictEqual([
        "inferact-vllm",
        "deepinfra/fp8",
        "morph/fp8",
      ]);
      expect(fastest?.hosts).toStrictEqual([
        "modal/fast",
        "deepinfra/fp8",
        "morph/fp8",
      ]);
    });
  });
});

describe("openrouter offline fallback", (): void => {
  it("uses static flash hosts offline only for flash, never for pro", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const offline = (): Promise<MockResponse> =>
        Promise.reject(new Error("offline"));
      const flash = await readOpenRouterRoute(
        DEFAULT_OPENROUTER_MODEL,
        "balanced",
        { fetcher: offline }
      );
      if (flash.pause) throw new Error(flash.pause);
      expect(flash.provider.zdr).toBe(true);
      expect(flash.hosts).toStrictEqual(["deepinfra/fp8", "morph/fp8"]);

      const pro = await readOpenRouterRoute(
        "deepseek/deepseek-v4-pro-0813",
        "balanced",
        { fetcher: offline }
      );
      expect(pro.pause).toBe("unchecked");
    });
  });
});

describe("openrouter settings overlay and routing", (): void => {
  it("retains the speed setting without offering other models", () => {
    expect(
      Object.keys(openRouterSettingOverlay("balanced", undefined))
    ).toEqual(["speedCaption"]);
  });

  it("formats live host pricing and interactive speed captions", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const catalog = await loadCatalogWithEndpoints(DEFAULT_OPENROUTER_MODEL);
      const liveOverlay = openRouterSettingOverlay("balanced", catalog);
      expect(liveOverlay.speedCaption).toContain("deepinfra/fp8");
      expect(liveOverlay.speedCaption).toContain("$0.098");
      expect(liveOverlay.speedCaption).toContain("modal/fast");
    });
  });
});

describe("openrouter route resolution", (): void => {
  it("pins judge and keeps Flash on every host and effort", (): void => {
    const before = settings();
    runWithColdClock((): void => {
      try {
        setSettings({ ...before, openrouter: { speed: "cheapest" } });
        expect(llmFor("judge", "openrouter").model).toBe(
          OPENROUTER_MODELS.judge
        );
        setSettings({ ...before, openrouter: { speed: "balanced" } });
        const coldFlash = llmFor("main", "openrouter").model;
        expect(coldFlash).toContain(
          "openrouter:deepseek/deepseek-v4.1-flash-1214@auto:balanced=high"
        );
        expect(coldFlash).not.toContain("deepinfra/fp8");
        for (const spec of [...Object.values(OPENROUTER_MODELS), coldFlash]) {
          expect(
            spec.startsWith(`openrouter:${DEFAULT_OPENROUTER_MODEL}@`)
          ).toBe(true);
          expect(spec.split(" ")).toHaveLength(1);
        }
        expect(llmSpec(llmFor("judge", "openrouter"))).toBe(
          `openrouter/${OPENROUTER_MODELS.judge}`
        );
        expect(providerOf("openrouter").pricedAs).toBe(
          "openrouter:deepseek/deepseek-v4.1-flash-1214"
        );
        // Custom memory model routes dynamically while judge remains pinned.
        setSettings({
          ...before,
          openrouter: { model: "moonshotai/kimi-k3.1-pro", speed: "balanced" },
        });
        expect(llmFor("main", "openrouter").model).toContain(
          "openrouter:moonshotai/kimi-k3.1-pro@auto:balanced=high"
        );
        expect(llmFor("judge", "openrouter").model).toBe(
          OPENROUTER_MODELS.judge
        );
      } finally {
        setSettings(before);
      }
    });
  });
});

describe("openrouter catalog list for pickers", (): void => {
  it("falls back to recommended Flash offline and computes tiers and multiples online", async (): Promise<void> => {
    const offline = openRouterCatalogList(undefined);
    expect(offline).toHaveLength(1);
    expect(offline[0]?.id).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(offline[0]?.tier).toBe("tested");
    expect(offline[0]?.isRecommended).toBe(true);

    await withColdClock(async (): Promise<void> => {
      const catalog = await loadCatalogWithEndpoints(DEFAULT_OPENROUTER_MODEL);
      const list = openRouterCatalogList(catalog);
      const flash = list.find((m) => m.id === DEFAULT_OPENROUTER_MODEL);
      expect(flash?.tier).toBe("tested");
      expect(flash?.priceMultiple).toBe(1);
      expect(flash?.maker).toBe("DeepSeek");
    });
  });
});

it("rechecks a warm route, pins the exact provider, and waits without sending memory words", async () => {
  const model = "example/large";
  const old = settings().openrouter;
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "synthetic";
  const sent: unknown[] = [];
  let flags: (boolean | undefined)[] = [];
  let down = false;
  let withdraw = false;
  let retry = false;
  const sibling = "example/sibling";
  let offline = false;
  // As OpenRouter does for some hosts (`google-vertex` answers as "Google"): the reply's name isn't the tag's.
  let servedBy = "Cloud ";
  const fetcher = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = typeof input === "string" ? input : "";
        await Promise.resolve();
        if (init?.method === "POST" && typeof init.body === "string") {
          const body = z
            .object({
              max_tokens: z.number(),
              provider: z.object({ only: z.array(z.string()) }).passthrough(),
            })
            .parse(JSON.parse(init.body));
          sent.push({ ...body.provider, max_tokens: body.max_tokens });
          if (retry) {
            setSettings({ openrouter: { model, mayKeepCopy: [] } });
            return new Response("synthetic", { status: 429 });
          }
          const data = JSON.stringify({
            choices: [{ delta: { content: "{}" }, finish_reason: "stop" }],
            provider: `${servedBy}${body.provider.only[0]}`,
          });
          return new Response(`data: ${data}\n\ndata: [DONE]\n\n`);
        }
        if (offline) throw new Error("offline");
        if (url.endsWith("/models"))
          return Response.json({
            data: [
              {
                id: model,
                name: "Large",
                top_provider: { max_completion_tokens: 32000 },
                context_length: 300_000,
                architecture: { input_modalities: ["text", "image"] },
                supported_parameters: ["reasoning"],
              },
              {
                id: sibling,
                name: "Sibling",
                supported_parameters: ["reasoning"],
                context_length: 300_000,
                architecture: { input_modalities: ["text", "image"] },
              },
            ],
          });
        const tags = ["anthropic", "openai"];
        if (url.endsWith("/zdr"))
          return Response.json({
            data: [
              { model_id: sibling, tag: "anthropic", safety_retention: false },
              ...flags.map((flag, i) => ({
                model_id: model,
                tag: tags[i],
                safety_retention: flag,
              })),
            ],
          });
        if (withdraw && url.includes(sibling)) {
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
          setSettings({ openrouter: { model, mayKeepCopy: [] } });
        }
        return Response.json({
          data: {
            endpoints: tags.map((tag, i) => ({
              tag,
              provider_name: `Cloud ${tag}`,
              status: i === 1 && down ? 1 : 0,
              context_length: 240_000,
              max_completion_tokens: i === 1 ? 24000 : 48000,
              supported_parameters: ["reasoning"],
            })),
          },
        });
      },
      fetch
    )
  );
  try {
    setSettings({ openrouter: { model } });
    const llm = llmFor("main", "openrouter");
    setSystemTime(nextColdTime());
    expect(callCharsOf(llm)).toBe((200000 - 16384) * CHARS_PER_TOKEN);
    const ask = (spec = llm.model) =>
      askRoutes({
        llm: { ...llm, model: spec },
        images: [],
        system: "synthetic",
        input: {},
        deadline: performance.now() + 5000,
      });
    for (const accepted of [false, true]) {
      setSettings({
        openrouter: { model, mayKeepCopy: accepted ? [model] : [] },
      });
      for (const [rows, retention] of [
        [[false], "nothing"],
        [[true], "flagged"],
        [[undefined], "noPromise"],
        [[], "noPromise"],
        [[true, false], "nothing"],
      ] as const) {
        flags = [...rows];
        setSystemTime(nextColdTime());
        sent.length = 0;
        const catalog = await readOpenRouterCatalog();
        expect(openRouterCatalogList(catalog, model)[0]?.retention).toBe(
          retention
        );
        const paused = retention !== "nothing" && !accepted;
        const result = await ask().then(
          (answer) => answer.failure ?? "sent",
          (e: unknown) => (e instanceof Error ? e.name : "error")
        );
        expect(result).toBe(paused ? "model_paused" : "sent");
        const visible = openRouterCatalogList(
          catalog,
          model,
          accepted ? [model] : []
        )[0];
        expect(visible?.hosts).toEqual(
          paused
            ? []
            : retention === "nothing"
              ? [flags.length === 2 ? "openai" : "anthropic"]
              : ["anthropic", "openai"]
        );
        const host = flags.length === 2 ? "openai" : "anthropic";
        expect(sent).toEqual(
          paused
            ? []
            : [
                {
                  allow_fallbacks: false,
                  data_collection: "deny",
                  max_tokens: host === "openai" ? 24000 : 32000,
                  only: [host],
                  order: [host],
                  ...(retention === "nothing" ? { zdr: true } : {}),
                },
              ]
        );
      }
      await expect(ask(`${model}@anthropic`)).rejects.toMatchObject({
        name: "no_host",
      });
      expect(callCharsOf(llm)).toBe((240000 - 24000) * CHARS_PER_TOKEN);
      expect(openRouterLimits(model, 230000).output).toBe(10000);
      expect(openRouterLimits(DEFAULT_OPENROUTER_MODEL)).toEqual({
        context: 1048576,
        output: 131072,
      });
      servedBy = "Another ";
      await expect(ask()).resolves.toMatchObject({ failure: "wrong_host" });
      servedBy = "Cloud ";
      down = true;
      sent.length = 0;
      setSystemTime(nextColdTime());
      expect(await isMemoryModelPaused("openrouter")).toBe(true);
      const before = readModelPrivacy().events[0];
      if (!before) throw new Error("Missing prior model attempt");
      await expect(ask()).rejects.toMatchObject({ name: "model_paused" });
      expect(sent).toEqual([]);
      expect(readModelPrivacy().events.slice(0, 2)).toEqual([
        {
          at: new Date().toISOString(),
          categories: ["text"],
          outcome: "blocked",
          recipient: "openrouter",
        },
        before,
      ]);
      await expect(
        ask(`${llm.model} ${sibling}@anthropic`)
      ).resolves.toMatchObject({ text: "{}" });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ only: ["anthropic"], zdr: true });
      expect(readModelPrivacy().events[1]?.outcome).toBe("blocked");
      down = false;
      setSystemTime(nextColdTime());
      expect(await isMemoryModelPaused("openrouter")).toBe(false);
      await expect(ask()).resolves.toMatchObject({ text: "{}" });
      expect(sent[1]).toMatchObject({
        only: ["openai"],
        zdr: true,
        allow_fallbacks: false,
        data_collection: "deny",
      });
      sent.length = 0;
      offline = true;
      setSystemTime(nextColdTime());
      await expect(ask()).rejects.toMatchObject({ name: "model_paused" });
      expect(sent).toEqual([]);
      offline = false;
    }
    flags = [true, true];
    for (const first of [llm.model, `${model}@anthropic`]) {
      setSystemTime(nextColdTime());
      setSettings({ openrouter: { model, mayKeepCopy: [model] } });
      withdraw = true;
      await expect(ask(`${first} ${sibling}@anthropic`)).rejects.toMatchObject({
        name: "model_paused",
      });
      expect(settings().openrouter?.mayKeepCopy).toEqual([]);
      expect(sent).toEqual([]);
    }
    withdraw = false;
    retry = true;
    setSettings({ openrouter: { model, mayKeepCopy: [model] } });
    await expect(ask()).rejects.toMatchObject({ name: "model_paused" });
    expect(sent).toHaveLength(1);
    const previous = await readOpenRouterRoute(sibling, "balanced");
    if (previous.pause) throw new Error(previous.pause);
    expect(previous.isCurrent()).toBe(true);
    await readOpenRouterCatalog(fetch, true);
    expect(previous.isCurrent()).toBe(false);
  } finally {
    fetcher.mockRestore();
    setSystemTime();
    setSettings({ openrouter: old ?? null });
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  }
});

it("Flash uses only fixed hosts still explicitly allowed when the host read fails", async () => {
  await withColdClock(async () => {
    const model = DEFAULT_OPENROUTER_MODEL;
    const fetcher = (url: string) =>
      url.endsWith("/endpoints")
        ? Promise.reject(new Error("offline"))
        : url.endsWith("/zdr")
          ? Promise.resolve({
              ok: true,
              json: () =>
                Promise.resolve({
                  data: [
                    {
                      model_id: model,
                      tag: "morph/fp8",
                      safety_retention: false,
                    },
                  ],
                }),
            })
          : mockFetcher(url);
    const automatic = await readOpenRouterRoute(model, "balanced", { fetcher });
    if (automatic.pause) throw new Error(automatic.pause);
    expect(automatic.hosts).toEqual(["morph/fp8"]);
    const pinned = await readOpenRouterRoute(model, "balanced", {
      fetcher,
      pin: "deepinfra/fp8",
    });
    if (pinned.pause) throw new Error(pinned.pause);
    expect(pinned.hosts).toEqual([]);
  });
});
