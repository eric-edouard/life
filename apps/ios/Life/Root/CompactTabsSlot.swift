import LifeUI
import SwiftUI
import UIKit

struct CompactTabsSlot: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom

    /// The room the tabs take over the safe area, whose lower part they share with the home indicator; the field above
    /// keeps the rest of its gap to them itself.
    private var height: CGFloat {
        Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
            - homeIndicatorRoom
    }

    var body: some View {
        Color.clear.frame(height: isShown ? height : 0)
            .frame(maxWidth: .infinity)
            .background {
                CompactTabsVeil()
                    .padding(.top, -Metrics.CompactTab.veilRise)
                    .ignoresSafeArea(edges: .bottom)
                    .opacity(isShown ? 1 : 0)
            }
            // Under the field, whose glass it reaches behind.
            .zIndex(-1)
            .accessibilityHidden(true)
            .motion(Motion.keyboard, value: isShown)
    }
}

/// What scrolls behind the bare tabs: blurred out of reading, still faintly passing, and near black where nothing is
/// (the owner, 23 Dec 2026: "ever so slightly see some blurred content"). The system's soft edge alone leaves the words
/// readable there; a whole material greys the page and blurs so wide that nothing shows through.
private struct CompactTabsVeil: View {
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        Group {
            if isOpaque {
                Palette.bg
            } else {
                PartialBlur(share: Metrics.CompactTab.blur).overlay(Palette.bg.opacity(Metrics.CompactTab.veil))
            }
        }
        .mask(alignment: .top) {
            VStack(spacing: Metrics.Spacing.zero) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                    .frame(height: Metrics.CompactTab.veilRise)
                Color.black
            }
        }
        .allowsHitTesting(false)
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
