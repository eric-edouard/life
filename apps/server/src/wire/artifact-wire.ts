import { z } from "zod";

// Artifact wire contracts shared by the host renderer, private phone preview, agent draft tools and the fail-closed
// publication verifier. Pure schemas and bounds only; public hosting stays off until explicit owner exception and proof.

export const ARTIFACT_ID_PATTERN = /^art_[0-9a-f]{16}$/;
export const ARTIFACT_REVISION_PATTERN = /^rev_[0-9a-f]{16}$/;
export const ARTIFACT_SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const ARTIFACT_REF_PREFIX = "artifact:";

/** Default editable footer text; owners can edit, replace or remove it globally or per artifact. */
export const DEFAULT_ARTIFACT_FOOTER = "Hosted by me with Life";
/** Suggested pilot default duration in days when proposing a share expiry; never auto-publishes. */
export const DEFAULT_ARTIFACT_SHARE_DAYS = 30;
/** Minimum random bits in a secret share token (128 bits = 16 OS random bytes = 32 hex chars). */
export const MIN_SECRET_SHARE_BITS = 128;

export const MAX_ARTIFACT_SOURCE_BYTES = 512 * 1024;
export const MAX_ARTIFACT_ASSET_BYTES = 512 * 1024;
export const MAX_ARTIFACT_ASSETS = 16;
export const MAX_ARTIFACT_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_ARTIFACT_FOOTER_CHARS = 140;
export const MAX_ARTIFACT_TITLE_CHARS = 160;
export const MAX_ARTIFACT_SUMMARY_CHARS = 300;
export const MAX_ARTIFACT_ASSET_PATH_CHARS = 120;

export const ArtifactId = z.string().regex(ARTIFACT_ID_PATTERN);
export type ArtifactId = z.infer<typeof ArtifactId>;

export const ArtifactRevisionId = z.string().regex(ARTIFACT_REVISION_PATTERN);
export type ArtifactRevisionId = z.infer<typeof ArtifactRevisionId>;

export const ArtifactFormat = z.enum(["markdown", "html"]);
export type ArtifactFormat = z.infer<typeof ArtifactFormat>;

export const ArtifactAssetMime = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "text/plain",
  "application/json",
]);
export type ArtifactAssetMime = z.infer<typeof ArtifactAssetMime>;

const SAFE_ASSET_PATH =
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/;

export const ArtifactAssetPath = z
  .string()
  .min(1)
  .max(MAX_ARTIFACT_ASSET_PATH_CHARS)
  .regex(SAFE_ASSET_PATH, "relative safe asset path only")
  .refine(
    (p) => !p.split("/").some((seg) => seg === "." || seg === ".."),
    "no path traversal"
  );

export const ArtifactAssetInput = z.strictObject({
  dataBase64: z.string().min(1).max(700_000),
  mime: ArtifactAssetMime,
  path: ArtifactAssetPath,
});
export type ArtifactAssetInput = z.infer<typeof ArtifactAssetInput>;

export const ArtifactStyleOverride = z.strictObject({
  footer: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ARTIFACT_FOOTER_CHARS)
    .nullable()
    .optional(),
  themeSwitch: z.boolean().optional(),
  useLifeTheme: z.boolean().optional(),
});
export type ArtifactStyleOverride = z.infer<typeof ArtifactStyleOverride>;

export const ArtifactStyleEffective = z.strictObject({
  footer: z.string().min(1).max(MAX_ARTIFACT_FOOTER_CHARS).nullable(),
  themeSwitch: z.boolean(),
  useLifeTheme: z.boolean(),
});
export type ArtifactStyleEffective = z.infer<typeof ArtifactStyleEffective>;

export const ArtifactShareMetadataProposal = z.strictObject({
  coverAsset: ArtifactAssetPath.optional(),
  description: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ARTIFACT_SUMMARY_CHARS)
    .optional(),
  title: z.string().trim().min(1).max(MAX_ARTIFACT_TITLE_CHARS).optional(),
});
export type ArtifactShareMetadataProposal = z.infer<
  typeof ArtifactShareMetadataProposal
>;

