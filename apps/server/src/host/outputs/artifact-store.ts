import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson, writeWhole } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { withSyncLock } from "../../core/lock";
import { ARTIFACTS_DIR } from "../../core/paths";
import type {
  ArtifactDesignSkillOffer,
  ArtifactDraftInput,
  ArtifactId,
  ArtifactManifest,
  ArtifactPreferences,
  ArtifactPreferencesPatch,
  ArtifactRevisionId,
} from "../../wire/artifact-wire";
import {
  ArtifactDesignSkillOffer as ArtifactDesignSkillOfferSchema,
  ArtifactId as ArtifactIdSchema,
  ArtifactManifest as ArtifactManifestSchema,
  ArtifactPreferences as ArtifactPreferencesSchema,
  ArtifactPreferencesPatch as ArtifactPreferencesPatchSchema,
  ArtifactRevisionId as ArtifactRevisionIdSchema,
  artifactRefOf,
} from "../../wire/artifact-wire";
import { compileArtifactDraft } from "./artifact-render";

// App-owned per-user artifact draft and preference storage under LIFE_STATE_DIR/artifacts (outside memory/ and imports/).
// Revisions are content-addressed and immutable once written; reads verify SHA-256 integrity before returning bytes.

const DraftIndex = z.strictObject({
  artifactId: ArtifactIdSchema,
  createdAt: z.iso.datetime(),
  latestRevisionId: ArtifactRevisionIdSchema,
  revisions: z.array(ArtifactRevisionIdSchema).min(1),
  title: z.string(),
  updatedAt: z.iso.datetime(),
});
type DraftIndex = z.infer<typeof DraftIndex>;

export interface ArtifactDraftSummary {
  artifactId: ArtifactId;
  createdAt: string;
  latestRevisionId: ArtifactRevisionId;
  previewRef: string;
  revisionCount: number;
  title: string;
  updatedAt: string;
}

export interface StoredArtifactRevision {
  documentHtml: string;
  manifest: ArtifactManifest;
  wrapperHtml: string;
}

export type ArtifactRevisionReadResult =
  | { ok: true; revision: StoredArtifactRevision }
  | { ok: false; reason: "not_found" | "integrity_mismatch" };

const draftsRootOf = (baseDir: string) => join(baseDir, "drafts");
const prefsPathOf = (baseDir: string) => join(baseDir, "preferences.json");
/** The one lock of every write under the artifact store, `published.json` included. */
export const artifactLockOf = (baseDir: string) =>
  join(baseDir, "artifacts.lock");
const draftDirOf = (baseDir: string, artifactId: string) =>
  join(draftsRootOf(baseDir), artifactId);
const revisionDirOf = (
  baseDir: string,
  artifactId: string,
  revisionId: string
) => join(draftDirOf(baseDir, artifactId), "revisions", revisionId);

const randomIdOf = (prefix: "art" | "rev"): string =>
  `${prefix}_${randomBytes(8).toString("hex")}`;

/** Reads effective artifact preferences (defaults when unset or unreadable). */
export function readArtifactPreferences(
  baseDir = ARTIFACTS_DIR
): ArtifactPreferences {
  const raw = readJson<unknown>(prefsPathOf(baseDir));
  const parsed = ArtifactPreferencesSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : ArtifactPreferencesSchema.parse({});
}

type DesignSkillOfferRecordResult =
  | { ok: true; preferences: ArtifactPreferences }
  | { ok: false; preferences: ArtifactPreferences; reason: "already_decided" };

/** Updates standing artifact preferences atomically under the artifact store lock. */
export function updateArtifactPreferences(
  patch: ArtifactPreferencesPatch,
  baseDir = ARTIFACTS_DIR
): ArtifactPreferences {
  const { resetDesignSkill, ...rest } =
    ArtifactPreferencesPatchSchema.parse(patch);
  const stamped =
    rest.designSkillOffer === undefined
      ? rest
      : {
          ...rest,
          designSkillOffer: {
            ...rest.designSkillOffer,
            decidedAt: rest.designSkillOffer.decidedAt ?? clock().toISOString(),
          },
        };
  const definedPatch = Object.fromEntries(
    Object.entries<unknown>(stamped).filter(([, value]) => value !== undefined)
  );
  mkdirSync(baseDir, { mode: 0o700, recursive: true });
  return withSyncLock(artifactLockOf(baseDir), () => {
    const current = readArtifactPreferences(baseDir);
    const merged: Record<string, unknown> = {
      ...current,
      ...definedPatch,
    };
    if (resetDesignSkill === true) {
      delete merged.designSkill;
    }
    const next = ArtifactPreferencesSchema.parse(merged);
    writeJson(prefsPathOf(baseDir), next);
    return next;
  });
}

