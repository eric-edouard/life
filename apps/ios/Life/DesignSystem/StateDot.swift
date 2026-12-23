import LifeUI
import SwiftUI

/// The dot beside a state word: filled, in the state's colour; lit and breathing while it is recording.
struct StateDot: View {
    var color: Color
    var isLit = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        BreathingDot(color: color, isLit: isLit, isBreathing: isLit && !reduceMotion)
            .frame(width: Metrics.dot, height: Metrics.dot)
            .accessibilityHidden(true)
    }
}

/// Core Animation breathes it, not SwiftUI: it is on screen for as long as he records, and a SwiftUI animation that never
/// ends has the app draw every frame.
private struct BreathingDot: UIViewRepresentable {
    let color: Color
    let isLit: Bool
    let isBreathing: Bool

    func makeUIView(context: Context) -> DotView { DotView() }

    func updateUIView(_ view: DotView, context: Context) {
        let resolved = color.resolve(in: context.environment).cgColor
        view.layer.backgroundColor = resolved
        view.layer.shadowColor = resolved
        view.layer.shadowOpacity = isLit ? Float(Metrics.Opacity.dim) : 0
        view.isBreathing = isBreathing
    }

    final class DotView: UIView {
        private static let breath = "breath"
        var isBreathing = false { didSet { if isBreathing != oldValue { breathe() } } }

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            layer.shadowOffset = .zero
            layer.shadowRadius = Metrics.Shadow.stateDot
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            layer.cornerRadius = bounds.height / 2
            layer.shadowPath = UIBezierPath(ovalIn: bounds).cgPath
        }

        // Leaving the window drops a layer's animations.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            breathe()
        }

        private func breathe() {
            layer.removeAnimation(forKey: Self.breath)
            guard isBreathing, window != nil else { return }
            let breath = CABasicAnimation(keyPath: "opacity")
            breath.fromValue = 1
            breath.toValue = Metrics.Opacity.breathDim
            breath.duration = Motion.pulse / 2
            breath.autoreverses = true
            breath.repeatCount = .infinity
            breath.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            // The app going to the background would remove it.
            breath.isRemovedOnCompletion = false
            layer.add(breath, forKey: Self.breath)
        }
    }
}
