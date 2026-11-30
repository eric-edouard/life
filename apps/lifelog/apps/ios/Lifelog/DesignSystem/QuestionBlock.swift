import SwiftUI

/// A question inside Life's answer: its answers as equal pills side by side, the likelier one filled, on the right
/// (owner, 24 Nov 2026). At the largest sizes they stack, each at full width.
struct QuestionBlock: View {
    let answers: [String]
    var recommended: String?
    var say: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let order = answers.filter { $0 != recommended } + answers.filter { $0 == recommended }
        let per = size.isAccessibilitySize ? 1 : 2
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(Array(stride(from: 0, to: order.count, by: per)), id: \.self) { i in
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(order[i..<min(i + per, order.count)], id: \.self) { answer in
                        Button(answer) { say(answer) }.buttonStyle(
                            .pill(answer == recommended ? .filled : .quiet, size: .row))
                    }
                }
            }
        }
    }
}
