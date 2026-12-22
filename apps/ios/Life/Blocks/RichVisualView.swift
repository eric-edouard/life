import CryptoKit
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI
import UIKit
import WebKit

/// Process-wide cached `WKContentRuleList` so `LazyVStack` remounts never re-compile rules asynchronously.
@MainActor
private enum RichVisualRuleCache {
    static var cached: WKContentRuleList?

    static func resolve() async -> WKContentRuleList? {
        if let cached { return cached }
        let compiled = await RichVisualWebKit.compileBlockingRules()
        cached = compiled
        return compiled
    }
}

/// In-memory height cache keyed by both `(contentHash, widthBucket, dynamicTypeSize)` and `contentHash` alone
/// so frame 1 of a `LazyVStack` remount always gets the exact last-known height before geometry measures.
@MainActor
private enum RichVisualHeightCache {
    private static var heights: [String: CGFloat] = [:]
    private static var fallbackByDigest: [String: CGFloat] = [:]

    static func digest(of html: String) -> String {
        SHA256.hash(data: Data(html.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    static func key(digest: String, width: CGFloat, dynamicType: DynamicTypeSize) -> String {
        let bucket = Int((width / 16).rounded()) * 16
        return "\(digest):\(bucket):\(dynamicType)"
    }

    static func height(for key: String, digest: String) -> CGFloat? {
        heights[key] ?? fallbackByDigest[digest]
    }

    static func store(_ height: CGFloat, for key: String, digest: String) {
        if heights.count > 200 {
            heights.removeAll(keepingCapacity: true)
            fallbackByDigest.removeAll(keepingCapacity: true)
        }
        heights[key] = height
        fallbackByDigest[digest] = height
    }
}

/// In-memory `NSCache` of rendered visual snapshots (auto-evicts under memory pressure, zero disk writes).
/// Keyed by `(digest, widthBucket, isDark)` so folding/unfolding (e.g. iPhone Duo) never reuses a wide snapshot
/// in a narrow column, and shown only while WebKit is painting/reloading so interactive visuals never ghost.
@MainActor
private enum RichVisualSnapshotCache {
    private static let cache: NSCache<NSString, UIImage> = {
        let store = NSCache<NSString, UIImage>()
        store.countLimit = 24
        return store
    }()

    static func widthBucket(for width: CGFloat) -> Int {
        Int((max(width, 1) / 16).rounded()) * 16
    }

    static func key(digest: String, width: CGFloat, isDark: Bool) -> NSString {
        "\(digest):\(widthBucket(for: width)):\(isDark ? "d" : "l")" as NSString
    }

    static func image(digest: String, width: CGFloat, isDark: Bool) -> UIImage? {
        cache.object(forKey: key(digest: digest, width: width, isDark: isDark))
    }

    static func store(_ image: UIImage, digest: String, width: CGFloat, isDark: Bool) {
        cache.setObject(image, forKey: key(digest: digest, width: width, isDark: isDark))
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

/// Calm, zero-text portrait ambient loading canvas shown inline while a `life:visual` block streams from the model.
/// Softly blends a rounded `18 pt` card into the page background with two slow-drifting darkroom light fields.
struct VisualLoadingCanvas: View {
    static let defaultHeight: CGFloat = 460
    private static let blobLargeSize: CGFloat = 280
    private static let blobSmallSize: CGFloat = 250

    var height: CGFloat = Self.defaultHeight

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate
            let dx1 = CGFloat(sin(t * 0.72) * 38)
            let dy1 = CGFloat(cos(t * 0.58) * 34)
            let dx2 = CGFloat(cos(t * 0.64) * -36)
            let dy2 = CGFloat(sin(t * 0.52) * -30)
            let isDark = colorScheme == .dark

            ZStack {
                Palette.card.opacity(isDark ? 0.66 : 0.72)

                Circle()
                    .fill(Palette.ai.opacity(isDark ? 0.22 : 0.16))
                    .frame(width: Self.blobLargeSize, height: Self.blobLargeSize)
                    .blur(radius: 56)
                    .offset(x: -58 + dx1, y: -74 + dy1)

                Circle()
                    .fill(Palette.fg.opacity(isDark ? 0.085 : 0.06))
                    .frame(width: Self.blobSmallSize, height: Self.blobSmallSize)
                    .blur(radius: 52)
                    .offset(x: 64 + dx2, y: 82 + dy2)
            }
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous))
            // Soft outer feather keeps the rounded card silhouette while melting its edge gently into the thread.
            .mask(
                RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
                    .fill(
                        RadialGradient(
                            stops: [
                                .init(color: .black, location: 0.0),
                                .init(color: .black.opacity(0.92), location: 0.72),
                                .init(color: .black.opacity(0.45), location: 1.0),
                            ],
                            center: .center,
                            startRadius: 28,
                            endRadius: max(height * 0.68, 240)
                        )
                    )
            )
        }
        .accessibilityHidden(true)
    }
}

/// Progressive state for a single visual slot across every Life surface (live chat, asks, matters, link unfolds).
/// Keeping `.loading` and `.ready` in one view preserves SwiftUI identity across the stream → mount → settle handoff
/// so `VisualLoadingCanvas` never resets its animation and `WKWebView` never unmounts when a turn finishes.
enum VisualSlotState: Equatable {
    case loading
    case ready(LifeBlock.Visual)

