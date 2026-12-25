import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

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
    detail: z.string().min(1).max(4000).optional(),
    label: z.string().min(1).max(48),
    symbol: z.string().min(1).max(64).optional(),
    tone: PluginAnnotationToneSchema.optional(),
  })
  .strict();

export type PluginAnnotationInput = z.infer<typeof PluginAnnotationInputSchema>;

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

/** Validates and atomically stores one plugin annotation (max 1000 entries per plugin). */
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
    ...(parsedInput.detail !== undefined ? { detail: parsedInput.detail } : {}),
    label: parsedInput.label,
    pluginId: validId,
    ...(parsedInput.symbol !== undefined ? { symbol: parsedInput.symbol } : {}),
    tone: parsedInput.tone ?? "neutral",
  });

  const path = pluginAnnotationsPath(validId, dataRoot);
  const stored = readStoredMap(path);
  const key = entityKeyOf(validEntity.kind, validEntity.id);
  if (
    !Object.hasOwn(stored, key) &&
    Object.keys(stored).length >= MAX_ANNOTATIONS_PER_PLUGIN
  ) {
    throw new Error(
      `plugin "${validId}" exceeded max ${MAX_ANNOTATIONS_PER_PLUGIN} annotations`
    );
  }

  writeJson(path, { ...stored, [key]: annotation });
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
      p.mode !== "invalid" &&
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
