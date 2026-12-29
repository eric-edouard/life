package com.ericedouard.life.sealedpage

/**
 * Walls 2, 3 and 4 for sealed WebViews on Android (`docs/plans/2026-12-23-android-parity/sealed-pages.md`).
 * Pure Kotlin: CSP headers, HTML fragment sanitizer, inline `<head>` Trusted Types + DOM/WebRTC lockdown script,
 * and Life's brand CSS copied from `RichVisualWebKit.swift` (compared byte-for-byte in unit tests).
 */
object SealedPolicy {
    /** App-served origin answered in `shouldInterceptRequest` for in-thread visuals. */
    const val VISUAL_ORIGIN = "https://visual.invalid/"

    /** App-served origin answered in `shouldInterceptRequest` for private artifact previews. */
    const val PREVIEW_ORIGIN = "https://preview.invalid/"

    /** Exact copy of `RichVisualWebKit.contentSecurityPolicy` (verified against Swift by `SealedPolicyTest`). */
    const val BASE_CSP =
        "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;"

    /** HTTP CSP for scripted visuals and `html` artifact previews: iPhone's CSP + opaque sandbox + Trusted Types. */
    const val SCRIPTED_CSP =
        "$BASE_CSP sandbox allow-scripts; frame-src 'none'; worker-src 'none'; require-trusted-types-for 'script'; trusted-types default"

    /** HTTP CSP for scriptless (`markdown`) artifact previews: no scripts, opaque sandbox, inline CSS & `data:` media only. */
    const val SCRIPTLESS_CSP =
        "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:; font-src data:; sandbox; frame-src 'none'; worker-src 'none'"

    /** HTTP headers served with the app's own intercepted HTML document. */
    fun responseHeaders(allowsScripts: Boolean): Map<String, String> = mapOf(
        "Content-Security-Policy" to if (allowsScripts) SCRIPTED_CSP else SCRIPTLESS_CSP,
        "X-DNS-Prefetch-Control" to "off",
        "Referrer-Policy" to "no-referrer",
        "Cache-Control" to "no-store",
    )

    /** HTTP headers for every other intercepted request, always answered empty. */
    fun blockedHeaders(): Map<String, String> = mapOf(
        "X-DNS-Prefetch-Control" to "off",
        "Cache-Control" to "no-store",
    )

    /** Elements that can trigger DNS prefetch, preconnect, navigation, subframes or plugins past CSP. */
    val FORBIDDEN_ELEMENTS: Set<String> = setOf(
        "link", "meta", "base", "frame", "iframe", "fencedframe", "object", "embed", "portal",
    )

    /**
     * Matches `<` directly before optional `/` and optional `prefix:` and any forbidden element name
     * (case-insensitive, not followed by a tag-name continuation char). Replacing `<` with `< ` defuses
     * the HTML tag while keeping JavaScript comparisons like `i<base` valid (`i< base`).
     */
    private val FORBIDDEN_TAG_OPEN = Regex(
        "<(?=(?:/\\s*)?(?:[A-Za-z0-9_.-]+:)?(?:link|meta|base|frame|iframe|fencedframe|object|embed|portal)(?![A-Za-z0-9_-]))",
        RegexOption.IGNORE_CASE,
    )

    /** Wall 3a: defuses every forbidden element in a fragment or HTML document before WebView parses it. */
    fun sanitizeHtml(html: String): String = FORBIDDEN_TAG_OPEN.replace(html, "< ")

