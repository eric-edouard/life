package com.ericedouard.life.sealedpage

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readArtifactPreview
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for SHA-256 digest verification (`SealedDigest`), `ArtifactRef`, `ArtifactPreviewSecurity`
 * (ported from `ArtifactPreviewWebKitTests.swift`), and `LifeAPI.readArtifactPreview`.
 */
class SealedSecurityAndArtifactTest {
    private fun hostEscapeHTML(raw: String): String = raw
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&#39;")

    private fun makeHostWrapper(title: String, sandbox: String, innerDocument: String): String {
        val escapedTitle = hostEscapeHTML(title)
        val escapedSrcdoc = hostEscapeHTML(innerDocument)
        return """
            <!doctype html>
            <html lang="en"><head><meta charset="utf-8"><title>$escapedTitle</title></head>
            <body><div class="life-shell">
            <iframe class="life-frame" title="$escapedTitle" sandbox="$sandbox" referrerpolicy="no-referrer" srcdoc="$escapedSrcdoc"></iframe>
            </div></body></html>
        """.trimIndent()
    }

    private fun makePayload(
        title: String,
        format: String,
        sandbox: String,
        innerDocument: String,
        overrideDocumentDigest: String? = null,
    ): ArtifactPreviewPayload {
        val wrapper = makeHostWrapper(title, sandbox, innerDocument)
        val documentDigest = overrideDocumentDigest ?: SealedDigest.sha256Hex(innerDocument)
        val wrapperDigest = SealedDigest.sha256Hex(wrapper)
        val manifestDigest = SealedDigest.sha256Hex("$wrapperDigest:$documentDigest")
        val manifest = ArtifactPreviewManifest(
            artifactId = "art_0123456789abcdef",
            revisionId = "rev_fedcba9876543210",
            title = title,
            format = format,
            digest = manifestDigest,
            wrapperDigest = wrapperDigest,
            documentDigest = documentDigest,
            bytes = wrapper.toByteArray(Charsets.UTF_8).size,
        )
        return ArtifactPreviewPayload(manifest, wrapper, manifestDigest)
    }

    @Test fun sealedDigestVerifiesSha256AndFailsClosedOnMismatchOrMalformed() {
        val html = "<div class='card'>Hi</div>"
        val expected = SealedDigest.sha256Hex(html)
        assertEquals(64, expected.length)
        assertEquals(expected.substring(0, 16), SealedDigest.shortDigest(html))

        assertTrue(SealedDigest.matches(html, expected))
        assertTrue(SealedDigest.matches(html, expected.uppercase()))
        assertTrue(SealedDigest.equalsHex(expected, expected.uppercase()))
        assertFalse(SealedDigest.equalsHex("", ""))
        assertFalse(SealedDigest.equalsHex("not-hex", "not-hex"))
        assertFalse(SealedDigest.matches(html, SealedDigest.sha256Hex("tampered")))
        assertFalse(SealedDigest.matches(html, ""))
        assertFalse(SealedDigest.matches(html, "not-a-digest"))
        assertFalse(SealedDigest.matches(html, expected.dropLast(1)))
        assertFalse(SealedDigest.matches(html, null))

        // Visual verification: absent server digest passes; present digest must match exactly.
        assertTrue(SealedDigest.verifyVisual(html, null))
        assertTrue(SealedDigest.verifyVisual(html, expected))
        assertFalse(SealedDigest.verifyVisual(html, SealedDigest.sha256Hex("other")))
        assertFalse(SealedDigest.verifyVisual(html, "bad"))
    }

    @Test fun artifactRefParsesValidRefsAndRejectsMalformedOnes() {
        val ref = ArtifactRef.parse("life:artifact:art_0123456789abcdef/rev_fedcba9876543210")
        assertEquals(ArtifactRef("art_0123456789abcdef", "rev_fedcba9876543210"), ref)
        assertEquals("artifact:art_0123456789abcdef/rev_fedcba9876543210", ref?.rawValue)
        assertEquals(ref, ArtifactRef.parse("artifact:art_0123456789abcdef/rev_fedcba9876543210"))

        for (bad in listOf(
            "artifact:art_0123456789ABCDEF/rev_fedcba9876543210",
            "artifact:art_short/rev_fedcba9876543210",
            "artifact:art_0123456789abcdef/rev_short",
            "artifact:art_0123456789abcdef/rev_fedcba9876543210/extra",
            "artifact:../art_0123456789abcdef/rev_fedcba9876543210",
            "matter_0123456789ab",
            "",
        )) {
            assertNull(bad, ArtifactRef.parse(bad))
        }
    }

