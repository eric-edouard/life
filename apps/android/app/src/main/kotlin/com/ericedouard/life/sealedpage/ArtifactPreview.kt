package com.ericedouard.life.sealedpage

import kotlinx.serialization.Serializable

/** A private artifact revision reference (`artifact:<art_16hex>/<rev_16hex>`), ported from `ArtifactPreview.swift`. */
data class ArtifactRef(val artifactId: String, val revisionId: String) {
    val rawValue: String get() = "artifact:$artifactId/$revisionId"

    companion object {
        private val ART_ID = Regex("^art_[0-9a-f]{16}$")
        private val REV_ID = Regex("^rev_[0-9a-f]{16}$")

        fun parse(raw: String): ArtifactRef? {
            val bare = raw.removePrefix("life:")
            if (!bare.startsWith("artifact:")) return null
            val parts = bare.removePrefix("artifact:").split("/")
            if (parts.size != 2) return null
            val (art, rev) = parts
            if (!ART_ID.matches(art) || !REV_ID.matches(rev)) return null
            return ArtifactRef(art, rev)
        }
    }
}

/** Verified immutable artifact revision metadata returned by `GET /artifacts/<id>/revisions/<rev>/manifest`. */
@Serializable
data class ArtifactPreviewManifest(
    val artifactId: String,
    val revisionId: String,
    val title: String,
    val format: String,
    val digest: String,
    val wrapperDigest: String,
    val documentDigest: String,
    val bytes: Int,
    val warnings: List<String> = emptyList(),
)

@Serializable
data class ArtifactPreviewManifestEnvelope(val manifest: ArtifactPreviewManifest)

/** Verified private artifact snapshot ready for phone-side structural extraction and sealed rendering. */
data class ArtifactPreviewPayload(
    val manifest: ArtifactPreviewManifest,
    val wrapperHTML: String,
    val verifiedDigest: String,
)

/** Verified inner artifact document extracted from `wrapperHTML`'s `srcdoc`. */
data class PreparedArtifactPreview(
    val documentHTML: String,
    val documentBytes: ByteArray,
    val sandboxAllowsScripts: Boolean,
) {
    override fun equals(other: Any?): Boolean =
        other is PreparedArtifactPreview &&
            documentHTML == other.documentHTML &&
            documentBytes.contentEquals(other.documentBytes) &&
            sandboxAllowsScripts == other.sandboxAllowsScripts

    override fun hashCode(): Int {
        var result = documentHTML.hashCode()
        result = 31 * result + documentBytes.contentHashCode()
        result = 31 * result + sandboxAllowsScripts.hashCode()
        return result
    }
}

/**
 * Independent phone-side digest verification, structural `<iframe>` guard and `srcdoc` extractor
 * (exact port of `ArtifactPreviewSecurity` in `ArtifactPreview.swift` + `MCPClient.swift`'s download verification).
 */
object ArtifactPreviewSecurity {
    private val ALLOWED_SANDBOX_TOKENS = setOf("allow-scripts")

