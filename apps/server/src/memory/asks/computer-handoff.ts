import { join } from "node:path";

import { z } from "zod";

import { readJson } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { ACCESS_CHECKS } from "../../wire/integration";
import { SETUP_PAGES } from "../../wire/settings/mac-step-catalog";
import { AccessStatus } from "./access";

// Computer handoffs (`BUILD-PLAN.md` S6, `SHARED-RULES.md` §2 & §12): steps the owner sent from his phone
// ("Show on my computer") to Life's menu bar on his Mac (or Windows tray). Stored as machine state under
// `LIFE_STATE_DIR`, never memory: Life opens no app, permission prompt or System Settings pane on its own;
// the menu bar acknowledges holding the step back to the phone, and opens its flow only when he clicks it there.

/** Machine state, not memory: rewritten whole when a handoff is placed, acknowledged or cleared. */
export const COMPUTER_HANDOFFS = join(LIFE_STATE_DIR, "computer-handoffs.json");

/** What Life's menu bar opens only when he clicks the handed-off step on his computer. */
export const ComputerHandoffAction = z.discriminatedUnion("kind", [
  z
    .object({
      check: z.enum(ACCESS_CHECKS),
      kind: z.literal("access"),
      status: AccessStatus,
    })
    .strict(),
  z.object({ kind: z.literal("messages-automation") }).strict(),
  z
    .object({
      kind: z.literal("network-sign-in"),
      label: z.string().min(1),
      network: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("setup-page"),
      page: z.enum(SETUP_PAGES),
    })
    .strict(),
  z.object({ kind: z.literal("none") }).strict(),
]);
export type ComputerHandoffAction = z.infer<typeof ComputerHandoffAction>;

/** One live step shown inside a multi-step computer handoff in Life's menu bar. */
export const ComputerHandoffStep = z
  .object({
    check: z.enum(ACCESS_CHECKS),
    status: AccessStatus,
    text: z.string().min(1),
  })
  .strict();
export type ComputerHandoffStep = z.infer<typeof ComputerHandoffStep>;

/** One active step placed in Life's menu bar from the phone. */
export const ComputerHandoff = z
  .object({
    acknowledgedAt: z.string().nullable(),
    action: ComputerHandoffAction,
    detail: z.string().optional(),
    id: z.string().min(1),
    requestedAt: z.string(),
    steps: z.array(ComputerHandoffStep).optional(),
    title: z.string().min(1),
  })
  .strict();
export type ComputerHandoff = z.infer<typeof ComputerHandoff>;

const ComputerHandoffList = z.array(ComputerHandoff);

/** Where Life shows a handed-off step on the owner's desktop (`menu-bar` on macOS, `tray` on Windows). */
export type DesktopSurface = "menu-bar" | "tray";

/** Desktop surface for this host: `tray` on Windows, `menu-bar` on macOS. Pure. */
export const desktopSurfaceOf = (isWindows = WINDOWS): DesktopSurface =>
  isWindows ? "tray" : "menu-bar";

/** What the phone reads for an open card or answer result: whether Life's desktop surface has acknowledged the step. */
export const ComputerHandoffSummarySchema = z
  .object({
    acknowledgedAt: z.string().nullable(),
    id: z.string().min(1),
    nextStep: z.string().min(1).optional(),
    requestedAt: z.string(),
    state: z.enum(["pending", "shown"]),
    title: z.string().min(1),
  })
  .strict();
export type ComputerHandoffSummary = z.infer<
  typeof ComputerHandoffSummarySchema
>;

/** Active computer handoffs as last written; empty when none are waiting or the file is unreadable. */
export const readComputerHandoffs = (): ComputerHandoff[] =>
  ComputerHandoffList.safeParse(readJson(COMPUTER_HANDOFFS)).data ?? [];

/** Active computer handoff for card `id`, if one is currently queued or shown in Life's menu bar. */
export const readComputerHandoff = (id: string): ComputerHandoff | undefined =>
  readComputerHandoffs().find((h) => h.id === id);

/** The phone-facing summary of a computer handoff: `shown` once the desktop surface acknowledged it, else `pending`. Pure. */
export const handoffSummaryOf = (
  h: Pick<
    ComputerHandoff,
    "acknowledgedAt" | "detail" | "id" | "requestedAt" | "steps" | "title"
  >
): ComputerHandoffSummary => {
  const hasSteps = h.steps !== undefined && h.steps.length > 0;
  const nextStep =
    hasSteps && h.detail !== undefined && h.detail !== ""
      ? h.detail
      : undefined;
  return {
    acknowledgedAt: h.acknowledgedAt,
    id: h.id,
    ...(nextStep === undefined ? {} : { nextStep }),
    requestedAt: h.requestedAt,
    state: h.acknowledgedAt === null ? "pending" : "shown",
    title: h.title,
  };
};

/** Platform-appropriate confirmation line once the computer's menu bar / tray acknowledges a handoff. Pure. */
export const computerHandoffShownLine = (isWindows = WINDOWS): string =>
  isWindows
    ? "Shown on your computer"
    : "Shown in Life's menu bar on your computer";

/** Stable short digest of the current handoff list for conditional long-poll (`GET /status/handoffs`). Pure. */
export const computerHandoffsVersionOf = (
  handoffs: readonly ComputerHandoff[]
): string => sha256Hex(JSON.stringify(handoffs)).slice(0, 16);
