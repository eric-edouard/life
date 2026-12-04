import SwiftUI
import UIKit

/// Pure SwiftUI registry mapping `sourceID` strings to their live global frames on screen, so in-chat overlays
/// (Asks, Matters, Profiles) zoom smoothly from/back to the tapped link with zero UIKit anchor views.
@MainActor final class ZoomSourceRegistry {
    private var frames: [String: CGRect] = [:]

    func set(_ frame: CGRect, for id: String) {
        guard frame.width > 0, frame.height > 0 else { return }
        frames[id] = frame
    }

    func remove(for id: String) {
        frames.removeValue(forKey: id)
    }

    func frame(for id: String) -> CGRect? {
        frames[id]
    }
}

/// Callable action injected into every in-chat overlay to dismiss it with smooth zoom-out and progressive unblur.
struct OverlayDismissAction {
    let action: () -> Void
    func callAsFunction() { action() }
}

extension EnvironmentValues {
    /// Shared source-frame registry owned by `RootView` for in-chat overlay zoom origins.
    @Entry var zoomSources: ZoomSourceRegistry?
    /// Closes the enclosing in-chat overlay with its smooth zoom-out and progressive unblur animation.
    @Entry var closeOverlay = OverlayDismissAction {}
    /// True when the system rail owns top-level navigation chrome (iPhone Duo vertical side bar).
    @Entry var hasOverlaySystemBackBar: Bool = false
}

/// Reusable full-screen page shell for focused in-chat overlays (Asks, Matters, People):
/// - Renders transparently inside `RootView`'s chat `ZStack` directly over `ZoomOverlayStage`'s progressive backdrop
///   blur, strictly above `ThreadView` and strictly below the ONE persistent `AskField`.
/// - On regular iPhones, shows a true circular Liquid Glass `<` back button top-left and optional metadata top-right.
/// - On iPhone Duo (`hasOverlaySystemBackBar`), the `<` back button lives in the native vertical right system rail,
///   so only the subtle metadata label appears at the top of the scroll content.
struct ZoomPageShell<Content: View, BottomBar: View>: View {
    var sourceID: String?
    var trailingLabel: String?
    @ViewBuilder var bottomBar: () -> BottomBar
    @ViewBuilder var content: () -> Content
    @Environment(\.closeOverlay) private var closeOverlay
    @Environment(\.hasOverlaySystemBackBar) private var hasSystemBackBar

    init(
        sourceID: String? = nil,
        trailingLabel: String? = nil,
        @ViewBuilder bottomBar: @escaping () -> BottomBar = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.sourceID = sourceID
        self.trailingLabel = trailingLabel
        self.bottomBar = bottomBar
        self.content = content
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if hasSystemBackBar, let trailingLabel, !trailingLabel.isEmpty {
                    Text(trailingLabel)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xl)
        }
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .top, spacing: 0) {
            if !hasSystemBackBar {
                topBar
            }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            bottomBar()
        }
    }

    private var topBar: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Button {
                closeOverlay()
            } label: {
                Glyph(.back, size: 24)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")

            Spacer(minLength: 0)

            if let trailingLabel, !trailingLabel.isEmpty {
                Text(trailingLabel)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.xs)
    }
}

extension View {
    /// Registers this view's global frame as the zoom origin for `sourceID`.
    func zoomSource(_ id: String) -> some View {
        modifier(ZoomSourceModifier(id: id))
    }

    /// Presents an in-chat overlay layer with 120fps progressive backdrop blur (`UIViewPropertyAnimator.fractionComplete`),
    /// source-frame zoom entrance/exit, and interactive sideways swipe-to-dismiss without conflicting with vertical scroll.
    func zoomOverlayStage(
        sourceID: String?,
        animated: Bool,
        isClosing: Bool,
        onDismissed: @escaping () -> Void
    ) -> some View {
        modifier(
            ZoomOverlayStageModifier(
                sourceID: sourceID,
                animated: animated,
                isClosing: isClosing,
                onDismissed: onDismissed
            )
        )
    }
}

