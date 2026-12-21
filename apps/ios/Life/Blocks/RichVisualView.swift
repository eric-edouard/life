import CryptoKit
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI
import WebKit

/// In-memory height cache keyed by `(contentHash, widthBucket, dynamicTypeSize)` so `LazyVStack` never jumps
/// when scrolling away from and back to a `RichVisualView`.
@MainActor
private enum RichVisualHeightCache {
    private static var heights: [String: CGFloat] = [:]

    static func key(html: String, width: CGFloat, dynamicType: DynamicTypeSize) -> String {
        let digest = SHA256.hash(data: Data(html.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        let bucket = Int((width / 16).rounded()) * 16
        return "\(digest):\(bucket):\(dynamicType)"
    }

    static func height(for key: String) -> CGFloat? { heights[key] }

    static func store(_ height: CGFloat, for key: String) {
        if heights.count > 200 { heights.removeAll(keepingCapacity: true) }
        heights[key] = height
    }
}

/// Bundled local DM Sans `@font-face` CSS (zero network requests), loaded once from the app bundle.
private enum RichVisualFont {
    static let css: String = {
        guard let url = Bundle.main.url(forResource: "DMSans", withExtension: "ttf") else { return "" }
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            return ""
        }
        let b64 = data.base64EncodedString()
        return
            "@font-face{font-family:'DM Sans';src:url('data:font/ttf;base64,\(b64)') format('truetype');font-weight:200 800;font-style:normal;}"
    }()
}

/// Isolated offline WebKit renderer for `LifeBlock.Visual` inside `ThreadView`.
/// Enforces per-visual `.nonPersistent()` store, fail-closed `WKContentRuleList` + CSP + WebRTC lockdown,
/// `.defaultClient` height & trusted-link bridges, and automatic fallback to `visual.fallback` on error/timeout.
struct RichVisualView: View {
    private static let watchdogTimeout: Duration = .seconds(2)

    let visual: LifeBlock.Visual

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openURL) private var openURL
    @State private var ruleList: WKContentRuleList?
    @State private var lifecycle = RichVisualLifecycle()
    @State private var measuredHeight: CGFloat?
    @State private var containerWidth: CGFloat = 350

    private var cacheKey: String {
        RichVisualHeightCache.key(html: visual.html, width: containerWidth, dynamicType: dynamicTypeSize)
    }

    private var effectiveHeight: CGFloat {
        measuredHeight ?? RichVisualHeightCache.height(for: cacheKey) ?? 120
    }

    private var textScale: Double {
        switch dynamicTypeSize {
        case .xSmall: 0.85
        case .small: 0.9
        case .medium: 0.95
        case .large: 1.0
        case .xLarge: 1.1
        case .xxLarge: 1.2
        case .xxxLarge: 1.3
        default: 1.4
        }
    }

    var body: some View {
        Group {
            if !RichVisualWebKit.shouldRenderVisual(allowsVisual: true, failed: lifecycle.failed) {
                MarkdownView(text: visual.fallback, isAnswer: true)
            } else if let ruleList {
                RichVisualWebViewRepresentable(
                    visual: visual,
                    ruleList: ruleList,
                    isDark: colorScheme == .dark,
                    textScale: textScale,
                    reloadGeneration: lifecycle.reloadGeneration,
                    allowsScroll: effectiveHeight >= RichVisualWebKit.maxHeight,
                    onHeight: { height in
                        RichVisualHeightCache.store(height, for: cacheKey)
                        measuredHeight = height
                        if !lifecycle.hasPainted {
                            withAnimation(.easeOut(duration: 0.12)) { lifecycle.markPainted() }
                        }
                    },
                    onTrustedLink: { bareRef in
                        if let url = URL.lifeOpen(bareRef) {
                            openURL(url)
                        }
                    },
                    onTerminate: {
                        lifecycle.handleTermination()
                    },
                    onFailure: {
                        lifecycle.markFailed()
                    }
                )
                .frame(maxWidth: .infinity)
                .frame(height: effectiveHeight)
                .opacity(lifecycle.hasPainted ? 1 : 0)
            } else {
                Color.clear
                    .frame(maxWidth: .infinity)
                    .frame(height: effectiveHeight)
            }
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: { width in
            if width > 0 { containerWidth = width }
        }
        .task(id: visual.html) {
            lifecycle.resetForNewHTML()
            measuredHeight = RichVisualHeightCache.height(for: cacheKey)
            guard let compiled = await RichVisualWebKit.compileBlockingRules() else {
                lifecycle.markFailed()
                return
            }
            ruleList = compiled
        }
        .task(id: "\(visual.html):\(lifecycle.reloadGeneration)") {
            await runWatchdog(for: lifecycle.reloadGeneration)
        }
    }

    private func runWatchdog(for generation: Int) async {
        // Fail closed to plain-text fallback if initial load or post-Jetsam reload fails to paint within 2 s.
        do {
            try await Task.sleep(for: Self.watchdogTimeout)
        } catch {
            return
        }
        if !Task.isCancelled {
            lifecycle.handleTimeout(for: generation)
        }
    }
}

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

private struct RichVisualWebViewRepresentable: UIViewRepresentable {
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var loadedHTML: String?
        var loadedGeneration = -1
        var lastIsDark: Bool?
        var lastTextScale: Double?
        var allowedRefs: Set<String>
        var onHeight: (CGFloat) -> Void
        var onTrustedLink: (String) -> Void
        var onTerminate: () -> Void
        var onFailure: () -> Void

