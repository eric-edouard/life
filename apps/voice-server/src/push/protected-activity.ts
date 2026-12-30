import { createCipheriv, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import type { Pusher, PushResponse } from "@life/push-relay/apns-request";
import type {
  LifeActivityPush,
  SealedActivityPush,
} from "@life/push-relay/push";
import { z } from "zod";

const binding = z
  .object({
    paired: z.literal(true),
    generation: z.int().positive(),
    activityKey: z.base64().length(44),
  })
  .strict();

export type ActivitySender = (
  token: string,
  push: LifeActivityPush,
  recipient: { clientId: string; sequence: number; current: () => boolean }
) => Promise<PushResponse>;

/** Seal only at dispatch. Never persist a packet for a later retry. */
export function sealActivity(
  push: LifeActivityPush,
  key: Buffer,
  generation: number,
  sequence: number
): SealedActivityPush {
  const { event, kind, priority, staleAt, stays } = push;
  const clear = Buffer.from(JSON.stringify(push.state));
  if (clear.length > 65536) throw new RangeError("Activity state too large");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`2|${generation}|${event}|${sequence}`));
  const box = Buffer.concat([
    nonce,
    cipher.update(deflateRawSync(clear, { level: 9 })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  return {
    event,
    kind,
    priority,
    staleAt,
    stays,
    state: { v: 2, generation, event, sequence, box },
  };
}

/** The dedicated loopback check also verifies this exact start or activity token. */
export const protectedActivitySender =
  (
    dispatch: Pusher,
    config: { LIFE_PAIRED_CHECK_TOKEN?: string; LIFE_PAIRED_CHECK_URL?: string }
  ): ActivitySender =>
  async (token, push, { clientId, sequence, current }) => {
    const { LIFE_PAIRED_CHECK_TOKEN: bearer, LIFE_PAIRED_CHECK_URL: url } =
      config;
    const unavailable = { status: 503, body: "ActivityBindingUnavailable" };
    if (!bearer || !url || !clientId) return unavailable;
    const response = await fetch(
      `${url.replace(/\/+$/, "")}/paired-phones/${encodeURIComponent(clientId)}`,
      {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token,
          askId: push.event === "start" ? undefined : push.state.id,
        }),
        signal: AbortSignal.timeout(2000),
      }
    );
    if (response.status !== 200) return unavailable;
    const result = binding.safeParse(await response.json());
    if (!result.success || !current()) return unavailable;
    const key = Buffer.from(result.data.activityKey, "base64");
    if (key.length !== 32) return unavailable;
    try {
      return dispatch(
        token,
        sealActivity(push, key, result.data.generation, sequence)
      );
    } finally {
      key.fill(0);
    }
  };
