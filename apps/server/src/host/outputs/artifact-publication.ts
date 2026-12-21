import { createPublicKey, randomBytes, sign, verify } from "node:crypto";

import { z } from "zod";

import { clock } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import type {
  ArtifactAuthorizationPayload,
  ArtifactStatusReport,
  SignedArtifactAuthorization,
} from "../../wire/artifact-wire";
import {
  ArtifactAuthorizationPayload as ArtifactAuthorizationPayloadSchema,
  ArtifactId,
  ArtifactRevisionId,
  ArtifactShareMetadataProposal,
  ArtifactShareUrlMode,
  MIN_SECRET_SHARE_BITS,
  SignedArtifactAuthorization as SignedArtifactAuthorizationSchema,
} from "../../wire/artifact-wire";
import {
  PUBLIC_ARTIFACT_BLOCKED_REASON,
  PUBLIC_ARTIFACT_HOSTING_ENABLED,
} from "./artifact-context";
import type { StoredArtifactRevision } from "./artifact-store";

// Cryptographic publication authority verifier and fail-closed state machine.
// Every publish, replace, rotate or withdraw requires an Ed25519 signature from a paired phone-held key bound to the
// exact immutable content digest, dedicated origin, path, expiry, monotonic version and one-use nonce.
// Public serving stays disabled (PUBLIC_ARTIFACT_HOSTING_ENABLED = false) pending platform isolation proof
// and provisioning of a separate origin for phone-approved snapshots.

const MAX_RETIRED_PATHS = 10_000;
const MAX_USED_NONCES = 10_000;

export const PublishedArtifactRecord = z.strictObject({
  approvedMetadata: ArtifactShareMetadataProposal.optional(),
  artifactId: ArtifactId,
  authorization: SignedArtifactAuthorizationSchema,
  contentDigest: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.iso.datetime().nullable(),
  metadataMode: z.enum(["generic", "approved"]),
  origin: z.string().min(1),
  path: z.string().min(1),
  publishedAt: z.iso.datetime(),
  revisionId: ArtifactRevisionId,
  status: z.enum(["active", "withdrawn"]),
  urlMode: ArtifactShareUrlMode,
  version: z.number().int().min(1),
  wrapperDigest: z.string().regex(/^[0-9a-f]{64}$/),
  wrapperHtml: z.string().min(1),
});
export type PublishedArtifactRecord = z.infer<typeof PublishedArtifactRecord>;

export const ArtifactPublicationState = z.strictObject({
  /** Emergency kill switch: can be engaged locally without granting reactivation. */
  emergencyDisabled: z.boolean().default(false),
  /** Highest authorized version seen per artifactId (monotonic; prevents rollback/replay). */
  highestVersionByArtifact: z
    .record(z.string(), z.number().int().min(1))
    .default({}),
  /** Published records indexed by exact path. */
  recordsByPath: z.record(z.string(), PublishedArtifactRecord).default({}),
  /** Retired paths and secret tokens that may never be recycled or redirected. */
  retiredPaths: z.array(z.string()).default([]),
  /** Paired phone Ed25519 public keys (`keyId -> SPKI PEM`), maintained outside agent write authority. */
  trustedPhoneKeys: z.record(z.string(), z.string()).default({}),
  /** Seen one-use nonces across restarts. */
  usedNonces: z.array(z.string()).default([]),
});
export type ArtifactPublicationState = z.infer<typeof ArtifactPublicationState>;

export type ArtifactAuthorizationResult =
  | {
      ok: true;
      record?: PublishedArtifactRecord;
      state: ArtifactPublicationState;
    }
  | { code: string; error: string; ok: false };

/** Generates a secret share path with >=128 random bits from the OS CSPRNG, independent of lifetime. */
export const generateSecretArtifactPath = (): string =>
  `/s/${randomBytes(MIN_SECRET_SHARE_BITS / 8).toString("hex")}`;

