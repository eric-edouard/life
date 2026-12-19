import { describe, expect, it, setSystemTime } from "bun:test";

import { HOUR } from "../../core/clock";
import { OPENROUTER_MODEL_PATTERN } from "../../core/settings";
import fixture from "../../test-data/openrouter-catalog-fixture.json" with { type: "json" };
import { llmFor, llmSpec, providerOf } from "../llm";
import { OPENROUTER_MODELS, openRouterRouteFor } from "./api-engines";
import type { OpenRouterCatalogSnapshot } from "./openrouter-catalog";
import {
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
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
  it("filters to 1m zdr image+reasoning models and resolves aliases", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const catalog = await readOpenRouterCatalog(mockFetcher);
      if (!catalog) {
        throw new Error("expected catalog");
      }
      expect(catalog.models.map((entry): string => entry.id)).toStrictEqual([
        "deepseek/deepseek-v4.1-flash-1214",
        "deepseek/deepseek-v4.1-flash-1017",
        "deepseek/deepseek-v4-pro-0813",
        "~deepseek/deepseek-flash-latest",
      ]);
      expect(
        catalog.zdrByModel
          .get("deepseek/deepseek-v4.1-flash-1214")
          ?.has("bad@host=evil")
      ).toBe(false);
      const eps = await ensureModelEndpoints(
        "~deepseek/deepseek-flash-latest",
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
      const catalog = await loadCatalogWithEndpoints(
        "~deepseek/deepseek-flash-latest"
      );
      const balanced = openRouterHostsOf(
        "~deepseek/deepseek-flash-latest",
        "balanced",
        false,
        catalog
      );
      const cheapest = openRouterHostsOf(
        "~deepseek/deepseek-flash-latest",
        "cheapest",
        false,
        catalog
      );
      const fastest = openRouterHostsOf(
        "~deepseek/deepseek-flash-latest",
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
  it("produces unique labels and preserves saved custom model offline", (): void => {
    const offlineOverlay = openRouterSettingOverlay(
      "deepseek/deepseek-v4-pro-0813",
      "balanced",
      undefined
    );
    expect(
      offlineOverlay.modelChoices.some(
        (choice): boolean => choice.value === "deepseek/deepseek-v4-pro-0813"
      )
    ).toBe(true);
    const labels = offlineOverlay.modelChoices.map(
      (choice): string => choice.label
    );
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("formats live host pricing and interactive speed captions", async (): Promise<void> => {
    await withColdClock(async (): Promise<void> => {
      const catalog = await loadCatalogWithEndpoints(DEFAULT_OPENROUTER_MODEL);
      const liveOverlay = openRouterSettingOverlay(
        undefined,
        "balanced",
        catalog
      );
      expect(liveOverlay.modelCaption).toContain("deepinfra/fp8");
      expect(liveOverlay.modelCaption).toContain("$0.098");
      expect(liveOverlay.speedCaption).toContain("modal/fast");
    });
  });
});

describe("openrouter route resolution", (): void => {
  it("pins judge and defers cold pro route expansion until live lookup", (): void => {
    runWithColdClock((): void => {
      expect(
        openRouterRouteFor("judge", {
          model: "deepseek/deepseek-v4-pro-0813",
          speed: "cheapest",
        })
      ).toBe(OPENROUTER_MODELS.judge);
      const coldPro = openRouterRouteFor("main", {
        model: "deepseek/deepseek-v4-pro-0813",
        speed: "balanced",
      });
      expect(coldPro).toContain(
        "openrouter:deepseek/deepseek-v4-pro-0813@auto:balanced=high"
      );
      expect(coldPro).not.toContain("deepinfra/fp8");
      expect(llmSpec(llmFor("judge", "openrouter"))).toBe(
        `openrouter/${OPENROUTER_MODELS.judge}`
      );
      expect(providerOf("openrouter").pricedAs).toBe(
        "openrouter:deepseek/deepseek-v4.1-flash-1214"
      );
    });
  });
});
