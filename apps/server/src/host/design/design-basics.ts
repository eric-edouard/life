import { z } from "zod";

import definitions from "../../../../ios/LifeWire/Sources/LifeWire/Resources/design-basics.json" with { type: "json" };

const Basic = z.object({
  choices: z.array(z.string()).optional(),
  default: z.string(),
  description: z.string(),
  hexPair: z.boolean().optional(),
  max: z.number().optional(),
  min: z.number().optional(),
});

export const designBasics = z.record(z.string(), Basic).parse(definitions);
export const defaultBasics = Object.fromEntries(
  Object.entries(designBasics).map(([name, basic]) => [name, basic.default])
);

export function designListOf(basics: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(designBasics).map(([key, basic]) => [
      key,
      { ...basic, value: basics[key] },
    ])
  );
}

const HEX_PAIR = /^#[0-9a-f]{6}\/#[0-9a-f]{6}$/i;
const DECIMAL = /^\d+(?:\.\d+)?$/;

export function checkDesignBasic(name: string, value: string) {
  const basic = designBasics[name];
  if (!(Object.hasOwn(designBasics, name) && basic)) {
    throw new Error(`Unknown basic: ${name}. Run design list.`);
  }
  if (basic.choices) {
    if (
      basic.choices.includes(value) ||
      (basic.hexPair === true && HEX_PAIR.test(value))
    ) {
      return;
    }
    throw new Error(
      `${name} allows ${basic.choices.join(", ")}${basic.hexPair === true ? ", or #RRGGBB/#RRGGBB (light/dark)" : ""}.`
    );
  }
  const n = Number(value);
  if (
    !(DECIMAL.test(value) && Number.isFinite(n)) ||
    n < (basic.min ?? 0) ||
    n > (basic.max ?? 0)
  ) {
    throw new Error(
      `${name} must be a number between ${basic.min} and ${basic.max}.`
    );
  }
}

const SetBasic = z.object({
  kind: z.literal("set"),
  name: z.string(),
  value: z.string(),
});
export const DesignChange = z.discriminatedUnion("kind", [
  SetBasic,
  z.object({ kind: z.literal("resetAll") }),
  z.object({ kind: z.literal("undo") }),
]);
export type DesignChange = z.infer<typeof DesignChange>;

export const DesignRevision = z.discriminatedUnion("kind", [
  SetBasic.extend({ previous: z.string() }),
  z.object({
    kind: z.literal("resetAll"),
    previous: z.record(z.string(), z.string()),
    values: z.record(z.string(), z.string()),
  }),
  z.object({ kind: z.literal("undo") }),
]);
export type DesignRevision = z.infer<typeof DesignRevision>;
