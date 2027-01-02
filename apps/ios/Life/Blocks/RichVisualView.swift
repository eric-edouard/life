import CryptoKit
import LifeNavigation
import LifeWebPreview
import LifeUI
import LifeWire
import SwiftUI
import UIKit
import WebKit

/// Process-wide cached `WKContentRuleList` so a turn drawn again never compiles its rules again.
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

/// Digest helper for `RichVisualHeightStore` keys (16-char SHA-256 hex, zero HTML persisted).
@MainActor
private enum RichVisualDigest {
    static func of(_ html: String) -> String {
        SHA256.hash(data: Data(html.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }
}

/// Measures visuals ahead of scrolling, so each row is first drawn at its real height.
@MainActor
enum RichVisualHeights {
    static func textScale(for size: DynamicTypeSize) -> Double {
        switch size {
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

    /// Visuals that would not lay out, never tried again until the next launch.
    private static var unmeasurable: Set<String> = []

    /// One at a time, in the order given, skipping every visual already measured at this width and text size.
    static func measure(_ visuals: [LifeBlock.Visual], width: CGFloat, dynamicTypeSize: DynamicTypeSize) async {
        let store = RichVisualHeightStore.shared
        for visual in visuals {
            let digest = RichVisualDigest.of(visual.html)
            let key = RichVisualHeightStore.key(
                digest: digest, width: width, dynamicTypeName: String(describing: dynamicTypeSize))
            guard store.exactHeight(for: key) == nil, !unmeasurable.contains(key) else { continue }
            guard !Task.isCancelled, let ruleList = await RichVisualRuleCache.resolve() else { return }
            let height = await RichVisualMeasurement.height(
                document: RichVisualWebKit.wrappedHTML(
                    fragment: visual.html, isDark: false, textScale: textScale(for: dynamicTypeSize),
                    fontFaceCSS: RichVisualFont.css),
                width: width, viewportHeight: VisualLoadingCanvas.defaultHeight, ruleList: ruleList)
            guard !Task.isCancelled else { return }
            if height == nil { unmeasurable.insert(key) }
            // A row drawn meanwhile has measured itself.
            if let height, store.exactHeight(for: key) == nil { store.store(height, for: key, digest: digest) }
        }
    }
}

/// In-memory `NSCache` of rendered visual snapshots (auto-evicts under memory pressure, zero disk writes).
/// Keyed by `(digest, widthBucket, isDark)` so folding/unfolding (e.g. iPhone Duo) never reuses a wide snapshot
/// in a narrow column, and shown only while WebKit is painting/reloading so interactive visuals never ghost.
@MainActor
enum RichVisualSnapshotCache {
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
enum RichVisualFont {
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
    case loading(partialHTML: String = "")
    case ready(LifeBlock.Visual)

    var visual: LifeBlock.Visual? {
        if case .ready(let visual) = self { return visual }
        return nil
    }

    var partialHTML: String {
        if case .loading(let html) = self { return html }
        return ""
    }

    var isLoading: Bool {
        if case .loading = self { return true }
        return false
    }
}

/// Isolated offline WebKit renderer for `LifeBlock.Visual` across all Life surfaces.
/// Sole owner of `VisualLoadingCanvas`, height+paint synchronization, per-visual `.nonPersistent()` isolation,
/// fail-closed `WKContentRuleList` + CSP + WebRTC lockdown, `.defaultClient` height & trusted-link bridges,
/// width-bucketed snapshot backing so a turn drawn again never blinks, and literal fallback on failure, or in the kept room while slow.
struct RichVisualView: View {
    let state: VisualSlotState
    /// Takes its picture for the row under it; none where no row is drawn.
    let camera: VisualCamera?

    init(state: VisualSlotState, camera: VisualCamera? = nil) {
        (self.state, self.camera) = (state, camera)
        _wasStreaming = State(initialValue: state.isLoading)
    }

    init(visual: LifeBlock.Visual) {
        (self.state, self.camera) = (.ready(visual), nil)
        _wasStreaming = State(initialValue: false)
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var ruleList: WKContentRuleList? = RichVisualRuleCache.cached
    @State private var lifecycle = RichVisualLifecycle()
    @State private var initializedDigest: String?
    @State private var measuredHeight: CGFloat?
    @State private var overflowsHorizontally = false
    @State private var wasStreaming: Bool
    @State private var hasStreamedPaint = false
    @State private var containerWidth: CGFloat = RichVisualHeightStore.shared.lastKnownWidth

    private var visual: LifeBlock.Visual? { state.visual }
    private var isWebViewVisible: Bool { lifecycle.hasPainted || hasStreamedPaint }

    private var phase: VisualCamera.Phase {
        lifecycle.failed ? .failed : lifecycle.hasPainted ? .ready : .drawing
    }

    private var digest: String {
        visual.map { RichVisualDigest.of($0.html) } ?? ""
    }

    private var widthBucket: Int {
        RichVisualHeightStore.widthBucket(for: containerWidth)
    }

    private var cacheKey: String {
        RichVisualHeightStore.key(
            digest: digest,
            width: containerWidth,
            dynamicTypeName: String(describing: dynamicTypeSize)
        )
    }

    private var effectiveHeight: CGFloat {
        guard visual != nil else {
            return hasStreamedPaint
                ? (measuredHeight ?? VisualLoadingCanvas.defaultHeight) : VisualLoadingCanvas.defaultHeight
        }
        return measuredHeight
            ?? RichVisualHeightStore.shared.height(for: cacheKey, digest: digest)
            ?? VisualLoadingCanvas.defaultHeight
    }

    private var cachedSnapshot: UIImage? {
        guard visual != nil else { return nil }
        return RichVisualSnapshotCache.image(digest: digest, width: containerWidth, isDark: colorScheme == .dark)
    }

    private var textScale: Double { RichVisualHeights.textScale(for: dynamicTypeSize) }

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
                    // live painted visual, which would ghost interactive updates). Reserve the animated blur
                    // `VisualLoadingCanvas` for live streaming turns; settled visuals entering during scroll use a
                    // zero-animation static card so scrolling incurs zero GPU blur cost.
                    if !isWebViewVisible {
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
                        } else if visual == nil || wasStreaming {
                            VisualLoadingCanvas(height: effectiveHeight)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                        } else {
                            RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
                                .fill(Palette.card.opacity(colorScheme == .dark ? 0.66 : 0.72))
                                .frame(maxWidth: .infinity)
                                .frame(height: effectiveHeight)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                        }
                        if let visual, lifecycle.isSlow, cachedSnapshot == nil {
                            Text(visual.fallback)
                                .font(.threadBody)
                                .foregroundStyle(Palette.fg)
                                .padding(Metrics.Spacing.m)
                        }
                    }

                    if let ruleList {
                        RichVisualWebViewRepresentable(
                            visual: visual,
                            streamingHTML: state.partialHTML,
                            camera: camera,
                            digest: digest,
                            ruleList: ruleList,
                            isDark: colorScheme == .dark,
                            textScale: textScale,
                            containerWidth: containerWidth,
                            effectiveHeight: effectiveHeight,
                            reloadGeneration: lifecycle.reloadGeneration,
                            allowsScroll: overflowsHorizontally || effectiveHeight >= RichVisualWebKit.maxHeight,
                            onMetrics: { metrics in
                                overflowsHorizontally = metrics.overflowsHorizontally
                                if visual == nil {
                                    guard !state.partialHTML.isEmpty else { return }
                                    let clamped = max(metrics.height, RichVisualWebKit.minHeight)
                                    let monotonic = hasStreamedPaint ? max(measuredHeight ?? clamped, clamped) : clamped
                                    if !hasStreamedPaint || abs((measuredHeight ?? 0) - monotonic) >= 2 {
                                        withAnimation(reduceMotion ? nil : Motion.follows) {
                                            hasStreamedPaint = true
                                            measuredHeight = monotonic
                                        }
                                    }
                                } else if !lifecycle.hasPainted {
                                    advance { $0.holdHeight(metrics.height) }
                                } else if RichVisualWebKit.shouldApplyPostPaintHeight(
                                    current: measuredHeight, next: metrics.height, hasPainted: true)
                                {
                                    measuredHeight = metrics.height
                                }
                            },
                            onCommittedPaint: {
                                if visual != nil, !lifecycle.hasPainted { advance { $0.markFinishedNavigation() } }
                            },
                            onTrustedLink: { bareRef in
                                if let url = URL.lifeOpen(bareRef) {
                                    openURL(url)
                                }
                            },
                            onTerminate: {
                                hasStreamedPaint = false
                                lifecycle.handleTermination()
                            },
                            onFailure: {
                                hasStreamedPaint = false
                                lifecycle.markFailed()
                            }
                        )
                        .frame(minWidth: 0, maxWidth: .infinity)
                        .frame(height: effectiveHeight)
                        .opacity(isWebViewVisible ? 1 : 0)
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
            if width > 0 {
                let previousBucket = widthBucket
                containerWidth = width
                RichVisualHeightStore.shared.recordWidth(width)
                if RichVisualHeightStore.widthBucket(for: width) != previousBucket {
                    // Reconcile measuredHeight to the new posture's exact bucket (never pin the old posture's height).
                    measuredHeight = RichVisualHeightStore.shared.exactHeight(for: cacheKey)
                    lifecycle.dropHeldHeight(hasCachedHeight: measuredHeight != nil)
                }
            }
        }
        .onChange(of: dynamicTypeSize) {
            measuredHeight = RichVisualHeightStore.shared.exactHeight(for: cacheKey)
            // Keep `hasMeasuredHeight` across Dynamic Type changes: a fixed-size visual may not re-report its height.
            lifecycle.dropHeldHeight(hasCachedHeight: lifecycle.hasMeasuredHeight)
        }
        .onChange(of: phase, initial: true) { _, phase in
            camera?.phase = phase
        }
        .onChange(of: state.isLoading) { _, isLoading in
            if isLoading { wasStreaming = true }
        }
        .task(id: visual?.html ?? "__loading__") {
            if ruleList == nil {
                guard let compiled = await RichVisualRuleCache.resolve() else {
                    lifecycle.markFailed()
                    return
                }
                ruleList = compiled
            }
            guard visual != nil else { return }
            if initializedDigest != digest {
                initializedDigest = digest
                overflowsHorizontally = false
                let exact = RichVisualHeightStore.shared.exactHeight(for: cacheKey)
                lifecycle.resetForNewHTML(hasCachedHeight: exact != nil || hasStreamedPaint)
                if let exact { measuredHeight = exact }
            }
        }
        .task(id: "\(visual?.html ?? "__loading__"):\(lifecycle.reloadGeneration):\(scenePhase == .active)") {
            // Only time on screen counts: WebKit draws nothing in the background.
            guard visual != nil, scenePhase == .active else { return }
            await waitForRenderTimeout(generation: lifecycle.reloadGeneration)
        }
    }

    /// Takes one step toward the reveal. The step that paints moves the row once, to its resting height, as the placeholder
    /// and the visual cross-fade; nothing moves before it.
    private func advance(_ step: (inout RichVisualLifecycle) -> Void) {
        var next = lifecycle
        step(&next)
        let resting = next.hasPainted ? next.heldHeight : nil
        // Kept only here: a height after the paint can be a part he opened.
        if let resting { RichVisualHeightStore.shared.store(resting, for: cacheKey, digest: digest) }
        let fades = next.hasPainted && cachedSnapshot == nil && !reduceMotion
        withAnimation(fades ? .easeInOut(duration: 0.35) : nil) {
            lifecycle = next
            measuredHeight = resting ?? measuredHeight
        }
    }

    private func waitForRenderTimeout(generation: Int) async {
        let slowAfter: Duration = .seconds(6)
        let givesUpAfter: Duration = .seconds(24)
        do {
            try await Task.sleep(for: slowAfter)
            lifecycle.handleTimeout(for: generation)
            try await Task.sleep(for: givesUpAfter)
            lifecycle.handleTimeout(for: generation, givesUp: true)
        } catch {
            return
        }
    }
}
