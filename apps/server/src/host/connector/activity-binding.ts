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
export const ActivityDestination = z.strictObject({
  askId: z.uuid().optional(),
  token: z.string().regex(/^[0-9a-f]{32,512}$/i),
});
export const ActivityRegistration = ActivityDestination.extend({
  ...ActivityGeneration.shape,
  activityKey,
});

const Binding = ActivityGeneration.extend({
  activityKey: activityKey.optional(),
  grant: z.string(),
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

/** Called under the OAuth writer lock. Disabled generations retain only a floor against delayed registrations. */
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

/** Called only after checking live phone authority. Never reveal a key for another token or ask. */
export function readActivityRecipient(
  clientId: string,
  pairingId: string | undefined,
  target: Destination
) {
  const binding = readBinding(clientId, pairingId);
  const held = binding?.targets[targetOf(target)];
  if (
    binding?.activityKey === undefined ||
    !held ||
    (target.askId !== undefined && held.registered <= clock().getTime() - DAY)
  )
    return undefined;
  if (!same(held.digest, digestOf(target))) return { retired: true };
  return { activityKey: binding.activityKey, generation: binding.generation };
}

export function forgetActivityBinding(clientId: string) {
  try {
    rmSync(pathOf(clientId), { force: true });
  } catch {
    // The grant is already gone. Cleanup failure must not stop closing revoked Mac links.
    log("voice.write", { phase: "failed", what: "forgetActivityBinding" });
  }
}