export const ArtifactDraftInput = z.strictObject({
  artifactId: ArtifactId.optional(),
  assets: z.array(ArtifactAssetInput).max(MAX_ARTIFACT_ASSETS).optional(),
  format: ArtifactFormat,
  metadata: ArtifactShareMetadataProposal.optional(),
  source: z.string().min(1).max(MAX_ARTIFACT_SOURCE_BYTES),
  style: ArtifactStyleOverride.optional(),
  summary: z.string().trim().min(1).max(MAX_ARTIFACT_SUMMARY_CHARS).optional(),
  title: z.string().trim().min(1).max(MAX_ARTIFACT_TITLE_CHARS),
});
export type ArtifactDraftInput = z.infer<typeof ArtifactDraftInput>;

export const ARTIFACT_DESIGN_SKILL_NAME_PATTERN =
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const ArtifactDesignSkillName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(ARTIFACT_DESIGN_SKILL_NAME_PATTERN, "safe skill directory name only");

export const ArtifactDesignSkillOffer = z.strictObject({
  decidedAt: z.iso.datetime().optional(),
  scope: z.string().trim().min(1).max(120).optional(),
  source: z.string().trim().min(1).max(200).optional(),
  status: z.enum(["unoffered", "offered", "declined", "installed"]),
  version: z.string().trim().min(1).max(80).optional(),
});
export type ArtifactDesignSkillOffer = z.infer<typeof ArtifactDesignSkillOffer>;

const ArtifactDesignSkillOfferPatch = ArtifactDesignSkillOffer.extend({
  status: z.enum(["offered", "declined", "installed"]),
});

export const ArtifactPreferences = z.strictObject({
  defaultShareDays: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .nullable()
    .default(DEFAULT_ARTIFACT_SHARE_DAYS),
  designSkill: ArtifactDesignSkillName.nullable().optional(),
  designSkillOffer: ArtifactDesignSkillOffer.default({ status: "unoffered" }),
  footer: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ARTIFACT_FOOTER_CHARS)
    .nullable()
    .default(DEFAULT_ARTIFACT_FOOTER),
  themeSwitch: z.boolean().default(true),
  useLifeTheme: z.boolean().default(true),
});
export type ArtifactPreferences = z.infer<typeof ArtifactPreferences>;

export const artifactPreferencesPatchShape = {
  defaultShareDays: z.number().int().min(1).max(3650).nullable().optional(),
  designSkill: ArtifactDesignSkillName.nullable().optional(),
  designSkillOffer: ArtifactDesignSkillOfferPatch.optional(),
  footer: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ARTIFACT_FOOTER_CHARS)
    .nullable()
    .optional(),
  resetDesignSkill: z.literal(true).optional(),
  themeSwitch: z.boolean().optional(),
  useLifeTheme: z.boolean().optional(),
};

export const ArtifactPreferencesPatch = z
  .strictObject(artifactPreferencesPatchShape)
  .refine(
    (patch) =>
      !(patch.resetDesignSkill === true && patch.designSkill !== undefined),
    "Cannot combine resetDesignSkill with designSkill."
  );
export type ArtifactPreferencesPatch = z.infer<typeof ArtifactPreferencesPatch>;

export const ArtifactAssetRecord = z.strictObject({
  bytes: z.number().int().min(1),
  mime: ArtifactAssetMime,
  path: ArtifactAssetPath,
  sha256: z.string().regex(ARTIFACT_SHA256_PATTERN),
});
export type ArtifactAssetRecord = z.infer<typeof ArtifactAssetRecord>;

export const ArtifactManifest = z.strictObject({
  artifactId: ArtifactId,
  assets: z.array(ArtifactAssetRecord),
  bytes: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  createdBy: z.enum(["agent", "owner"]),
  digest: z.string().regex(ARTIFACT_SHA256_PATTERN),
  documentDigest: z.string().regex(ARTIFACT_SHA256_PATTERN),
  format: ArtifactFormat,
  revisionId: ArtifactRevisionId,
  sharePreview: z.strictObject({
    mode: z.enum(["generic", "proposed"]),
    proposed: ArtifactShareMetadataProposal.optional(),
  }),
  style: ArtifactStyleEffective,
  summary: z.string().optional(),
  title: z.string(),
  warnings: z.array(z.string()),
  wrapperDigest: z.string().regex(ARTIFACT_SHA256_PATTERN),
});
export type ArtifactManifest = z.infer<typeof ArtifactManifest>;

