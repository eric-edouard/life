import { z } from "zod";

import { isSafeSvgPath, MAX_PLUGIN_ICON_PATH_LENGTH } from "./plugin-icon";

// An integration is anything a user turns on that needs something from them to work: a source, a messaging network,
// Google, the AI, the voice engine, the pendant, the way the phone reaches the host. It is not the connector (Life's MCP
// server, which keeps that name), an output (`core/outputs.ts`) or an add-on (`core/add-ons.ts`), which are settings with
// no step for the user (`docs/plans/2026-11-28-packaging/spec.md`, section 1).

/** What Life checks silently for an access card's step: a permission of Life's, Full Disk Access, or free disk space. A permission requirement is Full Disk Access alone. */
export const ACCESS_CHECKS = [
  "accessibility",
  "automation",
  "calendars",
  "contacts",
  "disk_free",
  "full_disk_access",
  "photos",
  "reminders",
  "screen_recording",
] as const;
export type AccessCheck = (typeof ACCESS_CHECKS)[number];

/** What an integration takes, in the order the user meets it; whether each is done is worked out when read, never stored. Not a card's need (`memory/asks/needs.ts`). */
export type Requirement =
  | { kind: "permission"; check: "full_disk_access" }
  | {
      kind: "sign_in";
      with: "google" | "network" | "claude" | "codex";
    }
  | { kind: "key"; name: string; opens: string; optional?: true }
  | { kind: "credits"; with: "openrouter" }
  | { kind: "install"; what: "claude_code" | "codex" }
  | { kind: "device"; what: "pendant" | "phone" };

/** Optional visual metadata for an integration, sent over the wire so clients can render built-in or plugin sources without client-side changes. */
export interface IntegrationAppearance {
  accent?: string | { dark: string; light: string };
  /** Server-resolved 24x24 SVG path strings for native rendering across clients. */
  iconPaths?: string[];
  /** Optional custom 24x24 SVG path string declared by a plugin. */
  path?: string;
  symbol?: string;
}

/** An integration's static terms, on its registry entry (a source's `Descriptor`, a `NETWORKS` entry, a `PROVIDERS` entry): what it is good for, what leaves the computer, and what it takes that no other field of the entry already says. */
export interface IntegrationTerms {
  privacy: string;
  requirements: readonly Requirement[];
  value: { answer: string; ask: string };
}

const RequirementSchema = z.discriminatedUnion("kind", [
  z.object({
    check: z.literal("full_disk_access"),
    kind: z.literal("permission"),
  }),
  z.object({
    kind: z.literal("sign_in"),
    with: z.enum(["google", "network", "claude", "codex"]),
  }),
  z.object({
    kind: z.literal("key"),
    name: z.string().min(1),
    opens: z.string().min(1),
    optional: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal("credits"), with: z.literal("openrouter") }),
  z.object({
    kind: z.literal("install"),
    what: z.enum(["claude_code", "codex"]),
  }),
  z.object({ kind: z.literal("device"), what: z.enum(["pendant", "phone"]) }),
]);

export const IntegrationTermsSchema = z.object({
  privacy: z.string().min(1),
  requirements: z.array(RequirementSchema),
  value: z.object({
    answer: z.string().min(1),
    ask: z.string().min(1),
  }),
});

const HexColour = z.string().regex(/^#[0-9a-f]{6}$/i);
const ColourPair = z.union([
  HexColour,
  z.object({ dark: HexColour, light: HexColour }),
]);

export const IntegrationAppearanceSchema = z.object({
  accent: ColourPair.optional(),
  path: z
    .string()
    .trim()
    .min(1)
    .max(MAX_PLUGIN_ICON_PATH_LENGTH)
    .refine(isSafeSvgPath, "invalid SVG path")
    .optional(),
  symbol: z.string().min(1).max(64).optional(),
});
