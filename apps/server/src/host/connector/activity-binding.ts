import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { readJsonIfThere } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { same, SECRET_DIRS, writePrivate } from "../../core/secret";

const activityKey = z
  .base64()
  .length(44)
  .refine((value) => {
    const key = Buffer.from(value, "base64");
    return key.length === 32 && key.toString("base64") === value;
  });
export const ActivityGeneration = z.strictObject({
  generation: z.int().positive(),
});
const ActivityDestination = z.strictObject({
  askId: z.uuid().optional(),
  token: z.string().regex(/^[0-9a-f]{32,512}$/i),
});
export const ActivityRegistration = ActivityDestination.extend({
  ...ActivityGeneration.shape,
  activityKey,
});

const Snapshot = z.strictObject({
  event: z.enum(["start", "update", "end"]),
  sequence: z.int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  askedAt: z.int().positive(),
});
export const ActivityAttempt = Snapshot.extend({
  token: ActivityDestination.shape.token,
  askId: z.uuid(),
  acceptedGeneration: ActivityGeneration.shape.generation.optional(),
  dismiss: z.literal(true).optional(),
  entry: z.int().positive().optional(),
  answerDigest: Snapshot.shape.digest.optional(),
});
const Receipt = Snapshot.extend({
  tokenDigest: z.string(),
  generation: ActivityGeneration.shape.generation,
  accepted: z.boolean(),
});
const Binding = ActivityGeneration.extend({
  activityKey: activityKey.optional(),
  grant: z.string(),
  receipts: z.record(z.uuid(), Receipt),
  targets: z.record(
    z.string(),
    z.strictObject({
      digest: z.string(),
      retired: z.array(z.string()),
      registered: z.number(),
    })
  ),
});
type Binding = z.infer<typeof Binding>;
type Destination = z.infer<typeof ActivityDestination>;
const pathOf = (clientId: string) =>
  join(SECRET_DIRS.activityBindings, sha256Hex(clientId));
const targetOf = ({ askId }: Destination) => askId?.toLowerCase() ?? "start";
const digestOf = ({ token }: Destination) => sha256Hex(token.toLowerCase());

function readBinding(clientId: string, pairingId: string | undefined) {
  const raw = readJsonIfThere<unknown>(pathOf(clientId));
  if (raw === undefined) return undefined;
  const binding = Binding.parse(raw);
  return binding.grant === sha256Hex(pairingId ?? "") ? binding : undefined;
}

/** Called under the OAuth writer lock. A disabled grant retains its generation and ordering receipts, never a key. */
export function replaceActivityBinding(
  clientId: string,
  pairingId: string | undefined,
  input:
    | z.infer<typeof ActivityRegistration>
    | z.infer<typeof ActivityGeneration>
): number | undefined {
  const current = readBinding(clientId, pairingId);
  const { generation } = input;
  if (current && generation < current.generation) return current.generation;
  const next: Binding = {
    generation,
    grant: sha256Hex(pairingId ?? ""),
    receipts: current?.receipts ?? {},
    targets: {},
  };
  if ("activityKey" in input) {
    const now = clock().getTime();
    if (current?.generation === generation) {
      if (
        current.activityKey === undefined ||
        !same(current.activityKey, input.activityKey)
      )
        return generation;
      // Voice drops activity tokens after a day. The start token has no such expiry.
      next.targets = Object.fromEntries(
        Object.entries(current.targets).filter(
          ([name, target]) => name === "start" || target.registered > now - DAY
        )
      );
    }
    next.activityKey = input.activityKey;
    const slot = targetOf(input);
    const digest = digestOf(input);
    const prior = next.targets[slot];
    // An earlier token update can finish after its replacement on the same connection.
    if (prior?.retired.includes(digest) === true) return generation;
    const retired = prior?.retired ?? [];
    if (prior && prior.digest !== digest) retired.push(prior.digest);
    next.targets[slot] = { digest, retired, registered: now };
  }
  writePrivate(pathOf(clientId), JSON.stringify(next));
  return undefined;
}

