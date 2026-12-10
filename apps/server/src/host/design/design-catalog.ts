import { z } from "zod";
import bundled from "../../../../voice/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json";
import lifeCatalog from "../../../../voice/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json";
import { BLOCKS } from "../../wire/answer-blocks";

// The design catalog: what the phone draws, as standard A2UI v1.0 templates (`docs/glossary.md`, "design catalog").
// `life-catalog.json` is the single canonical schema for allowed components, semantic tokens (`role`, `gap`, `tone`),
// closed Life glyphs and actions — read by both this server validator and the iOS app so neither side can drift.
// No raw sizes, hex colors, padding pixels, or draft/send surfaces ever cross the wire.

/** Building-block version from the canonical A2UI v1.0 catalog (`life-catalog.json`). */
export const BLOCKS_VERSION = lifeCatalog.blocks;

/** Closed A2UI v1.0 component allowlist drawn by `LifeA2UICatalog`. */
export const A2UI_COMPONENTS = Object.keys(lifeCatalog.components);

/** Closed actions a catalog component may fire: fixed in Swift, never invented in JSON. */
export const CATALOG_ACTIONS = lifeCatalog.actions as [string, ...string[]];

const A2UI_ICONS = lifeCatalog.icons as [string, ...string[]];
const TEXT_ROLES = lifeCatalog.tokens.textRoles as [string, ...string[]];
const GAPS = lifeCatalog.tokens.gaps as [string, ...string[]];
const TONES = lifeCatalog.tokens.tones as [string, ...string[]];

const Id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const TextValue = z.string().trim().min(1).max(160);
const PathRef = z
  .object({ "@path": z.string().regex(/^\/[a-z][A-Za-z0-9]*$/) })
  .strict();
const BoundString = z.union([TextValue, PathRef]);
const Align = z.enum(["start", "center", "end", "stretch"]);
const Justify = z.enum([
  "start",
  "center",
  "end",
  "spaceBetween",
  "spaceAround",
  "spaceEvenly",
  "stretch",
]);
const Weight = z.number().positive().max(12).optional();
const Action = z
  .object({
    event: z
      .object({
        context: z.record(z.string(), BoundString).optional(),
        name: z.enum(CATALOG_ACTIONS),
      })
      .strict(),
  })
  .strict();

const TextNode = z
  .object({
    component: z.literal("Text"),
    id: Id,
    role: z.enum(TEXT_ROLES).optional(),
    text: BoundString,
    variant: z.enum(["body", "caption"]).optional(),
    weight: Weight,
  })
  .strict();

const IconNode = z
  .object({
    component: z.literal("Icon"),
    id: Id,
    name: z.enum(A2UI_ICONS),
    weight: Weight,
  })
  .strict();

const BadgeNode = z
  .object({
    component: z.literal("Badge"),
    id: Id,
    text: BoundString,
    tone: z.enum(TONES).optional(),
    weight: Weight,
  })
  .strict();

const FaceNode = z
  .object({
    component: z.literal("Face"),
    id: Id,
    initials: BoundString,
    size: z.enum(["row", "profile"]).optional(),
    weight: Weight,
  })
  .strict();

const CardNode = z
  .object({
    child: Id,
    component: z.literal("Card"),
    id: Id,
    weight: Weight,
  })
  .strict();

const ButtonNode = z
  .object({
    action: Action,
    child: Id,
    component: z.literal("Button"),
    id: Id,
    variant: z.enum(["primary", "default", "borderless"]).optional(),
    weight: Weight,
  })
  .strict();

const ContainerFields = {
  align: Align.optional(),
  children: z.array(Id).min(1).max(16),
  gap: z.enum(GAPS).optional(),
  id: Id,
  justify: Justify.optional(),
  weight: Weight,
};

const RowNode = z
  .object({ component: z.literal("Row"), ...ContainerFields })
  .strict();
const ColumnNode = z
  .object({ component: z.literal("Column"), ...ContainerFields })
  .strict();
const DividerNode = z
  .object({
    axis: z.enum(["horizontal", "vertical"]).optional(),
    component: z.literal("Divider"),
    id: Id,
  })
  .strict();

const ImageNode = z
  .object({
    component: z.literal("Image"),
    fit: z.enum(["contain", "cover", "fill", "none", "scaleDown"]).optional(),
    id: Id,
    url: BoundString,
    variant: z
      .enum([
        "icon",
        "avatar",
        "smallFeature",
        "mediumFeature",
        "largeFeature",
        "header",
      ])
      .optional(),
    weight: Weight,
  })
  .strict();

