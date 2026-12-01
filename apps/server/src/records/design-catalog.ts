import { z } from "zod";
import bundled from "../../../lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json";
import { BLOCKS } from "./answer-blocks";

// The design catalog: what the phone draws, as data (`docs/glossary.md`, "design catalog"). The building blocks are
// fixed Swift (`Lifelog/DesignSystem/Blocks/`); this schema only arranges them and picks from each block's closed
// options. No free sizes or colours, no styling payload, no code. One copy of it: the bundled
// `design-catalog.json` in Kit's resources is what the phone ships and what this file checks (`bun run check`), so the
// two sides cannot drift.
//
// Its `blocks` is the building-block version the catalog needs: a phone that draws an older one keeps its last good
// catalog (`DesignCatalog.parsed`, Kit).

/** The building-block version this build draws. A catalog asking for a newer one is refused, never half drawn. */
export const BLOCKS_VERSION = 1;

/** A spacing step of `Metrics.Spacing`. */
const Gap = z.enum(["xs", "s", "m", "l", "xl"]);
/** A type step: four styles, two weights, each an existing step of the scale (no size of its own). */
const Style = z.enum(["title", "body", "secondary", "caption"]);
const Weight = z.enum(["regular", "strong"]);
/** Life's own marks (`Glyph.Mark`), never an SF Symbol: the design system draws with one set. */
const Mark = z.enum([
  "search",
  "mic",
  "send",
  "close",
  "fold",
  "offline",
  "mac",
  "open",
  "tick",
  "bubble",
  "calendar",
  "pin",
  "doc",
  "person",
  "undo",
  "back",
  "stop",
  "clock",
  "card",
  "wave",
  "life",
  "bank",
  "speak",
  "full",
  "paintbrush",
]);
/** The actions a component's data offers, fixed in Swift: the catalog can name one, never invent one. */
export const CATALOG_ACTIONS = ["open_maps", "answer", "open_ref"] as const;
const Action = z.enum(CATALOG_ACTIONS);

/** A text, or `$name` binding one of the component's params. */
const Text = z.string().trim().min(1).max(160);
const Children = (min: number, max: number): z.ZodArray<z.ZodTypeAny> =>
  z
    .array(z.lazy(() => Node))
    .min(min)
    .max(max);

const TextNode = z
  .object({
    block: z.literal("text"),
    style: Style.optional(),
    text: Text,
    weight: Weight.optional(),
  })
  .strict();
const Icon = z.object({ round: z.boolean().optional(), symbol: Mark }).strict();
const IconNode = z
  .object({ block: z.literal("icon") })
  .extend(Icon.shape)
  .strict();
const CardNode = z
  .object({
    block: z.literal("card"),
    children: Children(1, 8),
    tap: Action.optional(),
  })
  .strict();
const ListNode = z
  .object({
    block: z.literal("list_item"),
    children: Children(0, 4).optional(),
    icon: Icon.optional(),
    subtitle: Text.optional(),
    title: Text,
    trailing: z
      .object({ symbol: Mark.optional(), text: Text.optional() })
      .strict()
      .refine((t) => (t.symbol === undefined) !== (t.text === undefined), {
        message: "a trailing thing is a text or a mark",
      })
      .optional(),
  })
  .strict();
const StackNode = z
  .object({
    block: z.literal("stack"),
    children: Children(1, 12),
    gap: Gap.optional(),
  })
  .strict();
const RowNode = z
  .object({
    block: z.literal("row"),
    children: Children(1, 12),
    gap: Gap.optional(),
  })
  .strict();
/** The locked draft: no binding, no options. It draws the recipient, the exact text and the Send control itself. */
const DraftNode = z.object({ block: z.literal("draft") }).strict();

export const Node = z.discriminatedUnion("block", [
  TextNode,
  IconNode,
  CardNode,
  ListNode,
  StackNode,
  RowNode,
  DraftNode,
]);
export type CatalogNode = z.infer<typeof Node>;

/** A component's entry: its docs for an LLM (`description`, `params`, `example`, as the answer block catalog has) and
 * the tree it draws. One entry per answer block kind: the catalog arranges what the phone is given. */
export const CatalogEntry = z
  .object({
    description: z.string().trim().min(1).max(300),
    example: z.record(z.string(), Text),
    params: z.record(
      z.string(),
      z.object({ required: z.boolean(), type: z.literal("text") }).strict()
    ),
    tree: Node,
  })
  .strict();
export type CatalogEntry = z.infer<typeof CatalogEntry>;

export const Components = z.record(z.string(), CatalogEntry);
export type Components = z.infer<typeof Components>;

/** A text that is one slot binding (`$name`), and the param it names. */
const SLOT = /^\$([a-z][A-Za-z0-9]*)$/;

/** The slot a text binds, if it binds one. */
function slotOf(text: string | undefined) {
  return text === undefined ? undefined : SLOT.exec(text)?.[1];
}

/** Every `$name` a tree binds, and every `draft` it holds. */
function walk(
  node: CatalogNode,
  on: { draft: () => void; slot: (name: string) => void }
) {
  if (node.block === "draft") {
    on.draft();
  }
  for (const text of [
    "text" in node ? node.text : undefined,
    "title" in node ? node.title : undefined,
    "subtitle" in node ? node.subtitle : undefined,
  ]) {
    const slot = slotOf(text);
    if (slot) {
      on.slot(slot);
    }
  }
  for (const child of "children" in node ? (node.children ?? []) : []) {
    walk(child as CatalogNode, on);
  }
}

/**
 * Why a components map is not one the phone can draw (none when it can): a name that is not an answer block kind, a
 * tree that binds a param its entry does not declare or declares one it never binds, an example that does not fill
 * every param, or two `draft` blocks in one component (sending is one, never two).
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

function entryProblem(name: string, entry: CatalogEntry) {
  const declared = new Set(Object.keys(entry.params));
  const bound = new Set<string>();
  let drafts = 0;
  walk(entry.tree, {
    draft: () => {
      drafts += 1;
    },
    slot: (slot) => bound.add(slot),
  });
  for (const slot of bound) {
    if (!declared.has(slot)) {
      return `${name} binds $${slot}, which it does not declare`;
    }
  }
  for (const param of declared) {
    if (!bound.has(param)) {
      return `${name} declares ${param}, which its tree never binds`;
    }
    if (!entry.example[param]) {
      return `${name}'s example has no ${param}`;
    }
  }
  if (drafts > 1) {
    return `${name} holds ${drafts} draft blocks: a component sends one thing`;
  }
  return Object.keys(entry.example).find((k) => !declared.has(k))
    ? `${name}'s example fills a param it does not declare`
    : undefined;
}

/** A whole revision of the design catalog, validated at every persistence boundary. */
export const DesignCatalog = z
  .object({
    blocks: z.number().int().min(1).max(BLOCKS_VERSION),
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