    /**
     * Exact copy of `RichVisualWebKit.brandCSS` (verified byte-for-byte against Swift by `SealedPolicyTest`).
     */
    val BRAND_CSS: String = """
        :root {
          --bg: light-dark(#f3f4f5, #000000);
          --fg: light-dark(#0d0e11, #fff8ea);
          --card: light-dark(#e8e9eb, #0b0c0e);
          --tile: light-dark(#e8e9eb, #111214);
          --sheet: light-dark(#f3f4f5, #000000);
          --paper: light-dark(#fbfbfa, #131416);
          --muted: light-dark(#57544f, #8a867e);
          --faint: light-dark(#6c6964, #85817a);
          --line: light-dark(#d8d9dc, #1f2024);
          --flag: light-dark(#b3412b, #f0896f);
          --ai: light-dark(#33468f, #9aa8ec);
          --ok: light-dark(#2c7a4b, #78b88a);
          --on: light-dark(#f3f4f5, #000000);
          --sans: "DM Sans", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
          --font-mono: ui-monospace, "SF Mono", Menlo, monospace;
          --tint: color-mix(in srgb, var(--fg) 10%, transparent);
          --glass: color-mix(in srgb, var(--fg) 14%, transparent);
          --wash: color-mix(in srgb, var(--fg) 5%, transparent);
          --control-radius: 12px;
          --block-radius: 18px;
          --panel-radius: 22px;
          --text-thread-body: 17px;
          --text-header: 19px;
          --text-title: 16px;
          --text-body: 15px;
          --text-line: 13.5px;
          --text-heading: 13px;
          --text-meta: 11.5px;
          --scale: 1;
          color-scheme: light dark;
        }
        :root[data-theme="light"] { color-scheme: light; }
        :root[data-theme="dark"] { color-scheme: dark; }
        *, *::before, *::after { box-sizing: border-box; }
        html, body {
          margin: 0;
          padding: 0;
          background: transparent;
          color: var(--fg);
          font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
          font-size: calc(var(--text-body) * var(--scale));
          line-height: 1.42;
          -webkit-text-size-adjust: 100%;
          overflow-x: hidden;
        }
        html, body, #life-visual-root { display: block !important; }
        body, #life-visual-root { color-scheme: inherit !important; }
        #life-visual-root { width: 100%; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
        svg, img, canvas, video { max-width: 100%; height: auto; }
        h1, h2, h3 { font-family: var(--sans); margin: 0; font-weight: 600; letter-spacing: -0.01em; }
        p { margin: 0; }
        a { color: var(--ai); text-decoration: none; -webkit-tap-highlight-color: transparent; }
        button {
          font: inherit;
          color: inherit;
          background: var(--tint);
          border: 0;
          border-radius: 999px;
          padding: 10px 16px;
          min-height: 44px;
          cursor: pointer;
          -webkit-tap-highlight-color: transparent;
          user-select: none;
        }
        .card { background: var(--card); border-radius: var(--block-radius); padding: 16px; border: 0; box-shadow: none; }
        .tile { background: var(--tile); border-radius: var(--control-radius); padding: 12px; border: 0; }
        .stack { display: flex; flex-direction: column; gap: 10px; }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
        .num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1; }
        .muted { color: var(--muted); font-size: calc(var(--text-line) * var(--scale)); }
        .meta { color: var(--faint); font-size: calc(var(--text-meta) * var(--scale)); }
        .pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: var(--tint); font-size: calc(var(--text-heading) * var(--scale)); font-weight: 600; }
        .quote { border-left: 2px solid var(--line); padding-left: 12px; color: var(--muted); }
        .ref {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 9px;
          border-radius: 999px;
          background: var(--tint);
          color: var(--fg);
          font-weight: 500;
          line-height: 1.3;
          vertical-align: baseline;
        }
        .ref::after { content: "↗"; color: var(--muted); font-size: 0.85em; }
        .ref:active { opacity: 0.65; }
        .ref-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          min-height: 44px;
          padding: 10px 12px;
          border-radius: var(--control-radius);
          background: var(--tile);
          color: var(--fg);
          font-weight: 500;
        }
        .ref-row::after { content: "↗"; color: var(--muted); font-size: 0.9em; flex-shrink: 0; }
        .ref-row:active { opacity: 0.72; }
        .flag { color: var(--flag); }
        .ai { color: var(--ai); }
        .ok { color: var(--ok); }
        @keyframes lifeStreamIn {
          from { opacity: 0; transform: translateY(6px); filter: blur(4px); }
          to { opacity: 1; transform: translateY(0); filter: blur(0); }
        }
        .life-stream-in {
          animation: lifeStreamIn 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        @media (prefers-reduced-motion: reduce) {
          .life-stream-in { animation: none; }
        }
    """.trimIndent()

