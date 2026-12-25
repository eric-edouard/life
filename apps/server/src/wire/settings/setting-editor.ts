import { z } from "zod";

import { SOURCE_NAMES, SourceName } from "../../core/source-name";

/** An editable value's shape, derived from its validator, never a second validator. */
export interface SettingEditor {
  choices?: string[];
  fields?: {
    key: string;
    label: string;
    required: boolean;
    editor: SettingEditor;
  }[];
  items?: SettingEditor;
  keys?: string[];
  kind:
    | "text"
    | "number"
    | "boolean"
    | "object"
    | "map"
    | "list"
    | "choice"
    | "union";
  variants?: SettingEditor[];
}

/** JSON Schema is Zod's public schema projection; refinements remain enforced by change_setting. */
export function editorOf(value: z.ZodType): SettingEditor {
  const editor = fromSchema(
    z.toJSONSchema(value, { unrepresentable: "any" }) as Schema
  );
  if (
    editor.kind === "map" &&
    editor.keys === undefined &&
    value instanceof z.ZodRecord &&
    value.keyType === SourceName
  ) {
    return { ...editor, keys: [...SOURCE_NAMES] };
  }
  return editor;
}
interface Schema {
  additionalProperties?: Schema | boolean;
  anyOf?: Schema[];
  const?: string;
  enum?: string[];
  items?: Schema;
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  propertyNames?: { enum?: string[] };
  required?: string[];
  type?: string;
}
const CAMEL_WORD = /([a-z])([A-Z])/g;
const FIRST_LETTER = /^./;
const FIELD_LABELS: Record<string, string> = {
  configDir: "Configuration folder",
  ui: "UI",
  url: "URL",
};
const labelOf = (key: string) =>
  FIELD_LABELS[key] ??
  key
    .replace(CAMEL_WORD, "$1 $2")
    .replace(FIRST_LETTER, (s) => s.toUpperCase());
function fromSchema(s: Schema): SettingEditor {
  const variants = s.oneOf ?? s.anyOf;
  if (variants) {
    return { kind: "union", variants: variants.map(fromSchema) };
  }
  if (s.enum || s.const !== undefined) {
    return { choices: s.enum ?? [s.const as string], kind: "choice" };
  }
  if (s.type === "object") {
    if (s.properties) {
      return {
        fields: Object.entries(s.properties)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, field]) => ({
            editor: fromSchema(field),
            key,
            label: labelOf(key),
            required: s.required?.includes(key) ?? false,
          })),
        kind: "object",
      };
    }
    return {
      items:
        typeof s.additionalProperties === "object"
          ? fromSchema(s.additionalProperties)
          : { kind: "text" },
      ...(s.propertyNames?.enum !== undefined
        ? { keys: s.propertyNames.enum }
        : {}),
      kind: "map",
    };
  }
  if (s.type === "array") {
    return { items: fromSchema(s.items ?? {}), kind: "list" };
  }
  if (s.type === "boolean") {
    return { kind: "boolean" };
  }
  if (s.type === "number" || s.type === "integer") {
    return { kind: "number" };
  }
  return { kind: "text" };
}
