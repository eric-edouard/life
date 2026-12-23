import LifeUI
import SwiftUI
import UIKit

/// What scrolls behind bare controls at a screen's edge, the tabs or the chat list's filters: blurred more and more
/// toward the edge under a little of the page's own colour, black in the dark and never grey, so it is still seen passing
/// (the owner, 23 Dec 2026). The system's soft edge alone leaves the words readable there; a whole material greys the page.
/// It starts `Metrics.CompactTab.veilRise` away from its controls, from nothing.
struct EdgeVeil: View {
    let edge: VerticalEdge
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        ZStack {
            if isOpaque {
                Palette.bg.mask { rises(from: 0, to: 0.4) }
            } else {
                // Each blurs what the ones before it blurred: light where it starts, deep at the edge.
                ForEach(Metrics.CompactTab.blurs, id: \.share) { blur in
                    ClearBlur(share: blur.share).mask { rises(from: blur.from, to: blur.to) }
                }
                Palette.bg.opacity(Metrics.CompactTab.veil).mask { rises(from: 0, to: 1) }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// Nothing until `from`, whole past `to`, both a share of the way to its edge.
    private func rises(from: Double, to: Double) -> some View {
        LinearGradient(
            stops: [.init(color: .clear, location: from), .init(color: .black, location: to)],
            startPoint: edge == .top ? .bottom : .top, endPoint: edge == .top ? .top : .bottom)
    }
}

extension View {
    /// What scrolls under the header fades into it along the whole of it (`EdgeVeil`), in place of the system's soft edge,
    /// which is over in a few points (the owner, 23 Dec 2026: "more progression").
    func veiledUnderHeader() -> some View { modifier(VeiledUnderHeader()) }
}

private struct VeiledUnderHeader: ViewModifier {
    /// Something passes under it: at rest what stands first under the header stays sharp.
    @State private var isScrolledUnder = false

    func body(content: Content) -> some View {
        content
            .scrollEdgeEffectHidden(true, for: .top)
            .onScrollGeometryChange(for: Bool.self) {
                $0.contentOffset.y + $0.contentInsets.top > Metrics.Spacing.xs
            } action: { _, isUnder in
                isScrolledUnder = isUnder
            }
            .overlay {
                GeometryReader { room in
                    EdgeVeil(edge: .top)
                        .frame(height: room.safeAreaInsets.top + Metrics.CompactTab.veilRise)
                        .offset(y: -room.safeAreaInsets.top)
                        .opacity(isScrolledUnder ? 1 : 0)
                        .motion(Motion.standard, value: isScrolledUnder)
                }
                .allowsHitTesting(false)
            }
    }
}

/// The system's blur alone, held part of the way in: its radius is a share of a whole material's, its tint left out.
private struct ClearBlur: UIViewRepresentable {
    let share: Double

    func makeUIView(context: Context) -> HeldBlurView { .init(share: share) }
    func updateUIView(_ view: HeldBlurView, context: Context) { _ = (view, context) }

    static func dismantleUIView(_ view: HeldBlurView, coordinator: Void) { view.release() }
}

private final class HeldBlurView: UIVisualEffectView {
    private let share: Double
    private var held: UIViewPropertyAnimator?
    private var foreground: Task<Void, Never>?

    init(share: Double) {
        self.share = share
        super.init(effect: nil)
        // iOS ends every running animation in the background, and this one with it: whole or gone on return.
        foreground = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(
                named: UIApplication.willEnterForegroundNotification
            )
            .map({ _ in () }) {
                self?.hold()
            }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { letGo() } else { hold() }
    }

    func release() {
        foreground?.cancel()
        letGo()
    }

    private func hold() {
        letGo()
        let held = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in
            self?.effect = UIBlurEffect(style: .dark)
        }
        held.pausesOnCompletion = true
        held.fractionComplete = share
        self.held = held
        // The first view blurs; the ones between it and the content lay the style's grey over it.
        for tint in subviews.dropFirst() where tint !== contentView { tint.isHidden = true }
    }

    /// An animator let go while paused traps: it is stopped first.
    private func letGo() {
        held?.stopAnimation(true)
        held = nil
        effect = nil
    }
}
