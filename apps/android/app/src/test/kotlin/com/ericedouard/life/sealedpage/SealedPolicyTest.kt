package com.ericedouard.life.sealedpage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Pure JVM tests for Walls 2, 3 and 4 (`SealedPolicy`), including byte-for-byte parity with
 * `RichVisualWebKit.swift` (declared in Gradle test inputs) and static zero-bridge verification.
 */
class SealedPolicyTest {
    /** `sealed-pages.md`: "The iPhone's `brandCSS` and CSP copied, a unit test comparing them to the Swift file". */
    @Test fun brandCssAndBaseCspMatchSwiftByteForByte() {
        val swift = File("../../ios/Kit/Sources/LifeNavigation/Navigation/RichVisualWebKit.swift").readText()

        val cspRegex = Regex("public static let contentSecurityPolicy\\s*=\\s*\"([^\"]+)\"")
        val swiftCsp = requireNotNull(cspRegex.find(swift)?.groupValues?.get(1)) {
            "Could not locate contentSecurityPolicy in RichVisualWebKit.swift"
        }
        assertEquals(swiftCsp, SealedPolicy.BASE_CSP)

        val cssRegex = Regex("private static let brandCSS = \"\"\"\\n([\\s\\S]*?)\\n\\s*\"\"\"")
        val swiftCssRaw = requireNotNull(cssRegex.find(swift)?.groupValues?.get(1)) {
            "Could not locate brandCSS in RichVisualWebKit.swift"
        }
        val swiftCss = swiftCssRaw.trimIndent()
        assertEquals(swiftCss, SealedPolicy.BRAND_CSS)

        // The same shell around the card: Life's own element, which a card's rules for `div` never name.
        val body = Regex("<body>.*</body>")
        val swiftBody = requireNotNull(body.find(swift)) { "Could not locate the shell in RichVisualWebKit.swift" }.value
        val ours = requireNotNull(body.find(SealedPolicy.wrappedVisualHtml("CARD", isDark = true, textScale = 1.0))).value
        assertEquals(swiftBody.replace("\\(fragment)", "CARD"), ours)
        assertTrue(ours.startsWith("<body><life-visual-root "))
    }

    @Test fun sanitizerDefusesEveryForbiddenElementAndPrefetchVector() {
        val attacks = listOf(
            """<link rel="preconnect" href="https://leak.example">""",
            """<link rel="dns-prefetch" href="//secret.leak.example">""",
            """<LINK rel="stylesheet" href="https://evil.example/a.css">""",
            """<link/rel="preload" href="https://evil.example">""",
            """</link>""",
            """<svg:link href="https://leak.example"/>""",
            """<meta http-equiv="refresh" content="0;url=https://evil.example">""",
            """<META name="referrer" content="unsafe-url">""",
            """<base href="https://evil.example/">""",
            """<frame src="https://evil.example">""",
            """<iframe src="https://evil.example"></iframe>""",
            """<x:iframe src="https://evil.example"></x:iframe>""",
            """<fencedframe mode="opaque-ads"></fencedframe>""",
            """<object data="https://evil.example/x.swf"></object>""",
            """<embed src="https://evil.example/x.pdf">""",
            """<portal src="https://evil.example"></portal>""",
        )
        val forbiddenTag = Regex(
            "<(?:/\\s*)?(?:[A-Za-z0-9_.-]+:)?(?:link|meta|base|frame|iframe|fencedframe|object|embed|portal)(?![A-Za-z0-9_-])",
            RegexOption.IGNORE_CASE,
        )
        for (attack in attacks) {
            val cleaned = SealedPolicy.sanitizeHtml(attack)
            assertFalse("Forbidden tag survived in: $cleaned", forbiddenTag.containsMatchIn(cleaned))
            assertTrue("Expected '< ' defusal in: $cleaned", cleaned.contains("< "))
        }
    }

    @Test fun sanitizerPreservesValidJsComparisonsAndBenignMarkup() {
        assertEquals("for (let i=0; i< base; i++) {}", SealedPolicy.sanitizeHtml("for (let i=0; i<base; i++) {}"))
        assertEquals("if (x< meta) y()", SealedPolicy.sanitizeHtml("if (x<meta) y()"))

        val benign = """<div class="card"><li class="row">Hi</li><a href="life:matter_aaaaaaaaaaaa">Open</a><img src="data:image/png;base64,AA=="><baseline>ok</baseline></div>"""
        assertEquals(benign, SealedPolicy.sanitizeHtml(benign))
    }

