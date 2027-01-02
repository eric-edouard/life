import LifeNavigation
import LifeWebPreview
import LifeWire
import SwiftUI
import UIKit
import WebKit

/// Breaks the `WKUserContentController` → `Coordinator` strong reference cycle.
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: (any WKScriptMessageHandler)?

    init(_ target: any WKScriptMessageHandler) {
        self.target = target
        super.init()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }

    deinit {
        // Explicit deinitializer for SwiftLint `required_deinit`.
    }
}

struct RichVisualWebViewRepresentable: UIViewRepresentable {
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var loadedHTML: String?
        var loadedGeneration = -1
        var isShellLoaded = false
        var hasStreamedDOM = false
        var lastPatchedStreamHTML = ""
        var pendingStreamHTML: String?
        var lastIsDark: Bool?
        var lastTextScale: Double?
        var lastWidthBucket: Int?
        var digest: String
        var allowedRefs: Set<String>
        var onMetrics: (RichVisualWebKit.LayoutMetrics) -> Void
        var onCommittedPaint: () -> Void
        var onTrustedLink: (String) -> Void
        var onTerminate: () -> Void
        var onFailure: () -> Void
        weak var webView: WKWebView?
        private var paintToken = 0
        private var snapshotTask: Task<Void, Never>?
        private var streamThrottleTask: Task<Void, Never>?

        init(
            digest: String,
            allowedRefs: Set<String>,
            onMetrics: @escaping (RichVisualWebKit.LayoutMetrics) -> Void,
            onCommittedPaint: @escaping () -> Void,
            onTrustedLink: @escaping (String) -> Void,
            onTerminate: @escaping () -> Void,
            onFailure: @escaping () -> Void
        ) {
            self.digest = digest
            self.allowedRefs = allowedRefs
            self.onMetrics = onMetrics
            self.onCommittedPaint = onCommittedPaint
            self.onTrustedLink = onTrustedLink
            self.onTerminate = onTerminate
            self.onFailure = onFailure
            super.init()
        }

        /// Reveals the WebView once the page has drawn: a second animation frame runs only after the first was rendered,
        /// so a visual WebKit is slow to draw keeps its placeholder instead of showing an empty gap.
        func scheduleCommittedPaint() {
            paintToken += 1
            let token = paintToken
            // A completion handler, never `await`: frames stop for a dismantled view, and a waiting call would hold it.
            webView?.callAsyncJavaScript(
                "await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));",
                arguments: [:], in: nil, in: .defaultClient
            ) { [weak self] result in
                guard case .success = result, let self, token == self.paintToken else { return }
                self.onCommittedPaint()
                self.scheduleSnapshot(isDark: self.lastIsDark ?? false)
            }
        }

        func scheduleSnapshot(isDark: Bool) {
            snapshotTask?.cancel()
            let keyDigest = digest
            let snapshotDelay: Duration = .milliseconds(250)
            snapshotTask = Task { @MainActor [weak self] in
                do {
                    try await Task.sleep(for: snapshotDelay)
                } catch {
                    return
                }
                guard !Task.isCancelled, let self, let webView = self.webView,
                    webView.bounds.width > 0, webView.bounds.height > 0
                else { return }
                let config = WKSnapshotConfiguration()
                config.afterScreenUpdates = true
                let width = webView.bounds.width
                do {
                    let image = try await webView.takeSnapshot(configuration: config)
                    RichVisualSnapshotCache.store(image, digest: keyDigest, width: width, isDark: isDark)
                } catch {
                    // Snapshot is an optimization; a failed capture leaves the visual without a cached frame.
                }
            }
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == RichVisualWebKit.heightHandlerName {
                if let metrics = RichVisualWebKit.validatedMetrics(from: message.body) {
                    onMetrics(metrics)
                }
            } else if message.name == RichVisualWebKit.linkHandlerName {
                if let bareRef = RichVisualWebKit.validatedLifeRef(from: message.body, allowedRefs: allowedRefs) {
                    onTrustedLink(bareRef)
                }
            }
        }