/**
 * Atomically records a one-time `frontend-design` install offer (`unoffered` -> `offered`) under the artifact store
 * lock. Never overwrites an already-recorded offer, refusal or install, and never modifies any other preference.
 */
export function recordDesignSkillOffer(
  offer: Omit<ArtifactDesignSkillOffer, "status">,
  baseDir = ARTIFACTS_DIR
): DesignSkillOfferRecordResult {
  const valid = ArtifactDesignSkillOfferSchema.parse({
    ...offer,
    decidedAt: offer.decidedAt ?? clock().toISOString(),
    status: "offered",
  });
  mkdirSync(baseDir, { mode: 0o700, recursive: true });
  return withSyncLock(artifactLockOf(baseDir), () => {
    const current = readArtifactPreferences(baseDir);
    if (current.designSkillOffer.status !== "unoffered") {
      return {
        ok: false,
        preferences: current,
        reason: "already_decided",
      };
    }
    const next = ArtifactPreferencesSchema.parse({
      ...current,
      designSkillOffer: valid,
    });
    writeJson(prefsPathOf(baseDir), next);
    return { ok: true, preferences: next };
  });
}

/**
 * Compiles and persists one immutable private artifact snapshot revision, returning its manifest and preview ref.
 * All drafts and earlier revisions are preserved (never auto-evicted) so historical `life:artifact:` links stay valid.
 */
export function saveArtifactDraft(
  input: ArtifactDraftInput,
  options: {
    baseDir?: string;
    createdBy?: "agent" | "owner";
  } = {}
): { manifest: ArtifactManifest; previewRef: string } {
  const baseDir = options.baseDir ?? ARTIFACTS_DIR;
  const createdBy = options.createdBy ?? "agent";

  const prefs = readArtifactPreferences(baseDir);
  const compiled = compileArtifactDraft(input, prefs);

  mkdirSync(draftsRootOf(baseDir), { mode: 0o700, recursive: true });

  return withSyncLock(artifactLockOf(baseDir), () => {
    const nowIso = clock().toISOString();
    const artifactId = input.artifactId ?? randomIdOf("art");
    const revisionId = randomIdOf("rev");
    const draftDir = draftDirOf(baseDir, artifactId);
    const revDir = revisionDirOf(baseDir, artifactId, revisionId);

    const manifest: ArtifactManifest = ArtifactManifestSchema.parse({
      artifactId,
      assets: compiled.assets.map((a) => a.record),
      bytes: compiled.bytes,
      createdAt: nowIso,
      createdBy,
      digest: compiled.manifestDigest,
      documentDigest: compiled.documentDigest,
      format: input.format,
      revisionId,
      sharePreview: { mode: "generic" },
      style: compiled.style,
      ...(input.summary !== undefined && input.summary !== ""
        ? { summary: input.summary }
        : {}),
      title: input.title,
      warnings: compiled.warnings,
      wrapperDigest: compiled.wrapperDigest,
    });

    mkdirSync(revDir, { mode: 0o700, recursive: true });
    writeWhole(join(revDir, "document.html"), compiled.documentHtml);
    writeWhole(join(revDir, "wrapper.html"), compiled.wrapperHtml);
    writeWhole(join(revDir, "source.txt"), input.source);
    if (compiled.assets.length > 0) {
      const assetsDir = join(revDir, "assets");
      mkdirSync(assetsDir, { mode: 0o700, recursive: true });
      for (const asset of compiled.assets) {
        writeFileSync(join(assetsDir, asset.record.sha256), asset.bytes, {
          mode: 0o600,
        });
      }
    }
    writeJson(join(revDir, "manifest.json"), manifest);

    const metaPath = join(draftDir, "meta.json");
    const prior = DraftIndex.safeParse(readJson<unknown>(metaPath)).data;
    const revisions = [...(prior?.revisions ?? []), revisionId];

    const nextIndex: DraftIndex = {
      artifactId,
      createdAt: prior?.createdAt ?? nowIso,
      latestRevisionId: revisionId,
      revisions,
      title: input.title,
      updatedAt: nowIso,
    };
    writeJson(metaPath, nextIndex);

    return {
      manifest,
      previewRef: artifactRefOf(artifactId, revisionId),
    };
  });
}

/**
 * Reads one immutable artifact revision and independently verifies SHA-256 digests of the wrapper, sandboxed
 * document, assets and manifest before returning any bytes. Fails closed on tampering or missing files.
 */