        init(
            allowedRefs: Set<String>,
            onHeight: @escaping (CGFloat) -> Void,
            onTrustedLink: @escaping (String) -> Void,
            onTerminate: @escaping () -> Void,
            onFailure: @escaping () -> Void
        ) {
            self.allowedRefs = allowedRefs
            self.onHeight = onHeight
            self.onTrustedLink = onTrustedLink
            self.onTerminate = onTerminate
            self.onFailure = onFailure
            super.init()
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == RichVisualWebKit.heightHandlerName {
                if let height = RichVisualWebKit.validatedHeight(from: message.body) {
                    onHeight(height)
                }
            } else if message.name == RichVisualWebKit.linkHandlerName {
                if let bareRef = RichVisualWebKit.validatedLifeRef(from: message.body, allowedRefs: allowedRefs) {
                    onTrustedLink(bareRef)
                }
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
            onTerminate()
        }

        func webView(_: WKWebView, didFail _: WKNavigation?, withError _: any Error) {
            onFailure()
        }

        func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError _: any Error) {
            onFailure()
        }

        deinit {
            // Explicit deinitializer for SwiftLint `required_deinit`.
        }
    }

    let visual: LifeBlock.Visual
    let ruleList: WKContentRuleList
    let isDark: Bool
    let textScale: Double
    let reloadGeneration: Int
    let allowsScroll: Bool
    let onHeight: (CGFloat) -> Void
    let onTrustedLink: (String) -> Void
    let onTerminate: () -> Void
    let onFailure: () -> Void

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.loadedHTML = nil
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
            allowedRefs: Set(visual.refs),
            onHeight: onHeight,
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
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.allowedRefs = Set(visual.refs)
        context.coordinator.onHeight = onHeight
        context.coordinator.onTrustedLink = onTrustedLink
        context.coordinator.onTerminate = onTerminate
        context.coordinator.onFailure = onFailure
        uiView.scrollView.isScrollEnabled = allowsScroll
        if context.coordinator.loadedHTML != visual.html || context.coordinator.loadedGeneration != reloadGeneration {
            context.coordinator.loadedHTML = visual.html
            context.coordinator.loadedGeneration = reloadGeneration
            context.coordinator.lastIsDark = isDark
            context.coordinator.lastTextScale = textScale
            let document = RichVisualWebKit.wrappedHTML(
                fragment: visual.html,
                isDark: isDark,
                textScale: textScale,
                fontFaceCSS: RichVisualFont.css
            )
            uiView.loadHTMLString(document, baseURL: nil)
        } else if context.coordinator.lastIsDark != isDark || context.coordinator.lastTextScale != textScale {
            context.coordinator.lastIsDark = isDark
            context.coordinator.lastTextScale = textScale
            let script = RichVisualWebKit.themeUpdateScript(isDark: isDark, textScale: textScale)
            uiView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in
                // Best-effort theme sync.
            }
        }
    }
}
