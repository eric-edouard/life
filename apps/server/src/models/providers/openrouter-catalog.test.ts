import { describe, expect, it, setSystemTime } from "bun:test";

import { HOUR } from "../../core/clock";
import {
  OPENROUTER_MODEL_PATTERN,
  setSettings,
  settings,
} from "../../core/settings";
import fixture from "../../test-data/openrouter-catalog-fixture.json" with { type: "json" };
import { llmFor, llmSpec, providerOf } from "../llm";
import { OPENROUTER_MODELS } from "./api-engines";
import type { OpenRouterCatalogSnapshot } from "./openrouter-catalog";
import {
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
  openRouterCatalogList,
  openRouterHostsOf,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
  readOpenRouterHosts,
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
      OPENROUTER_MODEL_PATTERN.test(
        "allmodels:deepseek/deepseek-v4.1-flash-1214"
      )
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
      // No endpoints loaded: the fixed hosts must not bring an excluded one back.
      expect(
        openRouterHostsOf(model, "cheapest", false, catalog)
      ).toBeUndefined();
    });
  });

  it("lists eligible ZDR models with 200k+ context, images and reasoning while excluding Anthropic/OpenAI hosts", async (): Promise<void> => {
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
      expect(eps?.map((entry): string => entry.tag)).toStrictEqual([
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
      const flash = await readOpenRouterHosts(
        DEFAULT_OPENROUTER_MODEL,
        "balanced",
        false,
        offline
      );
      expect(flash?.isStaticFallback).toBe(true);
      expect(flash?.hosts).toStrictEqual(["deepinfra/fp8", "morph/fp8"]);

      const pro = await readOpenRouterHosts(
        "deepseek/deepseek-v4-pro-0813",
        "balanced",
        false,
        offline
      );
      expect(pro).toBeUndefined();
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
          expect(spec).not.toContain("allmodels");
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