/** Deterministic canonical JSON bytes of an authorization payload for Ed25519 signing/verification. */
export function canonicalAuthorizationBytes(
  payload: ArtifactAuthorizationPayload
): Buffer {
  const canonical = stableJson(payload);
  return Buffer.from(canonical, "utf8");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/** Signs an artifact authorization manifest with a phone-held Ed25519 private key PEM (used by tests/phone verifier). */
export function signArtifactAuthorization(
  payload: ArtifactAuthorizationPayload,
  keyId: string,
  privateKeyPem: string
): SignedArtifactAuthorization {
  const valid = ArtifactAuthorizationPayloadSchema.parse(payload);
  const sig = sign(null, canonicalAuthorizationBytes(valid), privateKeyPem);
  return SignedArtifactAuthorizationSchema.parse({
    keyId,
    payload: valid,
    signatureBase64: sig.toString("base64"),
  });
}

/** Verifies the Ed25519 signature of an authorization manifest against trusted paired phone public keys. */
export function verifyArtifactAuthorizationSignature(
  signed: SignedArtifactAuthorization,
  trustedPhoneKeys: Readonly<Record<string, string>>
): { ok: true } | { code: string; error: string; ok: false } {
  const parsed = SignedArtifactAuthorizationSchema.safeParse(signed);
  if (!parsed.success) {
    return {
      code: "malformed_authorization",
      error: "Authorization manifest failed schema validation.",
      ok: false,
    };
  }
  const pem = trustedPhoneKeys[parsed.data.keyId];
  if (pem === undefined || pem === "") {
    return {
      code: "untrusted_key",
      error: `Phone signing key "${parsed.data.keyId}" is not trusted.`,
      ok: false,
    };
  }
  try {
    const publicKey = createPublicKey(pem);
    const sig = Buffer.from(parsed.data.signatureBase64, "base64");
    const valid = verify(
      null,
      canonicalAuthorizationBytes(parsed.data.payload),
      publicKey,
      sig
    );
    if (!valid) {
      return {
        code: "invalid_signature",
        error: "Authorization signature failed verification.",
        ok: false,
      };
    }
    return { ok: true };
  } catch {
    return {
      code: "invalid_signature",
      error: "Authorization signature or public key is invalid.",
      ok: false,
    };
  }
}

/**
 * Engages emergency disable on publication state without granting any reactivation path.
 * All serving immediately stops; cannot be re-enabled by tools, CLI, or stale authorizations.
 */
export function engageArtifactEmergencyDisable(
  state: ArtifactPublicationState
): ArtifactPublicationState {
  return {
    ...state,
    emergencyDisabled: true,
  };
}

type AuthFailure = Extract<ArtifactAuthorizationResult, { ok: false }>;

const checkAuthorizationEnvelope = (
  state: ArtifactPublicationState,
  payload: SignedArtifactAuthorization["payload"],
  expectedOrigin: string,
  connectorOriginHost?: string
): AuthFailure | undefined => {
  if (payload.origin.toLowerCase() !== expectedOrigin) {
    return {
      code: "origin_mismatch",
      error:
        "Authorization origin does not match the dedicated publishing hostname.",
      ok: false,
    };
  }
  if (
    connectorOriginHost !== undefined &&
    connectorOriginHost !== "" &&
    payload.origin.toLowerCase() === connectorOriginHost.toLowerCase()
  ) {
    return {
      code: "connector_origin_forbidden",
      error:
        "Publishing origin must be dedicated and separate from the connector.",
      ok: false,
    };
  }
  if (
    state.emergencyDisabled &&
    payload.operation !== "disable" &&
    payload.operation !== "withdraw"
  ) {
    return {
      code: "emergency_disabled",
      error:
        "Artifact hosting is emergency-disabled; reactivation is not permitted through publication operations.",
      ok: false,
    };
  }
  if (state.usedNonces.includes(payload.nonce)) {
    return {
      code: "replayed_nonce",
      error: "Authorization nonce was already consumed.",
      ok: false,
    };
  }
  const priorVersion = state.highestVersionByArtifact[payload.artifactId] ?? 0;
  if (payload.version <= priorVersion) {
    return {
      code: "stale_version",
      error: `Authorization version ${payload.version} is not newer than ${priorVersion}.`,
      ok: false,
    };
  }
  return undefined;
};

const applyWithdrawal = (
  state: ArtifactPublicationState,
  signed: SignedArtifactAuthorization,
  nextVersions: Record<string, number>,
  nextNonces: string[]
): ArtifactAuthorizationResult => {
  const { payload } = signed;
  const existing = state.recordsByPath[payload.path];
  if (!existing || existing.artifactId !== payload.artifactId) {
    return {
      code: "not_published",
      error: "No active published record matches the withdrawal target.",
      ok: false,
    };
  }
  const retired = new Set([...state.retiredPaths, payload.path]);
  const nextRecords = {
    ...state.recordsByPath,
    [payload.path]: {
      ...existing,
      authorization: signed,
      status: "withdrawn" as const,
      version: payload.version,
    },
  };
  return {
    ok: true,
    record: nextRecords[payload.path],
    state: {
      ...state,
      highestVersionByArtifact: nextVersions,
      recordsByPath: nextRecords,
      retiredPaths: [...retired].slice(-MAX_RETIRED_PATHS),
      usedNonces: nextNonces,
    },
  };
};

const checkPublishSnapshot = (
  payload: SignedArtifactAuthorization["payload"],
  now: Date,
  snapshot?: StoredArtifactRevision
): AuthFailure | undefined => {
  if (
    payload.expiresAt !== null &&
    Date.parse(payload.expiresAt) <= now.getTime()
  ) {
    return {
      code: "already_expired",
      error: "Authorization expiry is already in the past.",
      ok: false,
    };
  }
  if (!snapshot) {
    return {
      code: "missing_snapshot",
      error: "Immutable snapshot bytes are required for publication.",
      ok: false,
    };
  }
  const matches =
    snapshot.manifest.artifactId === payload.artifactId &&
    snapshot.manifest.revisionId === payload.revisionId &&
    snapshot.manifest.digest === payload.contentDigest &&
    snapshot.manifest.wrapperDigest === payload.wrapperDigest &&
    sha256Hex(snapshot.wrapperHtml) === snapshot.manifest.wrapperDigest &&
    sha256Hex(snapshot.documentHtml) === snapshot.manifest.documentDigest;
  if (!matches) {
    return {
      code: "digest_mismatch",
      error: "Snapshot bytes do not match the owner-authorized digest.",
      ok: false,
    };
  }
  return undefined;
};

const checkPublishTargetPath = (
  state: ArtifactPublicationState,
  payload: SignedArtifactAuthorization["payload"]
): AuthFailure | undefined => {
  if (state.retiredPaths.includes(payload.path)) {
    return {
      code: "retired_path",
      error: "Retired or withdrawn paths can never be reused or restored.",
      ok: false,
    };
  }
  const existingAtPath = state.recordsByPath[payload.path];
  if (
    existingAtPath &&
    (existingAtPath.artifactId !== payload.artifactId ||
      payload.operation !== "replace")
  ) {
    return {
      code: "path_collision",
      error:
        "Target path is already occupied; use replace for the same artifact or rotate to a fresh path.",
      ok: false,
    };
  }
  if (payload.operation === "replace" && !existingAtPath) {
    return {
      code: "replace_missing_target",
      error: "Replace requires an existing active record at the target path.",
      ok: false,
    };
  }
  return undefined;
};

const withdrawRotatedRecords = (
  records: Record<string, PublishedArtifactRecord>,
  retired: Set<string>,
  artifactId: string
): void => {
  for (const [existingPath, rec] of Object.entries(records)) {
    if (rec.artifactId === artifactId && rec.status === "active") {
      records[existingPath] = { ...rec, status: "withdrawn" };
      retired.add(existingPath);
    }
  }
};

/**
 * Applies one phone-signed publication authorization atomically to an immutable state copy.
 * On any check failure, returns `{ ok: false }` and leaves the prior state untouched.
 */
export function applySignedArtifactAuthorization(
  current: ArtifactPublicationState,
  signed: SignedArtifactAuthorization,
  options: {
    connectorOriginHost?: string;
    expectedOrigin: string;
    now?: Date;
    snapshot?: StoredArtifactRevision;
  }
): ArtifactAuthorizationResult {
  const state = ArtifactPublicationState.parse(current);
  const sigCheck = verifyArtifactAuthorizationSignature(
    signed,
    state.trustedPhoneKeys
  );
  if (!sigCheck.ok) {
    return sigCheck;
  }

  const { payload } = signed;
  const now = options.now ?? clock();
  const expectedOrigin = options.expectedOrigin.toLowerCase();
  const envelopeFailure = checkAuthorizationEnvelope(
    state,
    payload,
    expectedOrigin,
    options.connectorOriginHost
  );
  if (envelopeFailure !== undefined) {
    return envelopeFailure;
  }

  const nextNonces = [...state.usedNonces, payload.nonce].slice(
    -MAX_USED_NONCES
  );
  const nextVersions = {
    ...state.highestVersionByArtifact,
    [payload.artifactId]: payload.version,
  };

  if (payload.operation === "disable") {
    return {
      ok: true,
      state: {
        ...state,
        emergencyDisabled: true,
        highestVersionByArtifact: nextVersions,
        usedNonces: nextNonces,
      },
    };
  }
  if (payload.operation === "withdraw") {
    return applyWithdrawal(state, signed, nextVersions, nextNonces);
  }

  // Publish, replace or rotate: requires immutable snapshot matching the exact signed digest.
  const snapshotFailure = checkPublishSnapshot(payload, now, options.snapshot);
  if (snapshotFailure !== undefined || options.snapshot === undefined) {
    return (
      snapshotFailure ?? {
        code: "missing_snapshot",
        error: "Immutable snapshot bytes are required for publication.",
        ok: false,
      }
    );
  }
  const pathFailure = checkPublishTargetPath(state, payload);
  if (pathFailure !== undefined) {
    return pathFailure;
  }

  const retired = new Set(state.retiredPaths);
  const nextRecords = { ...state.recordsByPath };
  if (payload.operation === "rotate") {
    withdrawRotatedRecords(nextRecords, retired, payload.artifactId);
  }

  const record: PublishedArtifactRecord = {
    ...(payload.approvedMetadata
      ? { approvedMetadata: payload.approvedMetadata }
      : {}),
    artifactId: payload.artifactId,
    authorization: signed,
    contentDigest: payload.contentDigest,
    expiresAt: payload.expiresAt,
    metadataMode: payload.metadataMode,
    origin: expectedOrigin,
    path: payload.path,
    publishedAt: now.toISOString(),
    revisionId: payload.revisionId,
    status: "active",
    urlMode: payload.urlMode,
    version: payload.version,
    wrapperDigest: options.snapshot.manifest.wrapperDigest,
    wrapperHtml: options.snapshot.wrapperHtml,
  };
  nextRecords[payload.path] = record;

  return {
    ok: true,
    record,
    state: {
      ...state,
      highestVersionByArtifact: nextVersions,
      recordsByPath: nextRecords,
      retiredPaths: [...retired].slice(-MAX_RETIRED_PATHS),
      usedNonces: nextNonces,
    },
  };
}

/** Reports local, published and externally verified states separately (never conflating local draft with live URL). */
export function artifactStatusReportOf(args: {
  artifactId: string;
  externallyVerified?: boolean;
  hasLocalDraft: boolean;
  now?: Date;
  publicationState?: ArtifactPublicationState;
  publicEnabled?: boolean;
}): ArtifactStatusReport {
  const isPublicEnabled = args.publicEnabled ?? PUBLIC_ARTIFACT_HOSTING_ENABLED;
  const nowMs = (args.now ?? clock()).getTime();
  let published: ArtifactStatusReport["published"] = "off";
  if (args.publicationState?.emergencyDisabled === true) {
    published = "disabled";
  } else if (args.publicationState) {
    const records = Object.values(args.publicationState.recordsByPath).filter(
      (r) => r.artifactId === args.artifactId
    );
    const active = records.find((r) => r.status === "active");
    if (active) {
      published =
        active.expiresAt !== null && nowMs >= Date.parse(active.expiresAt)
          ? "expired"
          : "active";
    } else if (records.some((r) => r.status === "withdrawn")) {
      published = "withdrawn";
    }
  }
  return {
    externallyVerified:
      isPublicEnabled &&
      published === "active" &&
      args.externallyVerified === true,
    local: args.hasLocalDraft ? "draft" : "missing",
    publicActivationBlockedReason: PUBLIC_ARTIFACT_BLOCKED_REASON,
    published: isPublicEnabled ? published : "off",
  };
}