    /** Verifies downloaded preview bytes against manifest metadata, content type, wrapper digest and header digest. */
    fun verifyDownload(
        ref: ArtifactRef,
        manifest: ArtifactPreviewManifest,
        previewBytes: ByteArray,
        contentType: String?,
        headerDigest: String?,
    ): ArtifactPreviewPayload? {
        if (manifest.artifactId != ref.artifactId || manifest.revisionId != ref.revisionId) return null
        if (contentType?.lowercase()?.startsWith("application/octet-stream") != true) return null
        if (!SealedDigest.matches(previewBytes, manifest.wrapperDigest)) return null
        if (headerDigest == null || headerDigest != manifest.digest) return null
        val html = try {
            previewBytes.decodeToString(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            return null
        }
        return ArtifactPreviewPayload(manifest, html, manifest.digest)
    }

    /** Whether `wrapperHTML` passes the structural single-sandboxed-iframe check. */
    fun isSafeWrapperHTML(html: String): Boolean = parseIframe(html) != null

    /**
     * Validates `wrapperHTML`, decodes its host-escaped `srcdoc`, verifies the decoded inner document SHA-256
     * against `expectedDocumentDigest`, and returns the inner document bytes and sandbox script permission.
     */
    fun prepare(wrapperHTML: String, expectedDocumentDigest: String): PreparedArtifactPreview? {
        val parsed = parseIframe(wrapperHTML) ?: return null
        val decodedDocument = decodeHostEscapedHTML(parsed.srcdocRawValue)
        val documentBytes = decodedDocument.toByteArray(Charsets.UTF_8)
        if (documentBytes.isEmpty() || !SealedDigest.matches(documentBytes, expectedDocumentDigest)) return null
        return PreparedArtifactPreview(decodedDocument, documentBytes, parsed.sandboxAllowsScripts)
    }

    /** Prepares an in-memory preview from a verified payload; rejects `markdown` drafts that allow scripts. */
    fun prepare(payload: ArtifactPreviewPayload): PreparedArtifactPreview? {
        val prepared = prepare(payload.wrapperHTML, payload.manifest.documentDigest) ?: return null
        if (payload.manifest.format == "markdown" && prepared.sandboxAllowsScripts) return null
        return prepared
    }

    /** Reverses only the host's 5-character HTML escape (`&quot;`, `&#39;`, `&lt;`, `&gt;`, `&amp;` last). */
    fun decodeHostEscapedHTML(raw: String): String = raw
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")

    private data class ParsedIframe(val srcdocRawValue: String, val sandboxAllowsScripts: Boolean)
    private data class ParsedAttribute(val name: String, val rawValue: String, val nextIndex: Int)
    private data class ScannedAttributes(val tagCloseEnd: Int, val sandboxValue: String, val srcdocRawValue: String)

    private fun parseIframe(html: String): ParsedIframe? {
        val iframeStart = html.indexOf("<iframe", ignoreCase = true)
        if (iframeStart < 0) return null
        val afterTagName = iframeStart + "<iframe".length
        if (afterTagName >= html.length || !isAsciiWhitespace(html[afterTagName])) return null

        val scan = scanIframeAttributes(html, afterTagName) ?: return null
        val outerShell = html.substring(0, iframeStart) + html.substring(scan.tagCloseEnd)
        if (outerShell.contains("<script", ignoreCase = true) || outerShell.contains("<iframe", ignoreCase = true)) {
            return null
        }

        val tokens = scan.sandboxValue.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (!tokens.all { it in ALLOWED_SANDBOX_TOKENS }) return null
        return ParsedIframe(scan.srcdocRawValue, "allow-scripts" in tokens)
    }

    private fun scanIframeAttributes(html: String, start: Int): ScannedAttributes? {
        var index = start
        val seenNames = mutableSetOf<String>()
        var sandboxValue: String? = null
        var srcdocRawValue: String? = null

        while (index < html.length) {
            index = skipAsciiWhitespace(html, index)
            if (index >= html.length) return null
            if (html[index] == '>') {
                val sandbox = sandboxValue ?: return null
                val srcdoc = srcdocRawValue?.takeIf { it.isNotEmpty() } ?: return null
                return ScannedAttributes(index + 1, sandbox, srcdoc)
            }
            val attr = parseNextAttribute(html, index) ?: return null
            if (!seenNames.add(attr.name) || attr.name == "src" || attr.name.startsWith("on")) return null
            when (attr.name) {
                "sandbox" -> sandboxValue = attr.rawValue
                "srcdoc" -> srcdocRawValue = attr.rawValue
            }
            index = attr.nextIndex
        }
        return null
    }

    private fun parseNextAttribute(html: String, start: Int): ParsedAttribute? {
        var index = start
        while (index < html.length && isAttributeNameChar(html[index])) index++
        if (index == start) return null
        val name = html.substring(start, index).lowercase()

        index = skipAsciiWhitespace(html, index)
        if (index >= html.length || html[index] != '=') return null
        index = skipAsciiWhitespace(html, index + 1)
        if (index >= html.length || html[index] != '"') return null
        index++

        val valueStart = index
        while (index < html.length && html[index] != '"') index++
        if (index >= html.length) return null
        val value = html.substring(valueStart, index)
        index++

        if (index >= html.length || (!isAsciiWhitespace(html[index]) && html[index] != '>')) return null
        return ParsedAttribute(name, value, index)
    }

    private fun skipAsciiWhitespace(text: String, start: Int): Int {
        var i = start
        while (i < text.length && isAsciiWhitespace(text[i])) i++
        return i
    }

    private fun isAsciiWhitespace(c: Char): Boolean = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000C'

    private fun isAttributeNameChar(c: Char): Boolean =
        c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '-' || c == '_'
}