    @Test fun httpHeadersEnforceStrictCspSandboxTrustedTypesAndNoDnsPrefetch() {
        val scripted = SealedPolicy.responseHeaders(allowsScripts = true)
        val csp = scripted.getValue("Content-Security-Policy")
        assertTrue(csp.startsWith(SealedPolicy.BASE_CSP))
        assertTrue(csp.contains("sandbox allow-scripts"))
        assertTrue(csp.contains("frame-src 'none'"))
        assertTrue(csp.contains("worker-src 'none'"))
        assertTrue(csp.contains("require-trusted-types-for 'script'"))
        assertTrue(csp.contains("trusted-types default"))
        assertTrue(csp.contains("img-src data:"))
        assertTrue(csp.contains("font-src data:"))
        assertEquals("off", scripted["X-DNS-Prefetch-Control"])
        assertEquals("no-referrer", scripted["Referrer-Policy"])
        assertEquals("no-store", scripted["Cache-Control"])

        val scriptless = SealedPolicy.responseHeaders(allowsScripts = false)
        val mdCsp = scriptless.getValue("Content-Security-Policy")
        assertTrue(mdCsp.contains("script-src 'none'"))
        assertTrue(mdCsp.contains("sandbox;"))
        assertFalse(mdCsp.contains("allow-scripts"))
        assertEquals("off", scriptless["X-DNS-Prefetch-Control"])
        assertEquals("off", SealedPolicy.blockedHeaders()["X-DNS-Prefetch-Control"])
    }

    @Test fun allowedDocumentRequestMatchesOnlyExactMainFrameGetToSealedOrigin() {
        assertTrue(SealedPolicy.isAllowedDocumentRequest("GET", SealedPolicy.VISUAL_ORIGIN, SealedPolicy.VISUAL_ORIGIN, isForMainFrame = true))
        assertTrue(SealedPolicy.isAllowedDocumentRequest("get", SealedPolicy.PREVIEW_ORIGIN, SealedPolicy.PREVIEW_ORIGIN, isForMainFrame = true))

        // Subframe requests to the sealed origin are strictly blocked.
        assertFalse(SealedPolicy.isAllowedDocumentRequest("GET", SealedPolicy.VISUAL_ORIGIN, SealedPolicy.VISUAL_ORIGIN, isForMainFrame = false))
        assertFalse(SealedPolicy.isAllowedDocumentRequest("GET", SealedPolicy.PREVIEW_ORIGIN, SealedPolicy.PREVIEW_ORIGIN, isForMainFrame = false))

        for ((method, url) in listOf(
            "POST" to SealedPolicy.VISUAL_ORIGIN,
            "GET" to "https://visual.invalid/other",
            "GET" to "https://visual.invalid/?x=1",
            "GET" to "http://visual.invalid/",
            "GET" to "https://example.com/",
            "GET" to "file:///etc/hosts",
            "GET" to "content://com.example/data",
            "GET" to null,
            null to SealedPolicy.VISUAL_ORIGIN,
        )) {
            assertFalse("$method $url", SealedPolicy.isAllowedDocumentRequest(method, url, SealedPolicy.VISUAL_ORIGIN, isForMainFrame = true))
        }
    }

