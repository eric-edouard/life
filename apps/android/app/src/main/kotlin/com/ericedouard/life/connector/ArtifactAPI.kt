package com.ericedouard.life.connector

import com.ericedouard.life.sealedpage.ArtifactPreviewManifestEnvelope
import com.ericedouard.life.sealedpage.ArtifactPreviewPayload
import com.ericedouard.life.sealedpage.ArtifactPreviewSecurity
import com.ericedouard.life.sealedpage.ArtifactRef
import okio.BufferedSource

private const val MAX_MANIFEST_BYTES = 65_536L
private const val MAX_PREVIEW_BYTES = 2L * 1024L * 1024L

/**
 * Fetches and SHA-256 verifies a private artifact revision over the authenticated paired channel
 * (`GET /artifacts/<id>/revisions/<rev>/manifest` and `/preview`), matching `MCPClient.swift`.
 */
suspend fun LifeAPI.readArtifactPreview(ref: ArtifactRef): ArtifactPreviewPayload {
    val basePath = "/artifacts/${ref.artifactId}/revisions/${ref.revisionId}"
    val manifestBytes = exchange("$basePath/manifest", {
        get().header("Cache-Control", "no-store")
    }) { response ->
        readBounded(response.body.source(), MAX_MANIFEST_BYTES)
    }
    val envelope = failingAsLifeError {
        LifeAPI.json.decodeFromString<ArtifactPreviewManifestEnvelope>(manifestBytes.decodeToString())
    }
    val manifest = envelope.manifest
    if (manifest.artifactId != ref.artifactId || manifest.revisionId != ref.revisionId) {
        throw LifeError.Failed("Life couldn’t verify this private preview.")
    }

    val (previewBytes, contentType, headerDigest) = exchange("$basePath/preview", {
        get().header("Cache-Control", "no-store")
    }) { response ->
        Triple(
            readBounded(response.body.source(), MAX_PREVIEW_BYTES),
            response.header("Content-Type"),
            response.header("X-Life-Artifact-Digest"),
        )
    }
    return ArtifactPreviewSecurity.verifyDownload(ref, manifest, previewBytes, contentType, headerDigest)
        ?: throw LifeError.Failed("Life couldn’t verify this private preview.")
}

private fun readBounded(source: BufferedSource, maxBytes: Long): ByteArray {
    if (source.request(maxBytes + 1)) throw LifeError.Failed("Life’s preview is too large.")
    return source.readByteArray()
}