    /** Exact port of `ArtifactPreviewWebKitTests.artifactPreviewPrepareExtractsHostSrcdocVerifiesDigestAndPreservesSnapshot`. */
    @Test fun artifactPreviewExtractsHostSrcdocVerifiesDigestAndRejectsMarkdownScripts() {
        val innerDocument = """
            <!doctype html>
            <html lang="en">
            <head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; script-src &#39;none&#39;">
            <title>Sandbox &amp; srcdoc Guide</title>
            <style>body { font-family: 'Segoe UI', sans-serif; }</style>
            </head>
            <body><p>Use sandbox="allow-scripts" and &lt;code&gt;srcdoc&lt;/code&gt; carefully &amp;amp; cleanly.</p></body>
            </html>
        """.trimIndent()
        val title = """Sandbox srcdoc="trap" & 'quotes'"""
        val payload = makePayload(title, format = "markdown", sandbox = "", innerDocument = innerDocument)

        val prepared = requireNotNull(ArtifactPreviewSecurity.prepare(payload))
        assertEquals(innerDocument, prepared.documentHTML)
        assertFalse(prepared.sandboxAllowsScripts)

        val htmlPayload = makePayload("Paddle", format = "html", sandbox = "allow-scripts", innerDocument = innerDocument)
        val preparedHtml = requireNotNull(ArtifactPreviewSecurity.prepare(htmlPayload))
        assertTrue(preparedHtml.sandboxAllowsScripts)

        // Mismatched document digest fails closed.
        val badDigest = makePayload(
            title, format = "markdown", sandbox = "", innerDocument = innerDocument,
            overrideDocumentDigest = SealedDigest.sha256Hex("wrong"),
        )
        assertNull(ArtifactPreviewSecurity.prepare(badDigest))

        // Markdown draft requesting allow-scripts fails closed.
        val markdownScripts = makePayload("Markdown", format = "markdown", sandbox = "allow-scripts", innerDocument = innerDocument)
        assertNull(ArtifactPreviewSecurity.prepare(markdownScripts))
    }

    @Test fun artifactPreviewRejectsTamperedWrappersAndUnsafeSandboxTokens() {
        val inner = "<p>ok</p>"
        val digest = SealedDigest.sha256Hex(inner)
        val escaped = hostEscapeHTML(inner)

        val tampered = listOf(
            """<html><script>evil()</script><iframe sandbox="" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="" srcdoc="$escaped"></iframe><iframe sandbox="" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="allow-same-origin" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="allow-scripts allow-top-navigation" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="" src="https://evil.test" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="" onload="evil()" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="" sandbox="" srcdoc="$escaped"></iframe></html>""",
            """<html><iframe sandbox="" srcdoc=""></iframe></html>""",
            """<html><p>no iframe</p></html>""",
        )
        for (wrapper in tampered) {
            assertNull("Must reject tampered wrapper: $wrapper", ArtifactPreviewSecurity.prepare(wrapper, digest))
        }
    }

    @Test fun artifactApiVerifiesManifestWrapperAndHeaderDigestsOverHttp() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val api = LifeAPI(client, store.held!!.pairingId)
        val ref = ArtifactRef("art_0123456789abcdef", "rev_fedcba9876543210")

        val inner = "<p>Kyoto Plan</p>"
        val payload = makePayload("Kyoto Plan", format = "markdown", sandbox = "", innerDocument = inner)
        val manifestJson = """
            {"manifest":{
              "artifactId":"${payload.manifest.artifactId}",
              "revisionId":"${payload.manifest.revisionId}",
              "title":"${payload.manifest.title}",
              "format":"${payload.manifest.format}",
              "digest":"${payload.manifest.digest}",
              "wrapperDigest":"${payload.manifest.wrapperDigest}",
              "documentDigest":"${payload.manifest.documentDigest}",
              "bytes":${payload.manifest.bytes},
              "warnings":[]
            }}
        """.trimIndent()

        var previewBody = payload.wrapperHTML
        var previewContentType = "application/octet-stream"
        var previewDigestHeader = payload.manifest.digest
        var sawNoStore = true

        life.artifacts = { ex ->
            if (ex.requestHeaders.getFirst("Cache-Control") != "no-store") sawNoStore = false
            when {
                ex.requestURI.path.endsWith("/manifest") -> ex.answer(200, manifestJson, "application/json")
                ex.requestURI.path.endsWith("/preview") -> {
                    ex.responseHeaders.add("X-Life-Artifact-Digest", previewDigestHeader)
                    ex.answer(200, previewBody, previewContentType)
                }
                else -> ex.answer(404)
            }
        }

        runBlocking {
            val loaded = api.readArtifactPreview(ref)
            assertTrue(sawNoStore)
            assertEquals(payload.manifest, loaded.manifest)
            assertEquals(payload.wrapperHTML, loaded.wrapperHTML)
            assertNotNull(ArtifactPreviewSecurity.prepare(loaded))

            // Tampered wrapper bytes fail closed.
            previewBody = payload.wrapperHTML + "<!-- tampered -->"
            var failed = false
            try { api.readArtifactPreview(ref) } catch (_: LifeError) { failed = true }
            assertTrue("Tampered preview bytes must fail", failed)
            previewBody = payload.wrapperHTML

            // Wrong X-Life-Artifact-Digest header fails closed.
            previewDigestHeader = SealedDigest.sha256Hex("wrong")
            failed = false
            try { api.readArtifactPreview(ref) } catch (_: LifeError) { failed = true }
            assertTrue("Mismatched digest header must fail", failed)
            previewDigestHeader = payload.manifest.digest

            // Non-64-hex manifest + header digest fails closed even if strings match.
            val badManifest = payload.manifest.copy(digest = "not-a-64-char-hex-digest")
            assertNull(
                ArtifactPreviewSecurity.verifyDownload(
                    ref = ref,
                    manifest = badManifest,
                    previewBytes = payload.wrapperHTML.toByteArray(Charsets.UTF_8),
                    contentType = "application/octet-stream",
                    headerDigest = "not-a-64-char-hex-digest",
                ),
            )

            // Wrong content-type (e.g. text/html instead of application/octet-stream) fails closed.
            previewContentType = "text/html"
            failed = false
            try { api.readArtifactPreview(ref) } catch (_: LifeError) { failed = true }
            assertTrue("Non-octet-stream preview must fail", failed)
        }
    }
}