const dismissedPath = join(SECRET_DIRS.activityBindings, "dismissed");
const dismissed = z.record(z.string(), z.int().positive());
const readDismissed = () => {
  const saved = readJsonIfThere<unknown>(dismissedPath);
  return saved === undefined
    ? ({} as Record<string, number>)
    : dismissed.parse(saved);
};

/** Under the OAuth lock, before acknowledging deletion even if no phone has a token. */
export function recordActivityDeletion(askId: string) {
  const now = clock().getTime();
  const ids = readDismissed();
  const id = sha256Hex(askId.toLowerCase());
  if ((ids[id] ?? 0) > now - DAY) return;
  ids[id] = now;
  writePrivate(
    dismissedPath,
    JSON.stringify(
      Object.fromEntries(Object.entries(ids).filter(([, at]) => at > now - DAY))
    )
  );
}

/** Under the OAuth lock. Keep ordering outside the restorable voice snapshot. */
export function recordActivityAttempt(
  clientId: string,
  pairingId: string | undefined,
  attempt: z.infer<typeof ActivityAttempt>
) {
  const binding = readBinding(clientId, pairingId);
  const { event, sequence, digest, askedAt, acceptedGeneration } = attempt;
  const id = attempt.askId.toLowerCase();
  const held = binding?.targets[event === "start" ? "start" : id];
  const cutoff = clock().getTime() - DAY;
  if (
    binding?.activityKey === undefined ||
    !held ||
    askedAt <= cutoff ||
    (event !== "start" && held.registered <= cutoff)
  )
    return undefined;
  if (!same(held.digest, digestOf(attempt))) return { retired: true };
  const deleted = readDismissed()[sha256Hex(id)] !== undefined;
  if (deleted && !attempt.dismiss) return { deleted: true };
  if (
    deleted !== (attempt.dismiss === true) ||
    (deleted && event !== "end") ||
    deleted !== (sequence === Number.MAX_SAFE_INTEGER)
  )
    return undefined;
  const prior = binding.receipts[id];
  if (
    deleted &&
    prior?.event === "end" &&
    prior.askedAt === askedAt &&
    prior.generation === binding.generation &&
    prior.tokenDigest === held.digest &&
    prior.accepted
  )
    return { accepted: true };
  const matches =
    prior?.sequence === sequence &&
    prior.digest === digest &&
    prior.event === event &&
    prior.askedAt === askedAt;
  if (
    prior &&
    !matches &&
    (prior.sequence >= sequence ||
      prior.askedAt !== askedAt ||
      (prior.event === "end" && !deleted) ||
      event === "start")
  )
    return undefined;
  const { generation, activityKey } = binding;
  const exact =
    matches &&
    prior.generation === generation &&
    prior.tokenDigest === held.digest;
  if (
    acceptedGeneration !== undefined &&
    (!exact || acceptedGeneration !== generation)
  )
    return undefined;
  if (exact && prior.accepted) return { accepted: true };
  const accepted = acceptedGeneration !== undefined;
  if (!exact || accepted) {
    binding.receipts = Object.fromEntries(
      Object.entries(binding.receipts).filter(
        ([, receipt]) => receipt.askedAt > cutoff
      )
    );
    binding.receipts[id] = {
      event,
      sequence,
      digest,
      askedAt,
      tokenDigest: held.digest,
      generation,
      accepted,
    };
    writePrivate(pathOf(clientId), JSON.stringify(binding));
  }
  return accepted ? { accepted: true } : { activityKey, generation };
}

export function forgetActivityBinding(clientId: string) {
  try {
    rmSync(pathOf(clientId), { force: true });
  } catch {
    // The grant is already gone. Cleanup failure must not stop closing revoked Mac links.
    log("voice.write", { phase: "failed", what: "forgetActivityBinding" });
  }
}
