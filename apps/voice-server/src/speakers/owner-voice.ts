import type { Db } from "@voice/db";
import { z } from "zod";

import {
  readOwnerEvidence,
  inTransaction,
  saveOwnerVoice,
} from "../store/index";
import { RECOGNITION } from "./recognition";

const Model = z.object({
  modelId: z.string().min(1),
  modelRevision: z.string().min(1),
});
const Embedding = z
  .array(z.number())
  .length(192)
  .refine((v) => Math.abs(Math.hypot(...v) - 1) < 0.001);
const Sample = Model.extend({
  durationSeconds: z.number().min(8).max(20),
  embedding: Embedding,
});
const PostResult = z.union([Sample, z.object({ retry: z.literal(true) })]);
type State = "needed" | "ready" | "busy" | "unavailable" | "retry";

/** Identity fields read from the voice server environment (Config at wiring). */
export interface OwnerVoiceIdentityConfig {
  IDENTITY_RECOGNITION?: "off" | "on";
  IDENTITY_SECRET?: string;
  IDENTITY_URL?: string;
}

function status(
  db: Db,
  model: z.infer<typeof Model>,
  sample?: z.infer<typeof Sample>
): State {
  const owner = readOwnerEvidence(db, model, RECOGNITION.minEvidenceSeconds);
  if (!owner) {
    return "unavailable";
  }
  if (owner.reference) {
    return owner.reference.durationSeconds >= RECOGNITION.minEvidenceSeconds &&
      Embedding.safeParse(owner.reference.embedding).success
      ? "ready"
      : "unavailable";
  }
  if (!sample) {
    return "needed";
  }
  saveOwnerVoice(db, owner.personId, sample);
  return "ready";
}

export function ownerVoiceSetup(db: Db, config: OwnerVoiceIdentityConfig) {
  let saving = false;
  return async (
    caller: AbortSignal,
    audio?: Uint8Array<ArrayBuffer>
  ): Promise<State> => {
    const { IDENTITY_SECRET: secret, IDENTITY_URL: base } = config;
    if (
      base === undefined ||
      base === "" ||
      secret === undefined ||
      secret === "" ||
      config.IDENTITY_RECOGNITION === "off"
    ) {
      return "unavailable";
    }
    const url = new URL("/owner-voice", base);
    // Setup audio may only reach the host's own speech worker. Never use a proxy or follow a redirect.
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(url.hostname)
    ) {
      return "unavailable";
    }
    if (audio && saving) {
      return "busy";
    }
    if (audio) {
      saving = true;
    }
    const signal = AbortSignal.any([
      caller,
      AbortSignal.timeout(audio ? 30_000 : 3000),
    ]);
    const options = {
      headers: { "X-Identity-Secret": secret },
      proxy: false,
      redirect: "error",
      signal,
    } as const;
    try {
      const info = await fetch(url, options);
      if (!info.ok) {
        return info.status === 503 ? "busy" : "unavailable";
      }
      const model = Model.parse(await info.json());
      const state = status(db, model);
      if (!audio || state !== "needed") {
        return state;
      }
      const response = await fetch(url, {
        ...options,
        method: "POST",
        headers: { ...options.headers, "X-Priority": "interactive" },
        body: audio,
      });
      if (response.status === 400) {
        return "retry";
      }
      if (!response.ok) {
        return response.status >= 500 ? "busy" : "unavailable";
      }
      const result = PostResult.safeParse(await response.json());
      if (!result.success) {
        return "unavailable";
      }
      if ("retry" in result.data) {
        return "retry";
      }
      const sample = Sample.safeParse(result.data);
      if (
        !sample.success ||
        sample.data.modelId !== model.modelId ||
        sample.data.modelRevision !== model.modelRevision
      ) {
        return "unavailable";
      }
      signal.throwIfAborted();
      return inTransaction(db, (tx) => status(tx, model, sample.data));
    } catch {
      return audio ? "busy" : "unavailable";
    } finally {
      if (audio) {
        saving = false;
      }
    }
  };
}