export function readArtifactRevision(
  artifactId: string,
  revisionId: string,
  baseDir = ARTIFACTS_DIR
): ArtifactRevisionReadResult {
  if (
    !(
      ArtifactIdSchema.safeParse(artifactId).success &&
      ArtifactRevisionIdSchema.safeParse(revisionId).success
    )
  ) {
    return { ok: false, reason: "not_found" };
  }
  const revDir = revisionDirOf(baseDir, artifactId, revisionId);
  const manifestPath = join(revDir, "manifest.json");
  const wrapperPath = join(revDir, "wrapper.html");
  const documentPath = join(revDir, "document.html");
  if (
    !(
      existsSync(manifestPath) &&
      existsSync(wrapperPath) &&
      existsSync(documentPath)
    )
  ) {
    return { ok: false, reason: "not_found" };
  }

  const parsed = ArtifactManifestSchema.safeParse(
    readJson<unknown>(manifestPath)
  );
  if (!parsed.success) {
    return { ok: false, reason: "integrity_mismatch" };
  }
  const manifest = parsed.data;
  if (
    manifest.artifactId !== artifactId ||
    manifest.revisionId !== revisionId
  ) {
    return { ok: false, reason: "integrity_mismatch" };
  }

  const wrapperHtml = readFileSync(wrapperPath, "utf8");
  const documentHtml = readFileSync(documentPath, "utf8");
  if (
    sha256Hex(wrapperHtml) !== manifest.wrapperDigest ||
    sha256Hex(documentHtml) !== manifest.documentDigest
  ) {
    return { ok: false, reason: "integrity_mismatch" };
  }

  for (const asset of manifest.assets) {
    const assetPath = join(revDir, "assets", asset.sha256);
    if (!existsSync(assetPath)) {
      return { ok: false, reason: "integrity_mismatch" };
    }
    const bytes = readFileSync(assetPath);
    if (bytes.byteLength !== asset.bytes || sha256Hex(bytes) !== asset.sha256) {
      return { ok: false, reason: "integrity_mismatch" };
    }
  }

  const recomputedDigest = sha256Hex(
    JSON.stringify({
      assets: manifest.assets,
      documentDigest: manifest.documentDigest,
      format: manifest.format,
      style: manifest.style,
      title: manifest.title,
      wrapperDigest: manifest.wrapperDigest,
    })
  );
  if (recomputedDigest !== manifest.digest) {
    return { ok: false, reason: "integrity_mismatch" };
  }

  return {
    ok: true,
    revision: { documentHtml, manifest, wrapperHtml },
  };
}

const readDraftIndex = (baseDir: string, artifactId: string) =>
  DraftIndex.safeParse(
    readJson<unknown>(join(draftDirOf(baseDir, artifactId), "meta.json"))
  ).data;

/** The newest revision of artifact `artifactId`, or none when there is no such draft. */
export const latestRevisionOf = (
  artifactId: string,
  baseDir = ARTIFACTS_DIR
): ArtifactRevisionId | undefined =>
  ArtifactIdSchema.safeParse(artifactId).success
    ? readDraftIndex(baseDir, artifactId)?.latestRevisionId
    : undefined;

/** Lists recent local artifact drafts, newest first. */
export function listArtifactDrafts(
  baseDir = ARTIFACTS_DIR,
  limit = 20
): ArtifactDraftSummary[] {
  const root = draftsRootOf(baseDir);
  if (!existsSync(root)) {
    return [];
  }
  const items: ArtifactDraftSummary[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const idx = readDraftIndex(baseDir, entry.name);
    if (!idx) {
      continue;
    }
    items.push({
      artifactId: idx.artifactId,
      createdAt: idx.createdAt,
      latestRevisionId: idx.latestRevisionId,
      previewRef: artifactRefOf(idx.artifactId, idx.latestRevisionId),
      revisionCount: idx.revisions.length,
      title: idx.title,
      updatedAt: idx.updatedAt,
    });
  }
  return items
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, limit);
}

/** Removes one local artifact draft and all its revisions cleanly. */
export function removeArtifactDraft(
  artifactId: string,
  baseDir = ARTIFACTS_DIR
): boolean {
  if (!ArtifactIdSchema.safeParse(artifactId).success) {
    return false;
  }
  if (!existsSync(baseDir)) {
    return false;
  }
  return withSyncLock(artifactLockOf(baseDir), () => {
    const dir = draftDirOf(baseDir, artifactId);
    if (!existsSync(dir)) {
      return false;
    }
    rmSync(dir, { force: true, recursive: true });
    return true;
  });
}
