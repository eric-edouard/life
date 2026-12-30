import { createCipheriv, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { lifeActivityPushOf, phaseOf } from "@life/push-relay/apns-request";
import type { Pusher, PushResponse } from "@life/push-relay/apns-request";
import type {
  HeyLifePhase,
  LifeActivityPush,
  SealedActivityPush,
} from "@life/push-relay/push";
import { z } from "zod";

export const entryIdOf = (phase: HeyLifePhase): number | undefined => {
  if ("answering" in phase) return phase.answering.entry;
  if ("answered" in phase) return phase.answered.entry;
  if ("entryEnded" in phase) return phase.entryEnded.entry;
  return undefined;
};

export function badActivityToken(status: number, body: string) {
  if (status !== 400) return false;
  try {
    return z
      .object({ reason: z.literal("BadDeviceToken") })
      .safeParse(JSON.parse(body)).success;
  } catch {
    return false;
  }
}
const deleted = z.strictObject({
  paired: z.literal(true),
  deleted: z.literal(true),
});
const accepted = z.strictObject({
  paired: z.literal(true),
  accepted: z.literal(true),
});
const retired = z.strictObject({
  paired: z.literal(true),
  retired: z.literal(true),
});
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
  recipient: {
    askedAt: number;
    clientId: string;
    sequence: number;
    current: () => boolean;
  }
) => Promise<PushResponse | "alreadyAccepted">;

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

type BindingConfig = {
  LIFE_PAIRED_CHECK_TOKEN?: string;
  LIFE_PAIRED_CHECK_URL?: string;
};

export const recordActivityDeletion =
  (config: BindingConfig) => async (askId: string) => {
    const { LIFE_PAIRED_CHECK_TOKEN: bearer, LIFE_PAIRED_CHECK_URL: url } =
      config;
    if (
      bearer === undefined ||
      bearer === "" ||
      url === undefined ||
      url === ""
    )
      return false;
    try {
      const response = await fetch(
        new URL(`/paired-phones/dismiss/${encodeURIComponent(askId)}`, url),
        {
          method: "POST",
          redirect: "error",
          headers: { authorization: `Bearer ${bearer}` },
          signal: AbortSignal.timeout(2000),
        }
      );
      return response.status === 204;
    } catch {
      return false;
    }
  };

/** The dedicated loopback check also verifies this exact start or activity token. */
export const protectedActivitySender =
  (dispatch: Pusher, config: BindingConfig): ActivitySender =>
  async (token, push, { askedAt, clientId, sequence, current }) => {
    const { LIFE_PAIRED_CHECK_TOKEN: bearer, LIFE_PAIRED_CHECK_URL: url } =
      config;
    const unavailable = { status: 503, body: "ActivityBindingUnavailable" };
    if (
      bearer === undefined ||
      bearer === "" ||
      url === undefined ||
      url === "" ||
      clientId === ""
    )
      return unavailable;
    const phase = phaseOf(push.state);
    const entry = entryIdOf(phase);
    const line = "answered" in phase ? phase.answered.firstLine : undefined;
    const answerDigest =
      line === undefined
        ? undefined
        : new Bun.CryptoHasher("sha256").update(line).digest("hex");
    const dismissal = (): LifeActivityPush | undefined => {
      if (entry === undefined || push.event === "start") return undefined;
      // The same dismissal must survive restoring any older snapshot of this ask.
      return {
        ...lifeActivityPushOf({
          ask: { id: push.state.id },
          event: "end",
          now: askedAt,
          phase: { answered: { entry } },
        }),
        stays: 0,
      };
    };
    let outgoing =
      push.stays === 0 && push.event === "end" ? dismissal() : push;
    if (!outgoing) return unavailable;
    const check = async (
      message: LifeActivityPush,
      acceptedGeneration?: number
    ): Promise<unknown> => {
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
            askId: push.state.id,
            event: message.event,
            entry,
            answerDigest: message.stays === 0 ? undefined : answerDigest,
            askedAt,
            sequence: message.stays === 0 ? Number.MAX_SAFE_INTEGER : sequence,
            digest: new Bun.CryptoHasher("sha256")
              .update(JSON.stringify(message.state))
              .digest("hex"),
            acceptedGeneration,
            dismiss:
              message.event === "end" && message.stays === 0 ? true : undefined,
          }),
          signal: AbortSignal.timeout(2000),
        }
      );
      if (response.status !== 200) return undefined;
      const result: unknown = await response.json();
      return result;
    };
    const attempt = async (
      environment?: "production" | "sandbox"
    ): Promise<PushResponse | "alreadyAccepted"> => {
      if (!outgoing) return unavailable;
      let body = await check(outgoing);
      if (deleted.safeParse(body).success) {
        outgoing = dismissal();
        if (!outgoing || !current()) return unavailable;
        body = await check(outgoing);
      }
      if (accepted.safeParse(body).success && current())
        return "alreadyAccepted";
      if (retired.safeParse(body).success && current())
        return { status: 410, body: "RetiredActivityToken" };
      const result = binding.safeParse(body);
      if (!result.success || !current()) return unavailable;
      const key = Buffer.from(result.data.activityKey, "base64");
      if (key.length !== 32) return unavailable;
      try {
        const answer = await dispatch(token, {
          ...sealActivity(
            outgoing,
            key,
            result.data.generation,
            outgoing.stays === 0 ? Number.MAX_SAFE_INTEGER : sequence
          ),
          environment,
        });
        if (
          answer.status === 200 &&
          !accepted.safeParse(await check(outgoing, result.data.generation))
            .success
        )
          return unavailable;
        return answer;
      } finally {
        key.fill(0);
      }
    };
    const first = await attempt();
    if (
      first === "alreadyAccepted" ||
      !badActivityToken(first.status, first.body)
    )
      return first;
    if (first.host !== "production" && first.host !== "sandbox")
      return unavailable;
    return await attempt(
      first.host === "production" ? "sandbox" : "production"
    );
  };
