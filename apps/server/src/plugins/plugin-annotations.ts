import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../core/clock";
import { readJsonIfThere, writeJson } from "../core/files";
import { pathInside } from "../core/path-inside";
import { LIFE_STATE_DIR } from "../core/paths";
import { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import type {
  EntityRef,
  EntityRefKind,
  PluginAnnotation,
} from "../wire/plugin-annotation";
import {
  EntityRefKindSchema,
  EntityRefSchema,
  PluginAnnotationActionSchema,
  PluginAnnotationSchema,
  PluginAnnotationToneSchema,
} from "../wire/plugin-annotation";
import { listInstalledPlugins } from "./plugin-state";

const MAX_ANNOTATIONS_PER_PLUGIN = 1000;

const defaultDataRoot = (): string => join(LIFE_STATE_DIR, "plugin-data");

const entityKeyOf = (kind: EntityRefKind, id: string): string =>
  `${kind}:${id}`;

export const PluginAnnotationInputSchema = z
  .object({
    action: PluginAnnotationActionSchema.optional(),
    detail: z.string().min(1).max(4000).optional(),
    label: z.string().min(1).max(48),
    symbol: z.string().min(1).max(64).optional(),
    tone: PluginAnnotationToneSchema.optional(),
  })
  .strict();

export type PluginAnnotationInput = z.infer<typeof PluginAnnotationInputSchema>;

/** Path to the monotonic annotation mutation stamp (`$LIFE_STATE_DIR/plugin-data/annotations.stamp`). */
export function annotationsStampPath(dataRoot = defaultDataRoot()): string {
  return join(dataRoot, "annotations.stamp");
}

/** Reads the current annotation mutation sequence (`0` when absent or unreadable). Pure read-only. */
export function readAnnotationsStamp(dataRoot = defaultDataRoot()): number {
  try {
    const raw = readJsonIfThere<unknown>(annotationsStampPath(dataRoot));
    if (
      isObject(raw) &&
      typeof raw.seq === "number" &&
      Number.isInteger(raw.seq) &&
      raw.seq >= 0
    ) {
      return raw.seq;
    }
    return 0;
  } catch {
    return 0;
  }
}

function touchAnnotationsStamp(dataRoot: string): void {
  const next = readAnnotationsStamp(dataRoot) + 1;
  writeJson(annotationsStampPath(dataRoot), {
    at: clock().toISOString(),
    seq: next,
  });
}

/** Path to a plugin's persisted annotations file (`$LIFE_STATE_DIR/plugin-data/<id>/annotations.json`). */
export function pluginAnnotationsPath(
  id: string,
  dataRoot = defaultDataRoot()
): string {
  const pluginId = PluginId.parse(id);
  const target = join(dataRoot, pluginId, "annotations.json");
  const rel = pathInside(dataRoot, target);
  if (rel === null || rel === "") {
    throw new Error(
      `annotations path for plugin "${pluginId}" escapes data root`
    );
  }
  return target;
}

function readStoredMap(path: string): Record<string, unknown> {
  try {
    const raw = readJsonIfThere<unknown>(path);
    return isObject(raw) ? { ...raw } : {};
  } catch {
    return {};
  }
}

/**
 * Validates and atomically stores one plugin annotation with deterministic LRU eviction
 * (re-setting an existing key moves it to most-recent; inserting past 1000 evicts the oldest key).
 */
export function setPluginAnnotation(
  pluginId: string,
  entity: EntityRef,
  input: PluginAnnotationInput,
  dataRoot = defaultDataRoot()
): PluginAnnotation {
  const validId = PluginId.parse(pluginId);
  const validEntity = EntityRefSchema.parse(entity);
  const parsedInput = PluginAnnotationInputSchema.parse(input);
  const annotation = PluginAnnotationSchema.parse({
    ...(parsedInput.action !== undefined ? { action: parsedInput.action } : {}),
    ...(parsedInput.detail !== undefined ? { detail: parsedInput.detail } : {}),
    label: parsedInput.label,
    pluginId: validId,
    ...(parsedInput.symbol !== undefined ? { symbol: parsedInput.symbol } : {}),
    tone: parsedInput.tone ?? "neutral",
  });

  const path = pluginAnnotationsPath(validId, dataRoot);
  const stored = readStoredMap(path);
  const key = entityKeyOf(validEntity.kind, validEntity.id);
  const withoutKey = Object.entries(stored).filter(([k]) => k !== key);
  const keepCount = MAX_ANNOTATIONS_PER_PLUGIN - 1;
  const kept =
    withoutKey.length > keepCount
      ? withoutKey.slice(withoutKey.length - keepCount)
      : withoutKey;

  writeJson(path, Object.fromEntries([...kept, [key, annotation]]));
  touchAnnotationsStamp(dataRoot);
  return annotation;
}

/** Deletes one plugin annotation if present; returns true when removed. */
export function deletePluginAnnotation(
  pluginId: string,
  entity: EntityRef,
  dataRoot = defaultDataRoot()
): boolean {
  const validId = PluginId.parse(pluginId);
  const validEntity = EntityRefSchema.parse(entity);
  const path = pluginAnnotationsPath(validId, dataRoot);
  const stored = readStoredMap(path);
  const key = entityKeyOf(validEntity.kind, validEntity.id);
  if (!Object.hasOwn(stored, key)) {
    return false;
  }
  const next = Object.fromEntries(
    Object.entries(stored).filter(([k]) => k !== key)
  );
  writeJson(path, next);
  touchAnnotationsStamp(dataRoot);
  return true;
}

/**
 * Batch-reads annotations for `ids` of `kind` across all enabled plugins.
 * Reads each enabled plugin's `annotations.json` at most once per call and fast-paths when none exist.
 */
export function annotationsForEntities(
  kind: EntityRefKind,
  ids: readonly string[],
  pluginsDir?: string,
  dataRoot = defaultDataRoot()
): Map<string, PluginAnnotation[]> {
  const result = new Map<string, PluginAnnotation[]>();
  if (ids.length === 0) {
    return result;
  }
  const validKind = EntityRefKindSchema.parse(kind);
  const enabledPlugins = listInstalledPlugins(pluginsDir).filter(
    (p): p is typeof p & { id: string } =>
      p.enabled &&
      p.error === undefined &&
      p.id !== undefined &&
      p.capabilities?.includes("annotations") === true
  );
  if (enabledPlugins.length === 0) {
    return result;
  }

  const uniqueIds = [...new Set(ids)];
  for (const plugin of enabledPlugins) {
    const path = pluginAnnotationsPath(plugin.id, dataRoot);
    if (!existsSync(path)) {
      continue;
    }
    const stored = readStoredMap(path);
    for (const id of uniqueIds) {
      const key = entityKeyOf(validKind, id);
      if (!Object.hasOwn(stored, key)) {
        continue;
      }
      const parsed = PluginAnnotationSchema.safeParse(stored[key]);
      if (!parsed.success || parsed.data.pluginId !== plugin.id) {
        continue;
      }
      const list = result.get(id);
      if (list === undefined) {
        result.set(id, [parsed.data]);
      } else {
        list.push(parsed.data);
      }
    }
  }
  return result;
}