        func scheduleStreamPatch(_ html: String) {
            guard !html.isEmpty, html != lastPatchedStreamHTML else { return }
            pendingStreamHTML = html
            guard isShellLoaded, streamThrottleTask == nil else { return }
            let toApply = html
            pendingStreamHTML = nil
            applyStreamPatch(toApply)
            streamThrottleTask = Task { @MainActor [weak self] in
                do {
                    try await Task.sleep(for: .milliseconds(120))
                } catch {
                    return
                }
                guard let self else { return }
                self.streamThrottleTask = nil
                if let next = self.pendingStreamHTML, next != self.lastPatchedStreamHTML {
                    self.scheduleStreamPatch(next)
                }
            }
        }

        func applyStreamPatch(_ html: String, isSettled: Bool = false) {
            guard let webView else { return }
            lastPatchedStreamHTML = html
            hasStreamedDOM = true
            let script = RichVisualWebKit.streamingPatchScript(fragment: html, isSettled: isSettled)
            webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in }
        }

        func cancelStreamPatch() {
            streamThrottleTask?.cancel()
            streamThrottleTask = nil
            pendingStreamHTML = nil
        }

        func webView(_: WKWebView, didFinish _: WKNavigation?) {
            isShellLoaded = true
            if let pending = pendingStreamHTML, loadedHTML == nil {
                scheduleStreamPatch(pending)
                return
            }
            if loadedHTML != nil {
                scheduleCommittedPaint()
            }
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            await Task.yield()
            return RichVisualWebKit.decidePolicy(for: navigationAction)
        }

        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for _: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }

        func webViewWebContentProcessDidTerminate(_: WKWebView) {
            paintToken += 1
            isShellLoaded = false
            hasStreamedDOM = false
            lastPatchedStreamHTML = ""
            cancelStreamPatch()
            snapshotTask?.cancel()
            onTerminate()
        }

        func webView(_: WKWebView, didFail _: WKNavigation?, withError error: any Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            onFailure()
        }

        func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError error: any Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            onFailure()
        }

        deinit {
            snapshotTask?.cancel()
            streamThrottleTask?.cancel()
        }
    }

    let visual: LifeBlock.Visual?
    let streamingHTML: String
    let camera: VisualCamera?
    let digest: String
    let ruleList: WKContentRuleList
    let isDark: Bool
    let textScale: Double
    let containerWidth: CGFloat
    let effectiveHeight: CGFloat
    let reloadGeneration: Int
    let allowsScroll: Bool
    let onMetrics: (RichVisualWebKit.LayoutMetrics) -> Void
    let onCommittedPaint: () -> Void
    let onTrustedLink: (String) -> Void
    let onTerminate: () -> Void
    let onFailure: () -> Void

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.cancelStreamPatch()
        coordinator.loadedHTML = nil
        coordinator.isShellLoaded = false
        coordinator.hasStreamedDOM = false
        coordinator.lastPatchedStreamHTML = ""
        coordinator.webView = nil
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
        let controller = uiView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: RichVisualWebKit.heightHandlerName, contentWorld: .defaultClient)
        controller.removeScriptMessageHandler(forName: RichVisualWebKit.linkHandlerName, contentWorld: .defaultClient)
        controller.removeAllContentRuleLists()
        controller.removeAllUserScripts()
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(
            digest: digest,
            allowedRefs: Set(visual?.refs ?? []),
            onMetrics: onMetrics,
            onCommittedPaint: onCommittedPaint,
            onTrustedLink: onTrustedLink,
            onTerminate: onTerminate,
            onFailure: onFailure
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let proxy = WeakScriptMessageHandler(context.coordinator)
        let configuration = RichVisualWebKit.makeConfiguration(
            contentRuleList: ruleList,
            heightHandler: proxy,
            linkHandler: proxy
        )
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = allowsScroll
        webView.scrollView.bounces = false
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        context.coordinator.webView = webView
        camera?.webView = webView
        return webView
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: WKWebView, context _: Context) -> CGSize? {
        let width = proposal.width ?? max(containerWidth, 1)
        return CGSize(width: max(width, 1), height: effectiveHeight)
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.digest = digest
        context.coordinator.allowedRefs = Set(visual?.refs ?? [])
        context.coordinator.onMetrics = onMetrics
        context.coordinator.onCommittedPaint = onCommittedPaint
        context.coordinator.onTrustedLink = onTrustedLink
        context.coordinator.onTerminate = onTerminate
        context.coordinator.onFailure = onFailure
        uiView.scrollView.isScrollEnabled = allowsScroll
        let widthBucket = RichVisualSnapshotCache.widthBucket(for: containerWidth)

        guard let visual else {
            // Streaming phase: pre-warm the empty brand shell once, then patch incoming HTML deltas in place.
            if !context.coordinator.isShellLoaded, context.coordinator.loadedGeneration != reloadGeneration {
                context.coordinator.loadedGeneration = reloadGeneration
                context.coordinator.lastIsDark = isDark
                context.coordinator.lastTextScale = textScale
                context.coordinator.lastWidthBucket = widthBucket
                let shell = RichVisualWebKit.wrappedHTML(
                    fragment: "",
                    isDark: isDark,
                    textScale: textScale,
                    fontFaceCSS: RichVisualFont.css
                )
                uiView.loadHTMLString(shell, baseURL: nil)
            } else if context.coordinator.isShellLoaded,
                context.coordinator.lastIsDark != isDark || context.coordinator.lastTextScale != textScale
            {
                context.coordinator.lastIsDark = isDark
                context.coordinator.lastTextScale = textScale
                let script = RichVisualWebKit.themeUpdateScript(isDark: isDark, textScale: textScale)
                uiView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in }
            }
            if !streamingHTML.isEmpty {
                context.coordinator.scheduleStreamPatch(streamingHTML)
            }
            return
        }

        if context.coordinator.loadedHTML != visual.html || context.coordinator.loadedGeneration != reloadGeneration {
            let canSettleInPlace =
                context.coordinator.isShellLoaded
                && context.coordinator.hasStreamedDOM
                && context.coordinator.loadedGeneration == reloadGeneration
                && !RichVisualWebKit.hasScriptTag(visual.html)
            let themeChanged =
                context.coordinator.lastIsDark != isDark || context.coordinator.lastTextScale != textScale
            context.coordinator.cancelStreamPatch()
            context.coordinator.loadedHTML = visual.html
            context.coordinator.loadedGeneration = reloadGeneration
            context.coordinator.lastIsDark = isDark
            context.coordinator.lastTextScale = textScale
            context.coordinator.lastWidthBucket = widthBucket
            if canSettleInPlace {
                if themeChanged {
                    let script = RichVisualWebKit.themeUpdateScript(isDark: isDark, textScale: textScale)
                    uiView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in }
                }
                context.coordinator.applyStreamPatch(visual.html, isSettled: true)
                context.coordinator.hasStreamedDOM = false
                context.coordinator.scheduleCommittedPaint()
            } else {
                context.coordinator.isShellLoaded = false
                context.coordinator.hasStreamedDOM = false
                let document = RichVisualWebKit.wrappedHTML(
                    fragment: visual.html,
                    isDark: isDark,
                    textScale: textScale,
                    fontFaceCSS: RichVisualFont.css
                )
                uiView.loadHTMLString(document, baseURL: nil)
            }
        } else if context.coordinator.lastIsDark != isDark || context.coordinator.lastTextScale != textScale {
            context.coordinator.lastIsDark = isDark
            context.coordinator.lastTextScale = textScale
            let script = RichVisualWebKit.themeUpdateScript(isDark: isDark, textScale: textScale)
            uiView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in
                // Theme update is fire-and-forget; the snapshot refresh runs immediately after.
            }
            context.coordinator.scheduleSnapshot(isDark: isDark)
        } else if context.coordinator.lastWidthBucket != widthBucket {
            context.coordinator.lastWidthBucket = widthBucket
            uiView.scrollView.setContentOffset(.zero, animated: false)
            context.coordinator.scheduleSnapshot(isDark: isDark)
        }
    }
}