    /**
     * Walls 3b and 4: first `<script>` in the app's own `<head>`.
     * Captures primitives via `Reflect.apply`, freezes `String.prototype` and `RegExp.prototype`, installs the default
     * Trusted Types HTML sanitizer policy, overrides `createElement`/`createElementNS` (non-configurable, coercing names
     * once to prevent `toString()` TOCTOU), kills `document.write`/`writeln`, `DOMParser`, `DOMImplementation.createDocument`,
     * `XSLTProcessor`, `customElements`/`CustomElementRegistry`, `*HTML*` methods except `insertAdjacentHTML`,
     * all `RTC*`/`webkitRTC*`/`mozRTC*` globals, and `mediaDevices`/`getUserMedia`/`webkitGetUserMedia`/`sendBeacon`
     * on `Navigator.prototype`. Calls `window.stop()` and sets `data-life-lockdown-failed` if anything throws.
     */
    val LOCKDOWN_SCRIPT: String = """
        (() => {
          "use strict";
          try {
            const apply = Reflect.apply;
            const defProp = Object.defineProperty;
            const freeze = Object.freeze;
            const getOwnNames = Object.getOwnPropertyNames;
            const strReplace = String.prototype.replace;
            const strLower = String.prototype.toLowerCase;
            const strLastIndexOf = String.prototype.lastIndexOf;
            const strSlice = String.prototype.slice;
            const strIncludes = String.prototype.includes;
            const regexTest = RegExp.prototype.test;
            const badTagRe = /<(?=(?:\/\s*)?(?:[A-Za-z0-9_.-]+:)?(?:link|meta|base|frame|iframe|fencedframe|object|embed|portal)(?![A-Za-z0-9_-]))/gi;
            const badNames = freeze({
              __proto__: null,
              link: 1, meta: 1, base: 1, frame: 1, iframe: 1,
              fencedframe: 1, object: 1, embed: 1, portal: 1
            });
            const sanitize = (input) => apply(strReplace, "" + input, [badTagRe, "< "]);
            const localLower = (raw) => {
              const colon = apply(strLastIndexOf, raw, [":"]);
              const local = colon >= 0 ? apply(strSlice, raw, [colon + 1]) : raw;
              return apply(strLower, local, []);
            };
            const kill = (obj, prop) => {
              if (!obj) return;
              try {
                defProp(obj, prop, {
                  value: undefined,
                  writable: false,
                  enumerable: false,
                  configurable: false
                });
              } catch (_) {}
            };
            freeze(String.prototype);
            freeze(RegExp.prototype);
            if (typeof trustedTypes !== "undefined" && trustedTypes && typeof trustedTypes.createPolicy === "function") {
              trustedTypes.createPolicy("default", {
                createHTML: (input) => sanitize(input),
                createScript: (input) => "" + input,
                createScriptURL: () => { throw new TypeError("Blocked"); }
              });
            } else {
              throw new Error("TrustedTypes unavailable");
            }
            const origCreate = Document.prototype.createElement;
            const origCreateNS = Document.prototype.createElementNS;
            defProp(Document.prototype, "createElement", {
              value: function(tagName, options) {
                const raw = "" + tagName;
                const safe = badNames[localLower(raw)] ? "span" : raw;
                return apply(origCreate, this, options !== undefined ? [safe, options] : [safe]);
              },
              writable: false,
              enumerable: true,
              configurable: false
            });
            defProp(Document.prototype, "createElementNS", {
              value: function(ns, qualifiedName, options) {
                const raw = "" + qualifiedName;
                if (badNames[localLower(raw)]) {
                  return apply(origCreate, this, ["span"]);
                }
                return apply(origCreateNS, this, options !== undefined ? [ns, raw, options] : [ns, raw]);
              },
              writable: false,
              enumerable: true,
              configurable: false
            });
            kill(Document.prototype, "write");
            kill(Document.prototype, "writeln");
            kill(document, "write");
            kill(document, "writeln");
            kill(window, "DOMParser");
            if (typeof DOMImplementation !== "undefined") {
              kill(DOMImplementation.prototype, "createDocument");
              kill(DOMImplementation.prototype, "createHTMLDocument");
            }
            if (document.implementation) {
              kill(document.implementation, "createDocument");
              kill(document.implementation, "createHTMLDocument");
            }
            kill(window, "XSLTProcessor");
            kill(window, "customElements");
            kill(window, "CustomElementRegistry");
            kill(window, "open");
            const htmlTargets = [
              typeof Document !== "undefined" ? Document : null,
              typeof Document !== "undefined" ? Document.prototype : null,
              typeof Element !== "undefined" ? Element.prototype : null,
              typeof ShadowRoot !== "undefined" ? ShadowRoot.prototype : null,
              typeof DocumentFragment !== "undefined" ? DocumentFragment.prototype : null,
              typeof Range !== "undefined" ? Range.prototype : null
            ];
            for (const target of htmlTargets) {
              if (!target) continue;
              for (const prop of getOwnNames(target)) {
                if (prop === "insertAdjacentHTML" || prop === "innerHTML" || prop === "outerHTML") continue;
                if (apply(strIncludes, prop, ["HTML"])) {
                  kill(target, prop);
                }
              }
            }
            const rtcNames = [
              "RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection",
              "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate",
              "RTCIceTransport", "RTCDtlsTransport", "RTCRtpSender",
              "RTCRtpReceiver", "RTCRtpTransceiver", "RTCSctpTransport"
            ];
            for (const name of rtcNames) kill(window, name);
            const rtcRe = /^(?:webkit|moz)?RTC/;
            for (const prop of getOwnNames(window)) {
              if (apply(regexTest, rtcRe, [prop])) kill(window, prop);
            }
            const navProto = typeof Navigator !== "undefined" ? Navigator.prototype : Object.getPrototypeOf(navigator);
            for (const prop of ["mediaDevices", "getUserMedia", "webkitGetUserMedia", "sendBeacon"]) {
              kill(navProto, prop);
              kill(navigator, prop);
            }
          } catch (_) {
            try { window.stop(); } catch (__) {}
            try { document.documentElement.setAttribute("data-life-lockdown-failed", "1"); } catch (__) {}
          }
        })();
    """.trimIndent()