private struct ZoomSourceModifier: ViewModifier {
    let id: String
    @Environment(\.zoomSources) private var registry

    func body(content: Content) -> some View {
        if let registry {
            content
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .global)
                } action: { frame in
                    registry.set(frame, for: id)
                }
                .onDisappear { registry.remove(for: id) }
        } else {
            content
        }
    }
}

/// Drives one continuous `progress` (0 = closed, 1 = open) across entrance, interactive swipe-to-dismiss, and exit:
/// - Real-time progressive `UIVisualEffectView` blur interpolated frame-by-frame via `Animatable` + `fractionComplete`
/// - Subtle adaptive `Palette.bg` veil so foreground typography remains crisp over blurred layers underneath
/// - Smooth zoom from/to the tapped link's frame (or instant opaque mount with zero flash for push notifications)
private struct ZoomOverlayStageModifier: ViewModifier {
    let sourceID: String?
    let animated: Bool
    let isClosing: Bool
    let onDismissed: () -> Void

    @Environment(\.zoomSources) private var zoomSources
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var progress: CGFloat
    @State private var dragOffset: CGSize = .zero
    @State private var isDragging = false
    @State private var hasTriggeredDismiss = false
    @State private var containerSize: CGSize = .zero

    init(sourceID: String?, animated: Bool, isClosing: Bool, onDismissed: @escaping () -> Void) {
        self.sourceID = sourceID
        self.animated = animated
        self.isClosing = isClosing
        self.onDismissed = onDismissed
        // Non-animated opens (push notifications) start fully open on frame 1 with zero chat flash.
        _progress = State(initialValue: animated ? 0 : 1)
    }

    private var usesBlur: Bool { sourceID != nil }

    private var effectiveProgress: CGFloat {
        guard isDragging, dragOffset.width > 0 else { return progress }
        let span = max(containerSize.width * 0.72, 240)
        let dragFraction = min(max(dragOffset.width / span, 0), 1)
        return max(0, progress * (1 - dragFraction))
    }

    /// Curved blur ramp: settles smoothly at the end of entrance and unblurs right away on swipe-back.
    private var blurFraction: CGFloat {
        let p = effectiveProgress
        return p * p
    }

    private var sourceDelta: CGSize {
        guard !reduceMotion, let sourceID, let rect = zoomSources?.frame(for: sourceID),
            containerSize.width > 0, containerSize.height > 0
        else {
            return .zero
        }
        return CGSize(
            width: rect.midX - containerSize.width / 2,
            height: rect.midY - containerSize.height / 2
        )
    }

    func body(content: Content) -> some View {
        let p = effectiveProgress
        let blur = blurFraction
        let scale: CGFloat = reduceMotion ? 1 : (0.90 + 0.10 * p)
        let delta = sourceDelta
        let offsetX: CGFloat =
            reduceMotion
            ? 0
            : (dragOffset.width * 0.42 + (1 - p) * delta.width * 0.22)
        let offsetY: CGFloat =
            reduceMotion
            ? 0
            : (dragOffset.height * 0.12 + (1 - p) * delta.height * 0.30)
        let cornerRadius: CGFloat = reduceMotion ? 0 : (1 - p) * Metrics.Radius.sheet

        ZStack {
            // Layer 1: True progressive gesture-interpolated backdrop blur (or opaque bg for push launch).
            if usesBlur {
                ZStack {
                    AnimatableProgressiveBlur(progress: blur)
                    Palette.bg.opacity(0.42 * blur)
                }
                .ignoresSafeArea()
                .allowsHitTesting(p > 0.05)
            } else {
                Palette.bg
                    .opacity(p)
                    .ignoresSafeArea()
                    .allowsHitTesting(p > 0.05)
            }

            // Layer 2: The overlay page itself, scaling & shifting smoothly from/to its link origin.
            content
                .clipShape(.rect(cornerRadius: cornerRadius, style: .continuous))
                .scaleEffect(scale)
                .offset(x: offsetX, y: offsetY)
                .opacity(min(1, p * 1.35))
        }
        .onGeometryChange(for: CGSize.self) {
            $0.size
        } action: {
            containerSize = $0
        }
        .simultaneousGesture(dismissDragGesture)
        .environment(\.closeOverlay, OverlayDismissAction(action: triggerAnimatedClose))
        .onAppear {
            guard animated, progress < 1 else { return }
            withAnimation(reduceMotion ? Motion.standard : Motion.zoomOpen) {
                progress = 1
            }
        }
        .onChange(of: isClosing) { _, closing in
            if closing { triggerAnimatedClose() }
        }
    }