export const ArtifactShareUrlMode = z.enum(["secret", "readable"]);
export type ArtifactShareUrlMode = z.infer<typeof ArtifactShareUrlMode>;

export const ArtifactPublicationOperation = z.enum([
  "publish",
  "replace",
  "withdraw",
  "rotate",
  "disable",
]);
export type ArtifactPublicationOperation = z.infer<
  typeof ArtifactPublicationOperation
>;

const SECRET_PATH = /^\/s\/[0-9a-f]{32,64}$/;
const READABLE_PATH = /^\/p\/[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/;
const HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const ArtifactPublicationPath = z
  .string()
  .refine(
    (p) => SECRET_PATH.test(p) || READABLE_PATH.test(p),
    "path must be /s/<>=128-bit hex> or /p/<readable-slug>"
  );

/**
 * Exact manifest authorized by the owner tapping in the trusted paired phone UI, signed by a phone-held key.
 * All served bytes (wrapper, sandboxed document, assets), origin, path, expiry, version and operation are bound.
 */
export const ArtifactAuthorizationPayload = z
  .strictObject({
    approvedMetadata: ArtifactShareMetadataProposal.optional(),
    artifactId: ArtifactId,
    contentDigest: z.string().regex(ARTIFACT_SHA256_PATTERN),
    expiresAt: z.iso.datetime().nullable(),
    issuedAt: z.iso.datetime(),
    metadataMode: z.enum(["generic", "approved"]),
    nonce: z.string().regex(/^[0-9a-f]{32,64}$/),
    operation: ArtifactPublicationOperation,
    origin: z.string().regex(HOSTNAME),
    path: ArtifactPublicationPath,
    revisionId: ArtifactRevisionId,
    urlMode: ArtifactShareUrlMode,
    version: z.number().int().min(1),
    wrapperDigest: z.string().regex(ARTIFACT_SHA256_PATTERN),
  })
  .refine(
    (p) =>
      (p.urlMode === "secret" && SECRET_PATH.test(p.path)) ||
      (p.urlMode === "readable" && READABLE_PATH.test(p.path)),
    "path must match urlMode"
  )
  .refine(
    (p) => p.metadataMode !== "approved" || p.approvedMetadata !== undefined,
    "approved metadataMode requires approvedMetadata"
  );
export type ArtifactAuthorizationPayload = z.infer<
  typeof ArtifactAuthorizationPayload
>;

export const SignedArtifactAuthorization = z.strictObject({
  keyId: z.string().min(1).max(128),
  payload: ArtifactAuthorizationPayload,
  signatureBase64: z.string().min(1).max(256),
});
export type SignedArtifactAuthorization = z.infer<
  typeof SignedArtifactAuthorization
>;

export interface ArtifactStatusReport {
  externallyVerified: boolean;
  local: "draft" | "missing";
  publicActivationBlockedReason: string;
  published: "off" | "active" | "expired" | "withdrawn" | "disabled";
}

/** Formats a private artifact preview ref for tappable `life:` links in Ask Life answers. */
export const artifactRefOf = (artifactId: string, revisionId: string): string =>
  `${ARTIFACT_REF_PREFIX}${artifactId}/${revisionId}`;

/** Parses `artifact:<art_...>/<rev_...>` (with or without leading `life:`), or returns undefined. */
export function parseArtifactRef(
  raw: string
): { artifactId: ArtifactId; revisionId: ArtifactRevisionId } | undefined {
  const bare = raw.startsWith("life:") ? raw.slice(5) : raw;
  if (!bare.startsWith(ARTIFACT_REF_PREFIX)) {
    return undefined;
  }
  const rest = bare.slice(ARTIFACT_REF_PREFIX.length);
  const parts = rest.split("/");
  if (parts.length !== 2) {
    return undefined;
  }
  const artifactId = ArtifactId.safeParse(parts[0]);
  const revisionId = ArtifactRevisionId.safeParse(parts[1]);
  if (!(artifactId.success && revisionId.success)) {
    return undefined;
  }
  return { artifactId: artifactId.data, revisionId: revisionId.data };
}