    var visual: LifeBlock.Visual? {
        if case .ready(let visual) = self { return visual }
        return nil
    }
}

/// Isolated offline WebKit renderer for `LifeBlock.Visual` across all Life surfaces.
/// Sole owner of `VisualLoadingCanvas`, height+paint synchronization, per-visual `.nonPersistent()` isolation,
/// fail-closed `WKContentRuleList` + CSP + WebRTC lockdown, `.defaultClient` height & trusted-link bridges,
/// width-bucketed snapshot backing for zero-blink `LazyVStack` scrolling, and literal fallback on failure/timeout.
struct RichVisualView: View {
    let state: VisualSlotState

    init(state: VisualSlotState) {
        self.state = state
    }

    init(visual: LifeBlock.Visual) {
        self.state = .ready(visual)
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openURL) private var openURL
    @State private var ruleList: WKContentRuleList? = RichVisualRuleCache.cached
    @State private var lifecycle = RichVisualLifecycle()
    @State private var initializedDigest: String?
    @State private var measuredHeight: CGFloat?
    @State private var containerWidth: CGFloat = 350

    private var visual: LifeBlock.Visual? { state.visual }

    private var digest: String {
        visual.map { RichVisualHeightCache.digest(of: $0.html) } ?? ""
    }

    private var cacheKey: String {
        RichVisualHeightCache.key(digest: digest, width: containerWidth, dynamicType: dynamicTypeSize)
    }

    private var effectiveHeight: CGFloat {
        guard visual != nil else { return VisualLoadingCanvas.defaultHeight }
        return measuredHeight ?? RichVisualHeightCache.height(for: cacheKey, digest: digest)
            ?? VisualLoadingCanvas.defaultHeight
    }

