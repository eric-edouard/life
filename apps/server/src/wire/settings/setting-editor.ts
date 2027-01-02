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
    Schema.parse(z.toJSONSchema(value, { unrepresentable: "any" }))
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
type SchemaLiteral = string | number | boolean;
interface SchemaShape {
  additionalProperties?: SchemaShape | boolean;
  anyOf?: SchemaShape[];
  const?: SchemaLiteral;
  enum?: SchemaLiteral[];
  items?: SchemaShape;
  oneOf?: SchemaShape[];
  properties?: Record<string, SchemaShape>;
  propertyNames?: { enum?: string[] };
  required?: string[];
  type?: string;
}
const SchemaLiteralSchema = z.union([z.string(), z.number(), z.boolean()]);
const Schema: z.ZodType<SchemaShape> = z.lazy(() =>
  z.object({
    additionalProperties: z.union([Schema, z.boolean()]).optional(),
    anyOf: z.array(Schema).optional(),
    const: SchemaLiteralSchema.optional(),
    enum: z.array(SchemaLiteralSchema).optional(),
    items: Schema.optional(),
    oneOf: z.array(Schema).optional(),
    properties: z.record(z.string(), Schema).optional(),
    propertyNames: z
      .object({ enum: z.array(z.string()).optional() })
      .optional(),
    required: z.array(z.string()).optional(),
    type: z.string().optional(),
  })
);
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
function fromSchema(s: SchemaShape): SettingEditor {
  const variants = s.oneOf ?? s.anyOf;
  if (variants) {
    return { kind: "union", variants: variants.map(fromSchema) };
  }
  if (s.enum) {
    return { choices: s.enum.map(String), kind: "choice" };
  }
  if (s.const !== undefined) {
    return { choices: [String(s.const)], kind: "choice" };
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
