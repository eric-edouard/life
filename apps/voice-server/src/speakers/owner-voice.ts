import { sha256Hex } from "@life/server/src/core/hash";
import { localHttp } from "@life/server/src/core/local-http";
import type { Db } from "@voice/db";
import { z } from "zod";

import { EMBEDDING_DIMENSIONS } from "../shared/index";
import {
  inTransaction,
  readOwnerEvidence,
  saveOwnerVoice,
} from "../store/index";
import { RECOGNITION } from "./recognition";

const MAX_RECENT_UPLOADS = 32;

const Model = z.object({
  modelId: z.string().min(1),
  modelRevision: z.string().min(1),
});
export type IdentityModel = z.infer<typeof Model>;

const Embedding = z
  .array(z.number())
  .length(EMBEDDING_DIMENSIONS)
  .refine((v) => Math.abs(Math.hypot(...v) - 1) < 0.001);
export const isValidEmbedding = (value: unknown): boolean =>
  Embedding.safeParse(value).success;

const Sample = Model.extend({
  durationSeconds: z.number().min(8).max(20),
  embedding: Embedding,
});
const PostResult = z.union([Sample, z.object({ retry: z.literal(true) })]);
type State = "needed" | "ready" | "busy" | "unavailable" | "retry";
export interface OwnerVoiceResult {
  exemplars: number;
  state: State;
  /** False once the service answered that it only recognizes voices, so no recording can teach it. */
  takesRecordings?: false;
}

/** Identity fields read from the voice server environment (Config at wiring). */
export interface OwnerVoiceIdentityConfig {
  IDENTITY_RECOGNITION?: "off" | "on";
  IDENTITY_SECRET?: string;
  IDENTITY_TRANSCRIPTION?: "off" | "on";
  IDENTITY_URL?: string;
}

function status(
  db: Db,
  model: IdentityModel
): OwnerVoiceResult & { personId?: string } {
  const owner = readOwnerEvidence(db, model, RECOGNITION.minEvidenceSeconds);
  if (!owner) {
    return { exemplars: 0, state: "unavailable" };
  }
  if (owner.reference) {
    const usable =
      owner.reference.durationSeconds >= RECOGNITION.minEvidenceSeconds &&
      isValidEmbedding(owner.reference.embedding);
    return usable
      ? { exemplars: owner.exemplars, personId: owner.personId, state: "ready" }
      : { exemplars: 0, state: "unavailable" };
  }
  return { exemplars: 0, personId: owner.personId, state: "needed" };
}

function identityTargetOf(
  config: OwnerVoiceIdentityConfig
): { http: ReturnType<typeof localHttp>; secret: string; url: URL } | null {
  const { IDENTITY_SECRET: secret, IDENTITY_URL: base } = config;
  if (
    base === undefined ||
    base === "" ||
    secret === undefined ||
    secret === "" ||
    config.IDENTITY_RECOGNITION === "off"
  ) {
    return null;
  }
  try {
    const url = new URL("/owner-voice", base);
    // Setup audio may only reach the host's own speech worker. Never use a proxy or follow a redirect.
    return { http: localHttp(url), secret, url };
  } catch {
    return null;
  }
}