    private var cachedSnapshot: UIImage? {
        guard visual != nil else { return nil }
        return RichVisualSnapshotCache.image(digest: digest, width: containerWidth, isDark: colorScheme == .dark)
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
            if let visual, !RichVisualWebKit.shouldRenderVisual(allowsVisual: true, failed: lifecycle.failed) {
                Text(visual.fallback)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            } else {
                ZStack(alignment: .topLeading) {
                    // Show the width-matched snapshot only while WebKit is painting/reloading (never underneath a
                    // live painted visual, which would ghost interactive updates). While streaming or warming up an
                    // uncached visual, keep the same VisualLoadingCanvas mounted until BOTH height and GPU commit land.
                    if visual == nil || !lifecycle.hasPainted {
                        if let snapshot = cachedSnapshot {
                            Color.clear
                                .frame(minWidth: 0, maxWidth: .infinity)
                                .frame(height: effectiveHeight)
                                .overlay {
                                    Image(uiImage: snapshot)
                                        .resizable()
                                        .scaledToFill()
                                }
                                .clipped()
                        } else {
                            VisualLoadingCanvas(height: effectiveHeight)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                        }
                    }

                    if let visual, let ruleList {
                        RichVisualWebViewRepresentable(
                            visual: visual,
                            digest: digest,
                            ruleList: ruleList,
                            isDark: colorScheme == .dark,
                            textScale: textScale,
                            containerWidth: containerWidth,
                            effectiveHeight: effectiveHeight,
                            reloadGeneration: lifecycle.reloadGeneration,
                            allowsScroll: effectiveHeight >= RichVisualWebKit.maxHeight,
                            onHeight: { height in
                                RichVisualHeightCache.store(height, for: cacheKey, digest: digest)
                                let shouldAnimate = cachedSnapshot == nil && !reduceMotion && !lifecycle.hasPainted
                                if shouldAnimate {
                                    withAnimation(.easeInOut(duration: 0.35)) {
                                        measuredHeight = height
                                        lifecycle.markMeasuredHeight()
                                    }
                                } else {
                                    var tx = Transaction()
                                    tx.disablesAnimations = true
                                    withTransaction(tx) {
                                        measuredHeight = height
                                        lifecycle.markMeasuredHeight()
                                    }
                                }
                            },
                            onCommittedPaint: {
                                if !lifecycle.hasPainted {
                                    if cachedSnapshot != nil || reduceMotion {
                                        lifecycle.markFinishedNavigation()
                                    } else {
                                        withAnimation(.easeInOut(duration: 0.35)) {
                                            lifecycle.markFinishedNavigation()
                                        }
                                    }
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
                        .frame(minWidth: 0, maxWidth: .infinity)
                        .frame(height: effectiveHeight)
                        .opacity(lifecycle.hasPainted ? 1 : 0)
                    }
                }
                .frame(minWidth: 0, maxWidth: .infinity)
                .frame(height: effectiveHeight)
                .clipped()
            }
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: { width in
            if width > 0 { containerWidth = width }
        }
        .task(id: visual?.html ?? "__loading__") {
            guard visual != nil else { return }
            if initializedDigest != digest {
                initializedDigest = digest
                let cached = RichVisualHeightCache.height(for: cacheKey, digest: digest)
                lifecycle.resetForNewHTML(hasCachedHeight: cached != nil)
                measuredHeight = cached
            }
            if ruleList == nil {
                guard let compiled = await RichVisualRuleCache.resolve() else {
                    lifecycle.markFailed()
                    return
                }
                ruleList = compiled
            }
        }
        .task(id: "\(visual?.html ?? "__loading__"):\(lifecycle.reloadGeneration)") {
            guard visual != nil else { return }
            await waitForRenderTimeout(generation: lifecycle.reloadGeneration)
        }
    }

    private func waitForRenderTimeout(generation: Int) async {
        let timeout: Duration = .seconds(6)
        do {
            try await Task.sleep(for: timeout)
        } catch {
            return
        }
        guard !Task.isCancelled else { return }
        lifecycle.handleTimeout(for: generation)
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
        var lastWidthBucket: Int?
        var digest: String
        var allowedRefs: Set<String>
        var onHeight: (CGFloat) -> Void
        var onCommittedPaint: () -> Void
        var onTrustedLink: (String) -> Void
        var onTerminate: () -> Void
        var onFailure: () -> Void
        weak var webView: WKWebView?
        private var paintTask: Task<Void, Never>?
        private var snapshotTask: Task<Void, Never>?

        init(
            digest: String,
            allowedRefs: Set<String>,
            onHeight: @escaping (CGFloat) -> Void,
            onCommittedPaint: @escaping () -> Void,
            onTrustedLink: @escaping (String) -> Void,
            onTerminate: @escaping () -> Void,
            onFailure: @escaping () -> Void
        ) {
            self.digest = digest
            self.allowedRefs = allowedRefs
            self.onHeight = onHeight
            self.onCommittedPaint = onCommittedPaint
            self.onTrustedLink = onTrustedLink
            self.onTerminate = onTerminate
            self.onFailure = onFailure
            super.init()
        }

        /// Wait for WebKit's GPU tile commit after `didFinish` before revealing the WebView over the snapshot.
        func scheduleCommittedPaint(isDark: Bool) {
            paintTask?.cancel()
            let paintDelay: Duration = .milliseconds(110)
            paintTask = Task { @MainActor [weak self] in
                do {
                    try await Task.sleep(for: paintDelay)
                } catch {
                    return
                }
                guard !Task.isCancelled, let self else { return }
                self.onCommittedPaint()
                self.scheduleSnapshot(isDark: isDark)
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
                if let height = RichVisualWebKit.validatedHeight(from: message.body) {
                    onHeight(height)
                }
            } else if message.name == RichVisualWebKit.linkHandlerName {
                if let bareRef = RichVisualWebKit.validatedLifeRef(from: message.body, allowedRefs: allowedRefs) {
                    onTrustedLink(bareRef)
                }
            }
        }

        func webView(_: WKWebView, didFinish _: WKNavigation?) {
            scheduleCommittedPaint(isDark: lastIsDark ?? false)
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
            paintTask?.cancel()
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
            paintTask?.cancel()
            snapshotTask?.cancel()
        }
    }

    let visual: LifeBlock.Visual
    let digest: String
    let ruleList: WKContentRuleList
    let isDark: Bool
    let textScale: Double
    let containerWidth: CGFloat
    let effectiveHeight: CGFloat
    let reloadGeneration: Int
    let allowsScroll: Bool
    let onHeight: (CGFloat) -> Void
    let onCommittedPaint: () -> Void
    let onTrustedLink: (String) -> Void
    let onTerminate: () -> Void
    let onFailure: () -> Void

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.loadedHTML = nil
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
            allowedRefs: Set(visual.refs),
            onHeight: onHeight,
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
        return webView
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: WKWebView, context _: Context) -> CGSize? {
        let width = proposal.width ?? max(containerWidth, 1)
        return CGSize(width: max(width, 1), height: effectiveHeight)
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.digest = digest
        context.coordinator.allowedRefs = Set(visual.refs)
        context.coordinator.onHeight = onHeight
        context.coordinator.onCommittedPaint = onCommittedPaint
        context.coordinator.onTrustedLink = onTrustedLink
        context.coordinator.onTerminate = onTerminate
        context.coordinator.onFailure = onFailure
        uiView.scrollView.isScrollEnabled = allowsScroll
        let widthBucket = RichVisualSnapshotCache.widthBucket(for: containerWidth)
        if context.coordinator.loadedHTML != visual.html || context.coordinator.loadedGeneration != reloadGeneration {
            context.coordinator.loadedHTML = visual.html
            context.coordinator.loadedGeneration = reloadGeneration
            context.coordinator.lastIsDark = isDark
            context.coordinator.lastTextScale = textScale
            context.coordinator.lastWidthBucket = widthBucket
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
