import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import { MACHINE_DIR } from "../../core/platform";

// What a move brought to this computer and what of it failed, kept until its list is finished (`move-summary.ts`), so a
// failure is still said after a restart. Beside `move-parked.json`: this computer's own, never exported. No secret.

/** The parts the encrypted handoff carries (`move-handoff.ts`), each applied on its own. */
export const HandoffPart = z.enum([
  "address",
  "apps",
  "liveVoice",
  "openrouter",
]);
export type HandoffPart = z.infer<typeof HandoffPart>;

/** What the old computer used that no backup holds: plain facts, never what signs it in. */
export const MoveUsed = z.object({
  connectedLives: z.boolean(),
  onePassword: z.boolean(),
  phone: z.boolean(),
  /** The names of the keys its plugins held, each `<plugin>/<KEY>`. */
  plugins: z.array(z.string()),
});
export type MoveUsed = z.infer<typeof MoveUsed>;

export const MoveReceipt = z.object({
  /** The web address on its way here. */
  address: z.string().optional(),
  /** What was carried and didn't make it. */
  failed: z.array(HandoffPart),
  /** `none`: the old computer never prepared, so nothing beside the backup was carried. */
  /** What this computer had before the move: it never stands for a part that didn't make it. */
  had: z.object({ address: z.string().optional(), apps: z.array(z.string()) }),
  handoff: z.enum(["none", "read", "unreadable"]),
  restoredAt: z.string(),
  /** None when the old computer couldn't say. */
  used: MoveUsed.optional(),
  version: z.literal(1),
  voice: z.boolean(),
});
export type MoveReceipt = z.infer<typeof MoveReceipt>;

const receiptIn = (machineDir: string) => join(machineDir, "move-receipt.json");

export const readMoveReceipt = (
  machineDir = MACHINE_DIR
): MoveReceipt | null => {
  const parsed = MoveReceipt.safeParse(readJson(receiptIn(machineDir)));
  return parsed.success ? parsed.data : null;
};

export const writeMoveReceipt = (
  receipt: MoveReceipt,
  machineDir = MACHINE_DIR
): void => writeJson(receiptIn(machineDir), receipt);

/** What a service answered to the sign-in saved here; `unknown`: it couldn't be asked. */
const SignInAnswer = z.enum(["refused", "unknown", "works"]);
export type SignInAnswer = z.infer<typeof SignInAnswer>;

/** 1Password's last answer while the list shows, for the sign-in saved at `savedAt`: each asking counts against its daily limit. */
const OnePasswordAnswer = z.object({
  askedAt: z.number(),
  savedAt: z.number(),
  state: SignInAnswer,
});
export type OnePasswordAnswer = z.infer<typeof OnePasswordAnswer>;

const onePasswordAnswerIn = (machineDir: string) =>
  join(machineDir, "move-one-password.json");

export const readOnePasswordAnswer = (
  machineDir = MACHINE_DIR
): OnePasswordAnswer | undefined =>
  OnePasswordAnswer.safeParse(readJson(onePasswordAnswerIn(machineDir))).data;

export const writeOnePasswordAnswer = (
  answer: OnePasswordAnswer,
  machineDir = MACHINE_DIR
): void => writeJson(onePasswordAnswerIn(machineDir), answer);

/** The list is finished: nothing of the move is left to say. */
export const removeMoveReceipt = (machineDir = MACHINE_DIR): void => {
  rmSync(receiptIn(machineDir), { force: true });
  rmSync(onePasswordAnswerIn(machineDir), { force: true });
};
