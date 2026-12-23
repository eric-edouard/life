import LifeUI
import SwiftUI
import UIKit

/// What scrolls behind bare controls at a screen's edge, the tabs or the chat list's filters: blurred out of reading,
/// still seen passing, neither grey nor black over it (the owner, 23 Dec 2026: "blurry and still kind of see the content
/// underneath"). The system's soft edge alone leaves the words readable there; a whole material greys the page and blurs so
/// wide that nothing shows through. It fades out over `Metrics.CompactTab.veilRise`, on the side away from its edge.
struct EdgeVeil: View {
    let edge: VerticalEdge
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        Group {
            if isOpaque {
                Palette.bg
            } else {
                PartialBlur(share: Metrics.CompactTab.blur).overlay(Palette.bg.opacity(Metrics.CompactTab.veil))
            }
        }
        .mask {
            VStack(spacing: Metrics.Spacing.zero) {
                if edge == .top { Color.black }
                LinearGradient(
                    colors: [.clear, .black], startPoint: edge == .top ? .bottom : .top,
                    endPoint: edge == .top ? .top : .bottom
                )
                .frame(height: Metrics.CompactTab.veilRise)
                if edge == .bottom { Color.black }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The system's blur held part of the way in, so both its radius and its grey are a share of a whole material's: no
/// SwiftUI material goes that light.
private struct PartialBlur: UIViewRepresentable {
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
            self?.effect = UIBlurEffect(style: .regular)
        }
        held.pausesOnCompletion = true
        held.fractionComplete = share
        self.held = held
    }

    /// An animator let go while paused traps: it is stopped first.
    private func letGo() {
        held?.stopAnimation(true)
        held = nil
        effect = nil
    }
}
