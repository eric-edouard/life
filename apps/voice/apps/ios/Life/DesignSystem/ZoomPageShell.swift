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
/// - Renders full-bleed inside `RootView`'s chat `ZStack` over `ZoomOverlayStage`'s 120fps GPU material backdrop,
///   strictly above `ThreadView` and strictly below the ONE persistent floating `AskField` (with zero `.clipShape`
///   or redundant empty bottom safe-area bars so scrolled content glides seamlessly behind the top edge and behind
///   `AskField` via `.scrollEdgeEffectStyle(.soft, for: .vertical)`).
/// - On regular iPhones, shows a true circular Liquid Glass `<` back button top-left and optional metadata top-right.
/// - On iPhone Duo (`hasOverlaySystemBackBar`), the `<` back button lives in the native vertical right system rail,
///   so only the subtle metadata label appears at the top of the scroll content.
struct ZoomPageShell<Content: View>: View {
    var sourceID: String?
    var trailingLabel: String?
    @ViewBuilder var content: () -> Content
    @Environment(\.closeOverlay) private var closeOverlay
    @Environment(\.hasOverlaySystemBackBar) private var hasSystemBackBar

    init(
        sourceID: String? = nil,
        trailingLabel: String? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.sourceID = sourceID
        self.trailingLabel = trailingLabel
        self.content = content
    }

    var body: some View {
        if hasSystemBackBar {
            scrollBody
        } else {
            scrollBody
                .safeAreaBar(edge: .top, spacing: 0) {
                    topBar
                }
        }
    }

    private var scrollBody: some View {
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
            .padding(.bottom, Metrics.Spacing.l)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.interactively)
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

    /// Presents an in-chat overlay layer with 120fps GPU-composited progressive backdrop blur (`.thinMaterial`),
    /// source-frame zoom entrance/exit, and interactive sideways swipe-to-dismiss with zero safe-area clipping.
    func zoomOverlayStage(
        sourceID: String?,
        animated: Bool,
        isClosing: Bool,
        onBeginClose: @escaping () -> Void = {},
        onDismissed: @escaping () -> Void
    ) -> some View {
        modifier(
            ZoomOverlayStageModifier(
                sourceID: sourceID,
                animated: animated,
                isClosing: isClosing,
                onBeginClose: onBeginClose,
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
/// - 120fps GPU-composited `.thinMaterial` backdrop + subtle adaptive `Palette.bg` veil (no per-frame Gaussian kernel
///   recompilation and no offscreen `.clipShape` mask pass)
/// - Full-bleed `ScrollView` edge-to-edge behind top safe area and behind `RootView`'s floating `AskField`
/// - Smooth zoom from/to the tapped link's frame (or instant opaque mount with zero flash for push notifications)
private struct ZoomOverlayStageModifier: ViewModifier {
    let sourceID: String?
    let animated: Bool
    let isClosing: Bool
    let onBeginClose: () -> Void
    let onDismissed: () -> Void

    @Environment(\.zoomSources) private var zoomSources
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    @State private var progress: CGFloat
    @State private var dragOffset: CGSize = .zero
    @State private var isDragging = false
    @State private var didRejectDrag = false
    @State private var hasTriggeredDismiss = false
    @State private var containerFrame: CGRect = .zero

    init(
        sourceID: String?,
        animated: Bool,
        isClosing: Bool,
        onBeginClose: @escaping () -> Void,
        onDismissed: @escaping () -> Void
    ) {
        self.sourceID = sourceID
        self.animated = animated
        self.isClosing = isClosing
        self.onBeginClose = onBeginClose
        self.onDismissed = onDismissed
        // Non-animated opens (push notifications) start fully open on frame 1 with zero chat flash.
        _progress = State(initialValue: animated ? 0 : 1)
    }

    private var usesBlur: Bool { sourceID != nil }

    private var effectiveProgress: CGFloat {
        guard isDragging, dragOffset.width > 0 else { return progress }
        let span = max(containerFrame.width * 0.72, 240)
        let dragFraction = min(max(dragOffset.width / span, 0), 1)
        return max(0, progress * (1 - dragFraction))
    }

    /// Curved blur ramp: settles smoothly at the end of entrance and unblurs right away on swipe-back.
    private var blurFraction: CGFloat {
        let p = effectiveProgress
        return p * p
    }

    /// Compares global source frame against global container center so scaling stays centered without safe-area drift.
    private var sourceDelta: CGSize {
        guard !reduceMotion, let sourceID, let rect = zoomSources?.frame(for: sourceID),
            containerFrame.width > 0, containerFrame.height > 0
        else {
            return .zero
        }
        return CGSize(
            width: rect.midX - containerFrame.midX,
            height: rect.midY - containerFrame.midY
        )
    }

    func body(content: Content) -> some View {
        let p = effectiveProgress
        let blur = blurFraction
        let isAtRest = !isDragging && p >= 0.999
        let scale: CGFloat = reduceMotion || isAtRest ? 1 : (0.90 + 0.10 * p)
        let delta = sourceDelta
        let offsetX: CGFloat =
            reduceMotion || isAtRest
            ? 0
            : (dragOffset.width * 0.45 + (1 - p) * delta.width * 0.22)
        let offsetY: CGFloat =
            reduceMotion || isAtRest
            ? 0
            : (dragOffset.height * 0.10 + (1 - p) * delta.height * 0.28)

        ZStack {
            // Layer 1: 120fps GPU-composited progressive backdrop blur (or solid bg for push notification launch).
            if usesBlur {
                ZStack {
                    Rectangle().fill(.thinMaterial)
                    Palette.bg.opacity(0.38)
                }
                .opacity(blur)
                .ignoresSafeArea()
                .allowsHitTesting(p > 0.05)
            } else {
                Palette.bg
                    .opacity(p)
                    .ignoresSafeArea()
                    .allowsHitTesting(p > 0.05)
            }

            // Layer 2: Full-bleed overlay content with zero clipShape so it flows seamlessly behind the top
            // safe area and behind RootView's floating Liquid Glass AskField.
            content
                .scaleEffect(scale)
                .offset(x: offsetX, y: offsetY)
                .opacity(isAtRest ? 1 : min(1, p * 1.35))
        }
        .onGeometryChange(for: CGRect.self) {
            $0.frame(in: .global)
        } action: {
            containerFrame = $0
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
        .onChange(of: scenePhase) { _, phase in
            if phase != .active, isDragging {
                isDragging = false
                didRejectDrag = false
                dragOffset = .zero
            }
        }
    }

    private var dismissDragGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .local)
            .onChanged { value in
                guard !hasTriggeredDismiss, !didRejectDrag else { return }
                let dx = value.translation.width
                let dy = value.translation.height
                // Lock onto horizontal rightward swipe or reject vertical scrolls cleanly so they never latch mid-scroll.
                if !isDragging {
                    if abs(dy) > abs(dx) || dx < -8 {
                        didRejectDrag = true
                        return
                    }
                    guard dx > 12, dx > abs(dy) * 1.3 else { return }
                    isDragging = true
                }
                dragOffset = CGSize(width: max(0, dx), height: dy * 0.30)
            }
            .onEnded { value in
                didRejectDrag = false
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
        onBeginClose()
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let current = effectiveProgress
        progress = current
        withAnimation(reduceMotion ? Motion.standard : Motion.zoomClose) {
            isDragging = false
            didRejectDrag = false
            dragOffset = .zero
            progress = 0
        }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(270))
            onDismissed()
        }
    }
}