const ProgressNode = z
  .object({
    component: z.literal("Progress"),
    id: Id,
    tone: z.enum(TONES).optional(),
    value: z.union([z.number().min(0).max(1), PathRef]),
    weight: Weight,
  })
  .strict();

export const A2UINode = z.discriminatedUnion("component", [
  BadgeNode,
  ButtonNode,
  CardNode,
  ColumnNode,
  DividerNode,
  FaceNode,
  IconNode,
  ImageNode,
  ProgressNode,
  RowNode,
  TextNode,
]);
export type A2UINode = z.infer<typeof A2UINode>;

/** One component of the catalog: docs for an LLM, example data, and an A2UI v1.0 component list rooted at `root`. */
export const CatalogEntry = z
  .object({
    a2ui: z.array(A2UINode).min(1).max(48),
    description: z.string().trim().min(1).max(300),
    example: z.record(z.string(), TextValue),
    params: z.record(
      z.string(),
      z.object({ required: z.boolean(), type: z.literal("text") }).strict()
    ),
  })
  .strict();
export type CatalogEntry = z.infer<typeof CatalogEntry>;

export const Components = z.record(z.string(), CatalogEntry);
export type Components = z.infer<typeof Components>;

/** Every `/param` path bound by an A2UI component list. */
function bindingsOf(nodes: A2UINode[]): Set<string> {
  const bound = new Set<string>();
  const record = (value: z.infer<typeof BoundString> | undefined) => {
    if (value && typeof value === "object" && "@path" in value) {
      bound.add(value["@path"].slice(1));
    }
  };
  for (const node of nodes) {
    if (node.component === "Text" || node.component === "Badge") {
      record(node.text);
    } else if (node.component === "Face") {
      record(node.initials);
    } else if (node.component === "Image") {
      record(node.url);
    } else if (
      node.component === "Progress" &&
      typeof node.value === "object"
    ) {
      bound.add(node.value["@path"].slice(1));
    } else if (node.component === "Button" && node.action.event.context) {
      for (const value of Object.values(node.action.event.context)) {
        record(value);
      }
    }
  }
  return bound;
}

/**
 * Why a components map is not one the phone can draw (none when it can): an unknown answer block kind, missing `root`
 * or dangling child reference, duplicate component ids, a `@path` binding a param not declared or a declared param
 * never bound, or an example that does not match every declared param.
 */
export function componentsProblem(components: Components): string | undefined {
  for (const [name, entry] of Object.entries(components)) {
    if (!Object.hasOwn(BLOCKS, name)) {
      return `${name} is not an answer block kind`;
    }
    const problem = entryProblem(name, entry);
    if (problem) {
      return problem;
    }
  }
  return undefined;
}

function childRefsOf(node: A2UINode): string[] {
  if ("children" in node) {
    return node.children;
  }
  if ("child" in node) {
    return [node.child];
  }
  return [];
}

function structureProblem(name: string, nodes: A2UINode[]): string | undefined {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) {
      return `${name} repeats component id ${node.id}`;
    }
    ids.add(node.id);
  }
  if (!ids.has("root")) {
    return `${name} has no root component`;
  }
  for (const node of nodes) {
    for (const ref of childRefsOf(node)) {
      if (!ids.has(ref)) {
        return `${name} references missing child ${ref}`;
      }
    }
  }
  return undefined;
}

function entryProblem(name: string, entry: CatalogEntry) {
  const structure = structureProblem(name, entry.a2ui);
  if (structure) {
    return structure;
  }
  const declared = new Set(Object.keys(entry.params));
  const bound = bindingsOf(entry.a2ui);
  for (const slot of bound) {
    if (!declared.has(slot)) {
      return `${name} binds /${slot}, which it does not declare`;
    }
  }
  for (const param of declared) {
    if (!bound.has(param)) {
      return `${name} declares ${param}, which its template never binds`;
    }
    if (!entry.example[param]) {
      return `${name}'s example has no ${param}`;
    }
  }
  return Object.keys(entry.example).find((k) => !declared.has(k))
    ? `${name}'s example fills a param it does not declare`
    : undefined;
}

/** A whole revision of the design catalog, validated at every persistence boundary. */
export const DesignCatalog = z
  .object({
    blocks: z.number().int().min(BLOCKS_VERSION).max(BLOCKS_VERSION),
    components: Components,
  })
  .strict()
  .superRefine(({ components }, ctx) => {
    const problem = componentsProblem(components);
    if (problem) {
      ctx.addIssue({ code: "custom", message: problem });
    }
  });

/** The bundled catalog: what the phone ships and the check validates. */
export const bundledCatalog = DesignCatalog.parse(bundled);
