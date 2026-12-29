#if canImport(WebKit)
    import Foundation
    import WebKit
    import os

    /// Shared WebKit configuration, host brand shell, strict CSP/WebRTC lockdown, isolated `.defaultClient` bridges
    /// and navigation policy for in-thread generative `visual` blocks (used by both the iOS app and macOS Kit tests).
    @preconcurrency @MainActor
    public enum RichVisualWebKit {
        public static let heightHandlerName = "lifeHeight"
        public static let linkHandlerName = "lifeLink"
        public static let minHeight: CGFloat = 44
        public static let maxHeight: CGFloat = 2400
        public static let contentBlockingIdentifier = "life-rich-visual-network-block-v1"

        /// Engine-level defense in depth: blocks every network scheme (`http`, `https`, `ws`, `wss`, `ftp`).
        /// WebKit's content-blocker regex engine does not support `|` disjunctions, so each scheme gets its own rule.
        public static let contentBlockingRulesJSON = """
            [
              { "trigger": { "url-filter": "^https?:", "url-filter-is-case-sensitive": false }, "action": { "type": "block" } },
              { "trigger": { "url-filter": "^wss?:", "url-filter-is-case-sensitive": false }, "action": { "type": "block" } },
              { "trigger": { "url-filter": "^ftp:", "url-filter-is-case-sensitive": false }, "action": { "type": "block" } }
            ]
            """

        /// Strict CSP permitting inline CSS/JS and `data:` media/fonts only; blocks all network, forms, bases, objects, frames.
        public static let contentSecurityPolicy =
            "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;"

        /// Injected at `.atDocumentStart` in `.page` before any visual script runs: removes WebRTC / mediaDevices / sendBeacon
        /// APIs with non-configurable properties so ICE/STUN UDP traffic cannot bypass CSP.
        public static let webrtcLockdownScript = """
            (() => {
              "use strict";
              const kill = (obj, prop) => {
                if (!obj) return;
                try {
                  Object.defineProperty(obj, prop, {
                    value: undefined,
                    writable: false,
                    enumerable: false,
                    configurable: false
                  });
                } catch (_) {}
              };
              const rtcNames = [
                "RTCPeerConnection",
                "webkitRTCPeerConnection",
                "mozRTCPeerConnection",
                "RTCDataChannel",
                "RTCSessionDescription",
                "RTCIceCandidate",
                "RTCIceTransport",
                "RTCDtlsTransport",
                "RTCRtpSender",
                "RTCRtpReceiver",
                "RTCRtpTransceiver",
                "RTCSctpTransport"
              ];
              for (const name of rtcNames) {
                kill(window, name);
              }
              kill(navigator, "mediaDevices");
              kill(navigator, "getUserMedia");
              kill(navigator, "webkitGetUserMedia");
              kill(navigator, "sendBeacon");
            })();
            """

        /// Injected in `WKContentWorld.defaultClient` (isolated from generated `.page` JS):
        /// 1. Reports document height changes via `lifeHeight` (unforgeable by page scripts).
        /// 2. Captures only genuine `event.isTrusted === true` clicks on `<a href="life:...">` and posts to `lifeLink`.
        public static let isolatedBridgeScript = """
            (() => {
              "use strict";
              const postHeight = () => {
                const body = document.body;
                const doc = document.documentElement;
                if (!body || !doc) return;
                const root = document.getElementById("life-visual-root");
                const measured = root
                  ? Math.ceil(root.getBoundingClientRect().height)
                  : Math.ceil(Math.max(body.scrollHeight, doc.scrollHeight));
                const overflowX = root
                  ? root.scrollWidth > root.clientWidth + 1
                  : Math.max(doc.scrollWidth, body.scrollWidth) > window.innerWidth + 1;
                if (Number.isFinite(measured) && measured > 0) {
                  try {
                    window.webkit.messageHandlers.\(heightHandlerName).postMessage({ h: measured, ox: overflowX });
                  } catch (_) {}
                }
              };
              if (typeof ResizeObserver !== "undefined") {
                const ro = new ResizeObserver(postHeight);
                if (document.body) ro.observe(document.body);
                const root = document.getElementById("life-visual-root");
                if (root) ro.observe(root);
              }
              window.addEventListener("load", postHeight);
              postHeight();
              setTimeout(postHeight, 0);
              if (typeof requestAnimationFrame !== "undefined") {
                requestAnimationFrame(postHeight);
              }
              document.addEventListener("click", (ev) => {
                if (!ev || ev.isTrusted !== true) return;
                let node = ev.target;
                while (node && node.nodeType === 1) {
                  if (node.tagName === "A") {
                    const href = node.getAttribute("href") || "";
                    if (href.startsWith("life:")) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      try {
                        window.webkit.messageHandlers.\(linkHandlerName).postMessage(href);
                      } catch (_) {}
                    }
                    return;
                  }
                  node = node.parentElement;
                }
              }, true);
            })();
            """

        /// Life brand tokens (matching `assets/brand/tokens.css`, without remote `@import`) + small zero-border micro-kit.
        private static let brandCSS = """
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
            """

        /// Compiles the fail-closed network-blocking `WKContentRuleList`.
        public static func compileBlockingRules(
            identifier: String = contentBlockingIdentifier
        ) async -> WKContentRuleList? {
            guard let store = WKContentRuleListStore.default() else { return nil }
            do {
                return try await store.compileContentRuleList(
                    forIdentifier: identifier,
                    encodedContentRuleList: contentBlockingRulesJSON
                )
            } catch {
                Logger(subsystem: "com.ericedouard.life", category: "rich-visual")
                    .error("Failed to compile rich-visual content rules: \(String(describing: type(of: error)))")
                return nil
            }
        }

        /// Returns true if the HTML fragment contains a `<script` tag (requires a full document load to execute JS).
        public static func hasScriptTag(_ html: String) -> Bool {
            html.range(of: "<script", options: .caseInsensitive) != nil
        }

        /// Sanitizes partial streaming HTML so incomplete trailing tags or `<script>` / unclosed `<style>` blocks
        /// never flash broken markup while streaming.
        public static func streamingSafeFragment(_ html: String) -> String {
            var s = html
            // Strip complete <script ...>...</script> blocks during streaming (executed only on settled `.ready`).
            while let open = s.range(of: "<script", options: .caseInsensitive) {
                guard
                    let close = s.range(of: "</script>", options: .caseInsensitive, range: open.upperBound..<s.endIndex)
                else {
                    s.removeSubrange(open.lowerBound..<s.endIndex)
                    break
                }
                s.removeSubrange(open.lowerBound..<close.upperBound)
            }
            // Trim an unclosed trailing <style ... without </style> so partial CSS rules never break layout.
            if let lastStyleOpen = s.range(of: "<style", options: [.caseInsensitive, .backwards]) {
                let afterOpen = lastStyleOpen.upperBound..<s.endIndex
                if s.range(of: "</style>", options: [.caseInsensitive, .backwards], range: afterOpen) == nil {
                    s.removeSubrange(lastStyleOpen.lowerBound..<s.endIndex)
                }
            }
            // Trim an incomplete trailing `<...` tag that has no closing `>`.
            if let lastLT = s.lastIndex(of: "<") {
                let tail = s[lastLT...]
                if !tail.contains(">") {
                    s.removeSubrange(lastLT..<s.endIndex)
                }
            }
            return s
        }

        /// JavaScript executed in `WKContentWorld.defaultClient` to smoothly patch `#life-visual-root` during
        /// streaming: preserves already-rendered DOM nodes (zero flicker), strips inline `on*` event handlers while
        /// `!isSettled` so no JS executes before server validation, and applies `.life-stream-in` fade+rise to newly
        /// added elements.
        public static func streamingPatchScript(fragment: String, isSettled: Bool = false) -> String {
            let safe = streamingSafeFragment(fragment)
            let encoded =
                (try? JSONSerialization.data(withJSONObject: [safe]))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
            let stripHandlers = isSettled ? "false" : "true"
            return """
                (() => {
                  const root = document.getElementById("life-visual-root");
                  if (!root) return;
                  const html = (\(encoded))[0];
                  const stripHandlers = \(stripHandlers);
                  const tpl = document.createElement("template");
                  tpl.innerHTML = html;
                  if (stripHandlers) {
                    const scrub = (node) => {
                      if (node.nodeType === 1) {
                        for (const attr of Array.from(node.attributes)) {
                          if (/^on/i.test(attr.name)) node.removeAttribute(attr.name);
                        }
                      }
                      for (const child of Array.from(node.childNodes)) scrub(child);
                    };
                    scrub(tpl.content);
                  }
                  const patch = (target, source) => {
                    const next = Array.from(source.childNodes);
                    while (target.childNodes.length > next.length) {
                      target.removeChild(target.lastChild);
                    }
                    for (let i = 0; i < next.length; i++) {
                      const src = next[i];
                      const cur = target.childNodes[i];
                      if (!cur) {
                        const clone = src.cloneNode(true);
                        if (clone.nodeType === 1 && clone.tagName !== "STYLE") {
                          clone.classList.add("life-stream-in");
                        }
                        target.appendChild(clone);
                      } else if (cur.nodeType === 3 && src.nodeType === 3) {
                        if (cur.textContent !== src.textContent) cur.textContent = src.textContent;
                      } else if (cur.nodeType === 1 && src.nodeType === 1 && cur.tagName === src.tagName) {
                        if (cur.tagName === "STYLE") {
                          if (cur.textContent !== src.textContent) cur.textContent = src.textContent;
                        } else if (cur.tagName === "SVG" || cur.namespaceURI === "http://www.w3.org/2000/svg") {
                          if (cur.outerHTML !== src.outerHTML) {
                            const clone = src.cloneNode(true);
                            target.replaceChild(clone, cur);
                          }
                        } else {
                          for (const attr of Array.from(src.attributes)) {
                            if (attr.name === "class") {
                              const hadAnim = cur.classList.contains("life-stream-in");
                              const nextClass = hadAnim ? (attr.value + " life-stream-in").trim() : attr.value;
                              if (cur.getAttribute("class") !== nextClass) cur.setAttribute("class", nextClass);
                            } else if (cur.getAttribute(attr.name) !== attr.value) {
                              cur.setAttribute(attr.name, attr.value);
                            }
                          }
                          patch(cur, src);
                        }
                      } else {
                        const clone = src.cloneNode(true);
                        if (clone.nodeType === 1 && clone.tagName !== "STYLE") {
                          clone.classList.add("life-stream-in");
                        }
                        target.replaceChild(clone, cur);
                      }
                    }
                  };
                  patch(root, tpl.content);
                  const measured = Math.ceil(root.getBoundingClientRect().height);
                  const overflowX = root.scrollWidth > root.clientWidth + 1;
                  if (Number.isFinite(measured) && measured > 0) {
                    try {
                      window.webkit.messageHandlers.\(heightHandlerName).postMessage({ h: measured, ox: overflowX });
                    } catch (_) {}
                  }
                })();
                """
        }

        /// Wraps a model HTML fragment inside the host brand shell with strict CSP. The root is Life's own element, its
        /// display and theme locked, so a fragment's `div`, `body` or `*` rules never lay out the shell.
        public static func wrappedHTML(
            fragment: String,
            isDark: Bool,
            textScale: Double = 1.0,
            fontFaceCSS: String = ""
        ) -> String {
            let theme = isDark ? "dark" : "light"
            let safeScale = textScale.isFinite && textScale > 0 ? min(max(textScale, 0.75), 2.5) : 1.0
            return """
                <!doctype html>
                <html lang="en" data-theme="\(theme)">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
                <meta http-equiv="Content-Security-Policy" content="\(contentSecurityPolicy)">
                <style>
                \(fontFaceCSS)
                \(brandCSS)
                :root { --scale: \(safeScale); }
                </style>
                </head>
                <body><life-visual-root id="life-visual-root">\(fragment)</life-visual-root></body>
                </html>
                """
        }

        /// Builds a fresh per-visual isolated `WKWebViewConfiguration`.
        public static func makeConfiguration(
            contentRuleList: WKContentRuleList,
            heightHandler: any WKScriptMessageHandler,
            linkHandler: any WKScriptMessageHandler
        ) -> WKWebViewConfiguration {
            let configuration = WKWebViewConfiguration()
            // Fresh ephemeral store per visual prevents cross-visual in-memory state sharing.
            configuration.websiteDataStore = .nonPersistent()
            configuration.defaultWebpagePreferences.allowsContentJavaScript = true
            #if os(iOS)
                configuration.allowsInlineMediaPlayback = false
                configuration.mediaTypesRequiringUserActionForPlayback = .all
            #endif
            configuration.userContentController.add(contentRuleList)
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: webrtcLockdownScript,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: false,
                    in: .page
                )
            )
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: isolatedBridgeScript,
                    injectionTime: .atDocumentEnd,
                    forMainFrameOnly: true,
                    in: .defaultClient
                )
            )
            configuration.userContentController.add(
                heightHandler, contentWorld: .defaultClient, name: heightHandlerName)
            configuration.userContentController.add(linkHandler, contentWorld: .defaultClient, name: linkHandlerName)
            return configuration
        }

        /// Allows ONLY the initial `about:blank` main-frame load; cancels every other navigation unconditionally
        /// (including `life:*`, `http`, `https`, `file`, `data`, `blob`, `javascript`, subframes and meta refresh).
        public static func decidePolicy(
            for navigationAction: WKNavigationAction
        ) -> WKNavigationActionPolicy {
            guard let targetFrame = navigationAction.targetFrame,
                targetFrame.isMainFrame,
                navigationAction.navigationType == .other,
                let url = navigationAction.request.url,
                url.absoluteString == "about:blank"
            else {
                return .cancel
            }
            return .allow
        }

        /// Validated layout metrics reported from `WKContentWorld.defaultClient`.
        public struct LayoutMetrics: Equatable, Sendable {
            public let height: CGFloat
            public let overflowsHorizontally: Bool

            public init(height: CGFloat, overflowsHorizontally: Bool = false) {
                (self.height, self.overflowsHorizontally) = (height, overflowsHorizontally)
            }
        }

        /// Validates and clamps a height message posted from `WKContentWorld.defaultClient` (supports both the
        /// `{ h, ox }` metrics payload and plain numeric values).
        public static func validatedHeight(from body: Any) -> CGFloat? {
            validatedMetrics(from: body)?.height
        }

        /// Validates and clamps a layout metrics message (`{ h: number, ox?: bool }` or plain number).
        public static func validatedMetrics(from body: Any) -> LayoutMetrics? {
            if let dict = body as? [String: Any], let rawHeight = dict["h"] {
                guard let height = validatedNumericHeight(from: rawHeight) else { return nil }
                let overflowX = (dict["ox"] as? Bool) ?? false
                return LayoutMetrics(height: height, overflowsHorizontally: overflowX)
            }
            guard let height = validatedNumericHeight(from: body) else { return nil }
            return LayoutMetrics(height: height, overflowsHorizontally: false)
        }

        private static func validatedNumericHeight(from body: Any) -> CGFloat? {
            if body is Bool { return nil }
            guard let number = body as? NSNumber else { return nil }
            let raw = number.doubleValue
            guard raw.isFinite, raw > 0 else { return nil }
            return min(max(CGFloat(raw), minHeight), maxHeight)
        }

        /// Filters tiny post-paint `<4 pt` `ResizeObserver` twitches so `LazyVStack` never jitters while scrolling,
        /// while always applying initial pre-paint measurements and real interactive height changes (`>=4 pt`).
        public static func shouldApplyPostPaintHeight(
            current: CGFloat?,
            next: CGFloat,
            hasPainted: Bool
        ) -> Bool {
            guard hasPainted, let current else { return true }
            if (current < maxHeight) != (next < maxHeight) { return true }
            return abs(next - current) >= 4
        }

        /// Validates a `life:` link posted from `WKContentWorld.defaultClient`'s trusted click listener against
        /// the server-validated read-only `allowedRefs` set, returning the bare ref for `URL.lifeOpen(_:)`.
        public static func validatedLifeRef(from body: Any, allowedRefs: Set<String>) -> String? {
            guard let raw = body as? String, raw.hasPrefix("life:") else { return nil }
            let bare = String(raw.dropFirst(5))
            guard !bare.isEmpty, allowedRefs.contains(bare) else { return nil }
            return bare
        }

        /// Script evaluated in `.defaultClient` to switch theme & text scale without reloading the WebView.
        public static func themeUpdateScript(isDark: Bool, textScale: Double) -> String {
            let theme = isDark ? "dark" : "light"
            let safeScale = textScale.isFinite && textScale > 0 ? min(max(textScale, 0.75), 2.5) : 1.0
            return
                "document.documentElement.dataset.theme='\(theme)';document.documentElement.style.setProperty('--scale','\(safeScale)');"
        }

        /// Consumer-level eligibility gate: only explicit live-chat consumers render WebKit, and any failure falls back.
        public static func shouldRenderVisual(allowsVisual: Bool, failed: Bool) -> Bool {
            allowsVisual && !failed
        }
    }

    /// Deterministic lifecycle state for `RichVisualView`: synchronizes initial GPU paint with first height
    /// measurement (preventing empty-void layout shifts), supports one-retry Jetsam recovery, and enforces
    /// per-generation watchdog timeouts so a stalled visual shows its fallback words instead of staying blank.
    public struct RichVisualLifecycle: Equatable, Sendable {
        public private(set) var reloadGeneration = 0
        public private(set) var crashCount = 0
        public private(set) var hasFinishedNavigation = false
        public private(set) var hasMeasuredHeight = false
        public private(set) var hasPainted = false
        /// Still unpainted when the watchdog fired: its fallback words show in the room it keeps until it paints.
        public private(set) var isSlow = false
        public private(set) var failed = false
        /// The newest height reported while hidden, applied once at the paint: a page still building itself reports
        /// passing heights, and none of them may move its row.
        public private(set) var heldHeight: CGFloat?

        public init() {
            // Explicit default initializer for public struct.
        }

        public mutating func resetForNewHTML(hasCachedHeight: Bool = false) {
            reloadGeneration = 0
            crashCount = 0
            hasFinishedNavigation = false
            hasMeasuredHeight = hasCachedHeight
            hasPainted = false
            isSlow = false
            failed = false
            heldHeight = nil
        }

        /// Takes a height reported while hidden. Reveals the visual once navigation has also finished committing.
        public mutating func holdHeight(_ height: CGFloat) {
            heldHeight = height
            hasMeasuredHeight = true
            hasPainted = hasFinishedNavigation
        }

        /// A height reported at another width or text size is no longer this row's.
        public mutating func dropHeldHeight(hasCachedHeight: Bool = false) {
            heldHeight = nil
            hasMeasuredHeight = hasCachedHeight
        }

        /// Records that WebKit finished navigation and GPU tile commit. Reveals the visual once a height is known.
        public mutating func markFinishedNavigation() {
            hasFinishedNavigation = true
            if hasMeasuredHeight {
                hasPainted = true
            }
        }

        public mutating func markPainted() {
            hasFinishedNavigation = true
            hasMeasuredHeight = true
            hasPainted = true
        }

        public mutating func markFailed() {
            failed = true
        }

        /// iOS may Jetsam a backgrounded WebContent process: reload once with a new generation (restarting the
        /// watchdog), and fall back to plain text on a second termination.
        public mutating func handleTermination() {
            crashCount += 1
            if crashCount <= 1 {
                hasFinishedNavigation = false
                hasMeasuredHeight = false
                hasPainted = false
                heldHeight = nil
                reloadGeneration += 1
            } else {
                failed = true
            }
        }

        /// Watchdog fired for `generation`: a slow visual shows its fallback words and a late paint still replaces them;
        /// the last watchdog gives up, so a hung page stops running.
        public mutating func handleTimeout(for generation: Int, givesUp: Bool = false) {
            if !hasPainted, generation == reloadGeneration {
                isSlow = true
                failed = failed || givesUp
            }
        }
    }

    /// Lays one visual out in an offscreen `WKWebView`, with the on-screen renderer's document and lockdown, and returns
    /// its settled height, so a row can take its real height before it is ever drawn.
    @preconcurrency @MainActor
    public final class RichVisualMeasurement: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private static let settledHeightScript = """
            const root = document.getElementById("life-visual-root");
            root.getBoundingClientRect();
            await document.fonts.ready;
            return Math.ceil(root.getBoundingClientRect().height);
            """
        private var continuation: CheckedContinuation<CGFloat?, Never>?

        /// Nil when WebKit fails or takes longer than `timeout`: a visual's own script can hang.
        public static func height(
            document: String, width: CGFloat, viewportHeight: CGFloat, ruleList: WKContentRuleList,
            timeout: Duration = .seconds(6)
        ) async -> CGFloat? {
            let run = RichVisualMeasurement()
            let webView = WKWebView(
                frame: CGRect(x: 0, y: 0, width: width, height: viewportHeight),
                configuration: RichVisualWebKit.makeConfiguration(
                    contentRuleList: ruleList, heightHandler: run, linkHandler: run))
            webView.navigationDelegate = run
            let watchdog = Task {
                do { try await Task.sleep(for: timeout) } catch { return }
                run.finish(nil)
            }
            let height = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    run.continuation = continuation
                    webView.loadHTMLString(document, baseURL: nil)
                }
            } onCancel: {
                Task { @MainActor in run.finish(nil) }
            }
            watchdog.cancel()
            webView.stopLoading()
            // The content controller holds its handlers strongly.
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
            return height
        }

        private func finish(_ height: CGFloat?) {
            continuation?.resume(returning: height)
            continuation = nil
        }

        public func webView(_ webView: WKWebView, didFinish _: WKNavigation?) {
            Task {
                do {
                    let body = try await webView.callAsyncJavaScript(
                        Self.settledHeightScript, arguments: [:], in: nil, contentWorld: .defaultClient)
                    finish(body.flatMap(RichVisualWebKit.validatedHeight(from:)))
                } catch {
                    finish(nil)
                }
            }
        }

        public func webView(
            _: WKWebView, decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            return RichVisualWebKit.decidePolicy(for: navigationAction)
        }

        public func webView(_: WKWebView, didFail _: WKNavigation?, withError _: any Error) { finish(nil) }

        public func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError _: any Error) {
            finish(nil)
        }

        public func webViewWebContentProcessDidTerminate(_: WKWebView) { finish(nil) }

        public func userContentController(_: WKUserContentController, didReceive _: WKScriptMessage) {
            // The bridge's early heights and links are ignored: only the settled height counts.
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    /// Persisted bounded LRU store of measured visual heights keyed by `(digest, widthBucket, dynamicType)`.
    /// Stores only truncated SHA-256 hashes and numeric heights in `Caches/` (never HTML or PII), enabling
    /// deterministic frame-1 heights across scroll recycling, app relaunches, and iPhone Duo posture changes.
    @preconcurrency @MainActor
    public final class RichVisualHeightStore {
        public struct Entry: Codable, Equatable, Sendable {
            public let key: String
            public let digest: String
            public let height: Double

            public init(key: String, digest: String, height: Double) {
                (self.key, self.digest, self.height) = (key, digest, height)
            }
        }

        public static let shared = RichVisualHeightStore()
        public static let defaultCapacity = 300

        private let fileURL: URL?
        private let capacity: Int
        private var entries: [Entry] = []
        private var indexByKey: [String: Int] = [:]
        private var saveTask: Task<Void, Never>?
        public private(set) var lastKnownWidth: CGFloat = 350

        public init(fileURL: URL? = RichVisualHeightStore.defaultFileURL(), capacity: Int = defaultCapacity) {
            self.fileURL = fileURL
            self.capacity = max(capacity, 1)
            loadFromDisk()
        }

        public static func defaultFileURL() -> URL? {
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
                .appendingPathComponent("visual-resting-heights.json")
        }

        public static func widthBucket(for width: CGFloat) -> Int {
            Int((max(width, 1) / 16).rounded()) * 16
        }

        public static func key(digest: String, width: CGFloat, dynamicTypeName: String) -> String {
            "\(digest):\(widthBucket(for: width)):\(dynamicTypeName)"
        }

        public func recordWidth(_ width: CGFloat) {
            guard width.isFinite, width > 0 else { return }
            lastKnownWidth = width
        }

        /// Exact height for `(digest, widthBucket, dynamicType)` only; returns `nil` for a different posture/type.
        public func exactHeight(for key: String) -> CGFloat? {
            guard let idx = indexByKey[key], entries.indices.contains(idx) else { return nil }
            return CGFloat(entries[idx].height)
        }

        /// Exact-key height first, falling back to the most recent bounded-LRU height for `digest` if none exists yet.
        public func height(for key: String, digest: String) -> CGFloat? {
            if let exact = exactHeight(for: key) {
                return exact
            }
            return entries.last(where: { $0.digest == digest }).map { CGFloat($0.height) }
        }

        public var count: Int { entries.count }

        public func store(_ height: CGFloat, for key: String, digest: String) {
            guard height.isFinite, height > 0 else { return }
            let clamped = Double(min(max(height, RichVisualWebKit.minHeight), RichVisualWebKit.maxHeight))
            if let existing = indexByKey[key], entries.indices.contains(existing) {
                entries.remove(at: existing)
            }
            entries.append(Entry(key: key, digest: digest, height: clamped))
            if entries.count > capacity {
                entries.removeFirst(entries.count - capacity)
            }
            rebuildIndex()
            scheduleSave()
        }

        /// Immediately flushes pending entries to disk atomically (used by tests and lifecycle hooks).
        public func flush() {
            saveTask?.cancel()
            saveTask = nil
            writeSnapshotToDisk(entries)
        }

        private func rebuildIndex() {
            indexByKey.removeAll(keepingCapacity: true)
            for (idx, entry) in entries.enumerated() {
                indexByKey[entry.key] = idx
            }
        }

        private func loadFromDisk() {
            guard let fileURL else { return }
            do {
                let data = try Data(contentsOf: fileURL)
                let decoded = try JSONDecoder().decode([Entry].self, from: data)
                let valid = decoded.filter {
                    !$0.key.isEmpty && !$0.digest.isEmpty && $0.height.isFinite && $0.height > 0
                }
                entries = Array(valid.suffix(capacity))
                rebuildIndex()
            } catch {
                entries = []
                indexByKey = [:]
            }
        }

        private func scheduleSave() {
            guard fileURL != nil else { return }
            saveTask?.cancel()
            let snapshot = entries
            saveTask = Task { [weak self] in
                do {
                    try await Task.sleep(for: .milliseconds(500))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                self?.writeSnapshotToDisk(snapshot)
            }
        }

        private func writeSnapshotToDisk(_ snapshot: [Entry]) {
            guard let fileURL else { return }
            do {
                let data = try JSONEncoder().encode(snapshot)
                try FileManager.default.createDirectory(
                    at: fileURL.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
                try data.write(to: fileURL, options: [.atomic])
            } catch {
                // Persistence is an optimization; failures leave the in-memory cache intact.
            }
        }
    }
#endif