    private var dismissDragGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .local)
            .onChanged { value in
                guard !hasTriggeredDismiss else { return }
                let dx = value.translation.width
                let dy = value.translation.height
                // Engage only on a clear horizontal rightward drag so vertical scroll inside Ask/Matter never fights.
                if !isDragging {
                    guard dx > 12, dx > abs(dy) * 1.3 else { return }
                    isDragging = true
                }
                dragOffset = CGSize(width: max(0, dx), height: dy * 0.35)
            }
            .onEnded { value in
                guard isDragging else { return }
                let dx = value.translation.width
                let predicted = value.predictedEndTranslation.width
                if dx > 95 || predicted > 240 {
                    triggerAnimatedClose()
                } else {
                    withAnimation(reduceMotion ? Motion.standard : Motion.zoomSnap) {
                        isDragging = false
                        dragOffset = .zero
                    }
                }
            }
    }

    private func triggerAnimatedClose() {
        guard !hasTriggeredDismiss else { return }
        hasTriggeredDismiss = true
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let current = effectiveProgress
        isDragging = false
        dragOffset = .zero
        progress = current
        withAnimation(reduceMotion ? Motion.standard : Motion.zoomClose) {
            progress = 0
        }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(270))
            onDismissed()
        }
    }
}

/// Bridges SwiftUI's 120fps `Animatable` interpolation to UIKit's `UIVisualEffectView` blur radius via
/// `UIViewPropertyAnimator.fractionComplete` so both programmatic animations and interactive swipes interpolate blur.
private struct AnimatableProgressiveBlur: View, Animatable {
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        ProgressiveBlurRepresentable(fraction: progress)
    }
}

private struct ProgressiveBlurRepresentable: UIViewRepresentable {
    let fraction: CGFloat

    func makeUIView(context: Context) -> ProgressiveBlurHostView {
        ProgressiveBlurHostView()
    }

    func updateUIView(_ uiView: ProgressiveBlurHostView, context: Context) {
        uiView.setBlurFraction(fraction)
    }
}

private final class ProgressiveBlurHostView: UIView {
    private let effectView = UIVisualEffectView(effect: nil)
    private var animator: UIViewPropertyAnimator?
    private var latestFraction: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        effectView.frame = bounds
        effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(effectView)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
            self.rebuildAnimator()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil {
            animator?.stopAnimation(true)
            animator = nil
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            rebuildAnimator()
        }
    }

    func setBlurFraction(_ value: CGFloat) {
        let clamped = min(max(value, 0), 0.99)
        latestFraction = clamped
        if clamped <= 0.001 {
            effectView.isHidden = true
            animator?.fractionComplete = 0
            return
        }
        effectView.isHidden = false
        if animator == nil || animator?.state == .inactive {
            rebuildAnimator()
        }
        animator?.fractionComplete = clamped
    }

    private func rebuildAnimator() {
        animator?.stopAnimation(true)
        effectView.effect = nil
        let next = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak effectView] in
            effectView?.effect = UIBlurEffect(style: .systemThinMaterial)
        }
        next.pausesOnCompletion = true
        next.fractionComplete = latestFraction
        animator = next
        effectView.isHidden = latestFraction <= 0.001
    }
}
