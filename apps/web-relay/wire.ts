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

export const AppleProof = z
  .object({
    attestation: z.string().max(16_384),
    challenge: z.string().max(64),
    keyId: z.string().max(64),
  })
  .strict();
export type AppleProof = z.infer<typeof AppleProof>;

export const AndroidProof = z
  .object({
    chain: z
      .array(z.string().max(12_000))
      .min(2)
      .max(6)
      .refine((c) => c.reduce((n, s) => n + s.length, 0) <= 15_360),
    challenge: z.string().max(64),
    kind: z.literal("android"),
  })
  .strict();
export type AndroidProof = z.infer<typeof AndroidProof>;

export const Proof = z.union([AppleProof, AndroidProof]);
export type Proof = z.infer<typeof Proof>;

const SignupBase = z.object({
  accountUri: z.string().max(200),
  name: z.string().max(64).optional(),
  op: z.literal("signup"),
});

export const SignupRequest = z.union([
  SignupBase.extend(AppleProof.shape).strict(),
  SignupBase.extend(AndroidProof.shape).strict(),
]);
export type SignupRequest = z.infer<typeof SignupRequest>;

export const TransferRequest = z
  .object({
    accountUri: z.string().max(200),
    epoch: z.number().int().min(0),
    issuedAt: z.number().int().min(0),
    name: AddressLabel,
    nonce: z.string().min(16).max(64),
    fromMacId: z.string().regex(/^[0-9a-f]{64}$/),
    op: z.literal("transfer"),
    signature: z.string().min(1).max(128),
  })
  .strict();
export type TransferRequest = z.infer<typeof TransferRequest>;

/** A Mac's request: anything else is refused before any rule runs. */
export const MacRequest = z.union([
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
  TransferRequest,
  z.object({ op: z.literal("transfer-cancel") }).strict(),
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
  z
    .object({
      address: z.string(),
      epoch: z.number().int().min(0).optional(),
      name: z.string(),
    })
    .strict(),
  z.object({ domain: z.string() }).strict(),
  z.object({ epoch: z.number().int().min(0) }).strict(),
  z.object({ error: z.string() }).strict(),
]);
export type RelayAnswer = z.infer<typeof RelayAnswer>;