    @Test fun wrappedVisualPlacesLockdownFirstInHeadAndSanitizesFragment() {
        val doc = SealedPolicy.wrappedVisualHtml(
            fragment = """<link rel="dns-prefetch" href="//leak.invalid"><div class="card">Hello</div>""",
            isDark = true,
            textScale = 1.25,
        )
        assertTrue(doc.contains("""data-theme="dark""""))
        assertTrue(doc.contains("--scale: 1.25;"))
        val headStart = doc.indexOf("<head>")
        val firstScript = doc.indexOf("<script>")
        val styleStart = doc.indexOf("<style>")
        assertTrue(headStart in 0 until firstScript)
        assertTrue(firstScript < styleStart)
        assertFalse(doc.contains("<link "))
        assertFalse(doc.contains("<meta "))
        assertTrue(doc.contains("""< link rel="dns-prefetch""""))

        // Verify Walls 3b & 4 primitives in the lockdown script.
        val script = SealedPolicy.LOCKDOWN_SCRIPT
        for (required in listOf(
            "Reflect.apply",
            "freeze(String.prototype)",
            "freeze(RegExp.prototype)",
            """createPolicy("default"""",
            "createElement",
            "createElementNS",
            """kill(Document.prototype, "write")""",
            """kill(Document.prototype, "writeln")""",
            """kill(window, "DOMParser")""",
            """kill(DOMImplementation.prototype, "createDocument")""",
            """kill(window, "XSLTProcessor")""",
            """kill(window, "customElements")""",
            """kill(window, "CustomElementRegistry")""",
            "insertAdjacentHTML",
            "RTCPeerConnection",
            "webkitRTCPeerConnection",
            "Navigator.prototype",
            "mediaDevices",
            "getUserMedia",
            "webkitGetUserMedia",
            "sendBeacon",
            "window.stop()",
        )) {
            assertTrue("Missing lockdown guard: $required", script.contains(required))
        }
    }

    @Test fun wrappedArtifactUnconditionallyPrependsLockdownAndDefeatsHeadSpoofing() {
        val htmlWithHead = """<!doctype html><html><head><link rel="preconnect" href="https://x.test"><title>A</title></head><body><script>1</script></body></html>"""
        val wrappedHtml = SealedPolicy.wrappedArtifactHtml(htmlWithHead, allowsScripts = true)
        val lockdownPos = wrappedHtml.indexOf("createPolicy(\"default\"")
        val pageScriptPos = wrappedHtml.indexOf("<script>1</script>")
        assertTrue(wrappedHtml.startsWith("<!doctype html>\n<script>\n"))
        assertTrue(lockdownPos in 0 until pageScriptPos)
        assertFalse(wrappedHtml.contains("<link "))

        // Regression: `<head>` inside an HTML comment or attribute must never cause lockdown to splice after untrusted markup.
        for (spoof in listOf(
            """<!-- <head> --><script>evil()</script>""",
            """<html title="<head>"><script>evil()</script></html>""",
            "\uFEFF  <!DOCTYPE html><!-- <head> --><script>evil()</script>",
        )) {
            val wrapped = SealedPolicy.wrappedArtifactHtml(spoof, allowsScripts = true)
            assertTrue("Must start with lockdown script for: $spoof", wrapped.startsWith("<!doctype html>\n<script>\n"))
            val lockIdx = wrapped.indexOf("createPolicy(\"default\"")
            val evilIdx = wrapped.indexOf("<script>evil()</script>")
            assertTrue("Lockdown must precede evil() for: $spoof", lockIdx in 0 until evilIdx)
        }

        val htmlWithoutHead = """<!doctype html><script>alert(1)</script><iframe src="https://x.test"></iframe>"""
        val wrappedNoHead = SealedPolicy.wrappedArtifactHtml(htmlWithoutHead, allowsScripts = true)
        assertTrue(wrappedNoHead.indexOf("createPolicy(\"default\"") in 0 until wrappedNoHead.indexOf("<script>alert(1)</script>"))
        assertFalse(wrappedNoHead.contains("<iframe "))

        val markdown = """<!doctype html><html><head><link rel="dns-prefetch" href="//leak.test"></head><body><p>Hi</p></body></html>"""
        val wrappedMd = SealedPolicy.wrappedArtifactHtml(markdown, allowsScripts = false)
        assertFalse(wrappedMd.contains("<script"))
        assertFalse(wrappedMd.contains("<link "))

        // Verify fail-closed lockdown verification script checks all critical post-conditions.
        for (check in listOf(
            "!document.documentElement.hasAttribute('data-life-lockdown-failed')",
            "typeof RTCPeerConnection === 'undefined'",
            "typeof DOMParser === 'undefined'",
            "typeof XSLTProcessor === 'undefined'",
            "typeof navigator.sendBeacon === 'undefined'",
            "typeof document.write === 'undefined'",
            "Object.isFrozen(String.prototype)",
            "Object.isFrozen(RegExp.prototype)",
            "!Object.getOwnPropertyDescriptor(Document.prototype, 'createElement').configurable",
        )) {
            assertTrue("Missing lockdown verification check: $check", SealedPolicy.LOCKDOWN_VERIFY_SCRIPT.contains(check))
        }
    }

    @Test fun themeUpdateScriptClampsTextScaleAndUpdatesWithoutReload() {
        assertEquals(
            "document.documentElement.dataset.theme='dark';document.documentElement.style.setProperty('--scale','1.0');",
            SealedPolicy.themeUpdateScript(isDark = true, textScale = Double.NaN),
        )
        assertEquals(
            "document.documentElement.dataset.theme='light';document.documentElement.style.setProperty('--scale','0.75');",
            SealedPolicy.themeUpdateScript(isDark = false, textScale = 0.2),
        )
        assertEquals(
            "document.documentElement.dataset.theme='dark';document.documentElement.style.setProperty('--scale','2.5');",
            SealedPolicy.themeUpdateScript(isDark = true, textScale = 9.0),
        )
    }

    /** Non-negotiable security invariant: `addJavascriptInterface` is strictly forbidden in sealed WebViews. */
    @Test fun sealedPackageNeverUsesAddJavascriptInterface() {
        val dir = File("src/main/kotlin/com/ericedouard/life/sealedpage")
        val files = dir.listFiles { f -> f.extension == "kt" }.orEmpty()
        assertTrue("Expected sealedpage source files", files.isNotEmpty())
        for (file in files) {
            assertFalse("${file.name} must never call addJavascriptInterface", file.readText().contains("addJavascriptInterface"))
        }
    }
}