    /**
     * Wraps a model HTML fragment inside the host brand shell with Walls 3 & 4 first in `<head>`. The root is Life's own
     * element, its display and theme locked, so a fragment's `div`, `body` or `*` rules never lay out the shell.
     */
    fun wrappedVisualHtml(
        fragment: String,
        isDark: Boolean,
        textScale: Double = 1.0,
        fontFaceCss: String = "",
    ): String {
        val theme = if (isDark) "dark" else "light"
        val safeScale = clampedTextScale(textScale)
        val safeFragment = sanitizeHtml(fragment)
        return """
            <!doctype html>
            <html lang="en" data-theme="$theme">
            <head>
            <script>
            $LOCKDOWN_SCRIPT
            </script>
            <style>
            $fontFaceCss
            $BRAND_CSS
            :root { --scale: $safeScale; }
            </style>
            </head>
            <body><life-visual-root id="life-visual-root">$safeFragment</life-visual-root></body>
            </html>
        """.trimIndent()
    }

    /**
     * Fail-closed post-load check: requires `evaluateJavascript` to return exact `"true"` confirming
     * that `LOCKDOWN_SCRIPT` ran to completion and every critical lockdown post-condition holds.
     */
    const val LOCKDOWN_VERIFY_SCRIPT: String =
        "(!document.documentElement.hasAttribute('data-life-lockdown-failed') && " +
            "typeof RTCPeerConnection === 'undefined' && " +
            "typeof DOMParser === 'undefined' && " +
            "typeof XSLTProcessor === 'undefined' && " +
            "typeof navigator.sendBeacon === 'undefined' && " +
            "typeof document.write === 'undefined' && " +
            "Object.isFrozen(String.prototype) && " +
            "Object.isFrozen(RegExp.prototype) && " +
            "!Object.getOwnPropertyDescriptor(Document.prototype, 'createElement').configurable)"

    private val LEADING_DOCTYPE = Regex("^\uFEFF?\\s*(?:<!doctype[^>]*>\\s*)?", RegexOption.IGNORE_CASE)

    /**
     * Wraps a digest-verified inner artifact HTML document for Android's sealed preview origin.
     * Sanitizes forbidden elements for both markdown and html artifacts. When `allowsScripts` is true,
     * strips only optional leading BOM/whitespace/`<!doctype ...>` and unconditionally prepends
     * `LOCKDOWN_SCRIPT` ahead of the untrusted HTML (never regex-splicing into `<head>`).
     */
    fun wrappedArtifactHtml(innerDocument: String, allowsScripts: Boolean): String {
        val sanitized = sanitizeHtml(innerDocument)
        if (!allowsScripts) return sanitized
        val body = LEADING_DOCTYPE.replaceFirst(sanitized, "")
        return "<!doctype html>\n<script>\n$LOCKDOWN_SCRIPT\n</script>\n$body"
    }

    /** Matches `RichVisualWebKit.themeUpdateScript`: updates theme and text scale without reloading. */
    fun themeUpdateScript(isDark: Boolean, textScale: Double): String {
        val theme = if (isDark) "dark" else "light"
        val safeScale = clampedTextScale(textScale)
        return "document.documentElement.dataset.theme='$theme';document.documentElement.style.setProperty('--scale','$safeScale');"
    }

    /** Matches `RichVisualWebKit`'s clamp `0.75..2.5` (default `1.0`). */
    fun clampedTextScale(textScale: Double): Double =
        if (textScale.isFinite() && textScale > 0.0) textScale.coerceIn(0.75, 2.5) else 1.0

    /** Whether an intercepted request is the one exact main-frame GET document URL we answer with HTML. */
    fun isAllowedDocumentRequest(
        method: String?,
        url: String?,
        expectedOrigin: String,
        isForMainFrame: Boolean,
    ): Boolean = isForMainFrame && method.equals("GET", ignoreCase = true) && url == expectedOrigin
}
