import SwiftUI

/// A question inside Life's answer: its answers as equal pills side by side, the likelier one filled, on the right
/// (owner, 24 Nov 2026). At the largest Dynamic Type sizes they stack.
struct QuestionBlock: View {
    let answers: [String]
    var recommended: String?
    var say: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let ordered = answers.filter { $0 != recommended } + answers.filter { $0 == recommended }
        let perRow = size.isAccessibilitySize ? 1 : 2
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(Array(stride(from: 0, to: ordered.count, by: perRow)), id: \.self) { start in
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(ordered[start..<min(start + perRow, ordered.count)], id: \.self) { answer in
                        Button(answer) { say(answer) }
                            .buttonStyle(PillStyle(kind: answer == recommended ? .filled : .quiet, size: .row))
                    }
                }
            }
        }
    }
}
