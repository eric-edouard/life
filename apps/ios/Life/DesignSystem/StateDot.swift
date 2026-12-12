import LifeUI
import SwiftUI

/// The dot beside a state word: filled, in the state's colour; lit and breathing while it is recording.
struct StateDot: View {
    var color: Color
    var isLit = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isDim = false

    var body: some View {
        Circle().fill(color).frame(width: Metrics.dot, height: Metrics.dot)
            .shadow(color: isLit ? color.opacity(Metrics.Opacity.dim) : .clear, radius: Metrics.Shadow.stateDot)
            .opacity(isLit && isDim ? Metrics.Opacity.breathDim : 1)
            .animation(
                isLit && !reduceMotion ? Motion.breath : nil, value: isDim
            )
            .onAppear { isDim = isLit }
            .accessibilityHidden(true)
    }
}