export async function readIdentityModel(
  config: OwnerVoiceIdentityConfig,
  caller: AbortSignal
): Promise<IdentityModel | null> {
  const target = identityTargetOf(config);
  if (!target) {
    return null;
  }
  try {
    const info = await fetch(target.url, {
      ...target.http,
      headers: { "X-Identity-Secret": target.secret },
      signal: AbortSignal.any([caller, AbortSignal.timeout(3000)]),
    });
    if (!info.ok) {
      return null;
    }
    const parsed = Model.safeParse(await info.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function enrollOwnerSample(
  db: Db,
  url: URL,
  options: {
    readonly headers: { readonly "X-Identity-Secret": string };
    readonly proxy: false;
    readonly redirect: "error";
    readonly signal: AbortSignal;
  },
  model: IdentityModel,
  exemplars: number,
  audio: Uint8Array<ArrayBuffer>,
  onAdded?: () => void
): Promise<{ personId: string | undefined; result: OwnerVoiceResult }> {
  const fail = (state: State) => ({
    personId: undefined,
    result: { exemplars, state },
  });
  const response = await fetch(url, {
    ...options,
    body: audio,
    headers: { ...options.headers, "X-Priority": "interactive" },
    method: "POST",
  });
  if (response.status === 400) {
    return fail("retry");
  }
  if (!response.ok) {
    return fail(response.status >= 500 ? "busy" : "unavailable");
  }
  const result = PostResult.safeParse(await response.json());
  if (!result.success) {
    return fail("unavailable");
  }
  if ("retry" in result.data) {
    return fail("retry");
  }
  const sample = Sample.safeParse(result.data);
  if (
    !sample.success ||
    sample.data.modelId !== model.modelId ||
    sample.data.modelRevision !== model.modelRevision
  ) {
    return fail("unavailable");
  }
  options.signal.throwIfAborted();
  const outcome = inTransaction(db, (tx) => {
    const before = status(tx, model);
    if (before.state === "unavailable") {
      return {
        personId: undefined,
        result: { exemplars: 0, state: "unavailable" as const },
      };
    }
    const personId = saveOwnerVoice(tx, before.personId, sample.data);
    const after = status(tx, model);
    return {
      personId,
      result: { exemplars: after.exemplars, state: after.state },
    };
  });
  if (outcome.personId !== undefined) {
    onAdded?.();
  }
  return outcome;
}

export function ownerVoiceSetup(
  db: Db,
  config: OwnerVoiceIdentityConfig,
  onAdded?: () => void
) {
  let saving = false;
  // Bounded ring of recently saved upload byte hashes so an identical retry adds nothing.
  const recentUploads = new Set<string>();
  const uploadKeyOf = (personId: string, model: IdentityModel, hash: string) =>
    `${personId}:${model.modelId}@${model.modelRevision}:${hash}`;
  const rememberUpload = (key: string) => {
    if (recentUploads.size >= MAX_RECENT_UPLOADS) {
      const oldest = recentUploads.values().next().value;
      if (oldest !== undefined) {
        recentUploads.delete(oldest);
      }
    }
    recentUploads.add(key);
  };
  return async (
    caller: AbortSignal,
    audio?: Uint8Array<ArrayBuffer>
  ): Promise<OwnerVoiceResult> => {
    const target = identityTargetOf(config);
    if (!target) {
      return { exemplars: 0, state: "unavailable" };
    }
    if (audio && saving) {
      return { exemplars: 0, state: "busy" };
    }
    if (audio) {
      saving = true;
    }
    const signal = AbortSignal.any([
      caller,
      AbortSignal.timeout(audio ? 30_000 : 3000),
    ]);
    const options = {
      ...target.http,
      headers: { "X-Identity-Secret": target.secret },
      signal,
    } as const;
    try {
      const info = await fetch(target.url, options);
      if (!info.ok) {
        return {
          exemplars: 0,
          state: info.status === 503 ? "busy" : "unavailable",
        };
      }
      const model = Model.parse(await info.json());
      const current = status(db, model);
      // A service that only recognizes voices can't check that a recorded sample holds one person (that takes the
      // model that tells speakers apart), so a sample is neither asked for nor taken.
      if (config.IDENTITY_TRANSCRIPTION === "off") {
        return {
          exemplars: current.exemplars,
          state: !audio && current.state === "ready" ? "ready" : "unavailable",
          takesRecordings: false,
        };
      }
      if (!audio || current.state === "unavailable") {
        return { exemplars: current.exemplars, state: current.state };
      }
      const uploadHash = sha256Hex(audio);
      if (
        current.state === "ready" &&
        current.personId !== undefined &&
        recentUploads.has(uploadKeyOf(current.personId, model, uploadHash))
      ) {
        return { exemplars: current.exemplars, state: "ready" };
      }
      const enrolled = await enrollOwnerSample(
        db,
        target.url,
        options,
        model,
        current.exemplars,
        audio,
        onAdded
      );
      if (enrolled.personId !== undefined) {
        rememberUpload(uploadKeyOf(enrolled.personId, model, uploadHash));
      }
      return enrolled.result;
    } catch {
      return { exemplars: 0, state: audio ? "busy" : "unavailable" };
    } finally {
      if (audio) {
        saving = false;
      }
    }
  };
}
