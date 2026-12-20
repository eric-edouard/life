import { z } from "zod";

// The `life/signup/1` wire's checkable half (`WIRE.md` holds its words): what a Mac asks and what the relay answers,
// read by both sides from here. Shapes only: it imports nothing but zod (`scripts/gates/relay-wire.test.ts`).

export const BlockedReason = z.enum(["sign-in", "company", "reserved"]);
export type BlockedReason = z.infer<typeof BlockedReason>;

/** 3 to 30 of a-z, 0-9 and hyphen, no hyphen at either end. */
const SHAPE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

export const AddressLabel = z
  .string()
  .regex(SHAPE)
  .refine((name) => !name.includes("--"));

export const SignupRequest = z.object({
  accountUri: z.string().max(200),
  attestation: z.string().max(16_384),
  challenge: z.string().max(64),
  keyId: z.string().max(64),
  name: z.string().max(64).optional(),
  op: z.literal("signup"),
});
export type SignupRequest = z.infer<typeof SignupRequest>;

/** A Mac's request: anything else is refused before any rule runs. */
export const MacRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("challenge") }),
  z.object({ name: z.string().max(64), op: z.literal("check") }),
  SignupRequest,
  z
    .object({
      op: z.literal("alias"),
      original: AddressLabel,
      name: AddressLabel,
    })
    .strict(),
  z.object({ domain: z.string().max(253), op: z.literal("own-domain") }),
]);
export type MacRequest = z.infer<typeof MacRequest>;

const NameStatus = z.union([
  z.object({ status: z.literal("free") }).strict(),
  z
    .object({ status: z.literal("taken"), suggestions: z.array(z.string()) })
    .strict(),
  z.object({ status: z.literal("retired") }).strict(),
  z.object({ reason: BlockedReason, status: z.literal("blocked") }).strict(),
  z.object({ status: z.literal("malformed") }).strict(),
]);
export type NameStatus = z.infer<typeof NameStatus>;

/** The relay's one answer to a request. */
export const RelayAnswer = z.union([
  z.object({ challenge: z.string() }).strict(),
  NameStatus,
  z.object({ address: z.string(), name: z.string() }).strict(),
  z.object({ domain: z.string() }).strict(),
  z.object({ error: z.string() }).strict(),
]);
export type RelayAnswer = z.infer<typeof RelayAnswer>;
