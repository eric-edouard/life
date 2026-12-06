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
    /// The system bar stands on the right (iPhone Duo): the thread and pages end near it, as the ask field does.
    @Entry var hasTrailingSideBar = false
}

/// Reusable full-screen page shell for focused in-chat overlays (Asks, Matters, People):
/// - Renders full-bleed inside `RootView`'s chat `ZStack` over `ZoomOverlayStage`'s 120fps GPU material backdrop,
///   strictly above `ThreadView` and strictly beneath `RootView`'s persistent top bar (Liquid Glass morphing
///   Pendant ↔ Back) and bottom `AskField`.
/// - Zero `.clipShape` and zero nested safe-area bars so scrolled content glides seamlessly behind both floating bars
///   via `.scrollEdgeEffectStyle(.soft, for: .vertical)` and keeps its exact scroll offset during close animations.
struct ZoomPageShell<Content: View>: View {
    var sourceID: String?
    var trailingLabel: String?
    @ViewBuilder var content: () -> Content
    @State private var position = ScrollPosition()
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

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
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let trailingLabel, !trailingLabel.isEmpty {
                    Text(trailingLabel)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.l)
        }
        // Even a short page drags, so a drag down pulls the keyboard away, as on the thread.
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        .scrollsToBottomWithKeyboard($position)
    }
}

extension EnvironmentValues {
    /// Whether this layer (the thread, or one in-chat overlay) is the one on top: the thread and every overlay stay
    /// mounted together, so a screen-wide event acts only on the top one.
    @Entry var isTopLayer = true
    /// Whether this view is drawn in the thread itself, not in an overlay over it.
    @Entry var isInThread = false
}

extension View {
    /// When the keyboard opens while he reads the end, the top layer's end (the newest lines, a page's buttons) rides
    /// up with it; scrolled back to earlier lines, nothing moves.
    func scrollsToBottomWithKeyboard(_ position: Binding<ScrollPosition>) -> some View {
        modifier(ScrollsToBottomWithKeyboard(position: position))
    }

    /// Registers this view's global frame as the zoom origin for `sourceID`.
    func zoomSource(_ id: String) -> some View {
        modifier(ZoomSourceModifier(id: id))
    }

    /// Presents an in-chat overlay layer with 120fps GPU-composited progressive backdrop blur (`.thinMaterial`),
    /// centered zoom entrance/exit (preserving exact scroll position on close), and interactive sideways swipe-to-dismiss.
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
/// - 120fps GPU-composited `.thinMaterial` backdrop + subtle adaptive `Palette.bg` veil
/// - True `.center`-anchored scaling (never drifts sideways) + gentle clamped vertical lift from the tapped link
/// - Continuous modifier identity across open → rest → close so `ScrollView` never resets its offset when closing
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
    /// The backdrop's blur, on its own slower, even curve so it eases in and out across the whole move.
    @State private var veil: CGFloat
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
        _veil = State(initialValue: animated ? 0 : 1)
    }

    private var usesBlur: Bool { sourceID != nil }

    /// How far a swipe-back has gone, 0 to 1.
    private var dragFraction: CGFloat {
        guard isDragging, dragOffset.width > 0 else { return 0 }
        return min(max(dragOffset.width / max(containerFrame.width * 0.72, 240), 0), 1)
    }

    private var effectiveProgress: CGFloat { progress * (1 - dragFraction) }

    private var blurFraction: CGFloat { veil * (1 - dragFraction) }

    /// Subtle clamped vertical travel from the tapped link (zero horizontal skew so scale stays strictly centered).
    private var verticalTravel: CGFloat {
        guard !reduceMotion, let sourceID, let rect = zoomSources?.frame(for: sourceID),
            containerFrame.height > 0
        else {
            return 0
        }
        let raw = (rect.midY - containerFrame.midY) * 0.16
        return min(max(raw, -40), 40)
    }

    func body(content: Content) -> some View {
        let p = effectiveProgress
        let blur = blurFraction
        let scale: CGFloat = reduceMotion ? 1 : (0.92 + 0.08 * p)
        let offsetX: CGFloat = reduceMotion ? 0 : (dragOffset.width * 0.45)
        let offsetY: CGFloat = reduceMotion ? 0 : (dragOffset.height * 0.08 + (1 - p) * verticalTravel)

        ZStack {
            // Layer 1: 120fps GPU-composited progressive backdrop blur (or solid bg for push notification launch).
            if usesBlur {
                ZStack {
                    Rectangle().fill(.thinMaterial)
                    Palette.bg.opacity(0.38)
                }
                .opacity(blur)
                .ignoresSafeArea()
                .allowsHitTesting(!hasTriggeredDismiss && p > 0.05)
            } else {
                Palette.bg
                    .opacity(p)
                    .ignoresSafeArea()
                    .allowsHitTesting(!hasTriggeredDismiss && p > 0.05)
            }

            // Layer 2: Centered scale/fade with stable identity so closing never resets scroll position.
            content
                .scaleEffect(scale, anchor: .center)
                .offset(x: offsetX, y: offsetY)
                .opacity(hasTriggeredDismiss ? p : min(1, p * 1.35))
                .allowsHitTesting(!hasTriggeredDismiss)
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
            withAnimation(reduceMotion ? Motion.standard : Motion.veilIn) {
                veil = 1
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
        progress = effectiveProgress
        veil = blurFraction
        withAnimation(reduceMotion ? Motion.standard : Motion.zoomClose) {
            isDragging = false
            didRejectDrag = false
            dragOffset = .zero
            progress = 0
        }
        // The thread takes taps from the first frame (above); the layer goes once its veil has cleared.
        withAnimation(reduceMotion ? Motion.standard : Motion.veilOut) {
            veil = 0
        } completion: {
            onDismissed()
        }
    }
}

/// The scroll's bottom edge: its visible height, the offset that shows the end, and whether he reads it.
private struct ScrollBottom: Equatable {
    var height: CGFloat
    var end: CGFloat
    var isNear: Bool
}

private struct ScrollsToBottomWithKeyboard: ViewModifier {
    @Binding var position: ScrollPosition
    @Environment(\.isTopLayer) private var isTopLayer
    /// Whether he was reading the end before the keyboard came.
    @State private var isNear = true
    /// While the keyboard opens over the end he was reading: the end rides up with it.
    @State private var isFollowing = false
    /// The end the ride is headed to, once it has started.
    @State private var ride: CGFloat?

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: ScrollBottom.self) { geometry in
                // `scrollTo(y:)` counts from the content's top; `contentOffset` from above the top inset.
                let end = max(0, geometry.contentSize.height - geometry.containerSize.height)
                return ScrollBottom(
                    height: geometry.containerSize.height, end: end,
                    isNear: geometry.contentOffset.y + geometry.contentInsets.top >= end - geometry.containerSize.height
                        / 4)
            } action: { old, new in
                // The keyboard's part of the inset lands in one step the system animates: one ride on its curve. The
                // composer's part comes frame by frame; retargeting each frame would stall it, so it joins at the end.
                if isFollowing {
                    if ride == nil { Motion.animate(Motion.keyboard) { position.scrollTo(y: new.end) } }
                    ride = new.end
                } else if new.height >= old.height {
                    // Not as the height shrinks: the keyboard shrinks it a frame before its notice and the inset come.
                    isNear = new.isNear
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                isFollowing = isTopLayer && isNear
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if let ride { Motion.animate(Motion.standard) { position.scrollTo(y: ride) } }
                (isFollowing, ride) = (false, nil)
            }
            // Gone before it finished showing: no ride left to finish.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                (isFollowing, ride) = (false, nil)
            }
    }
}
