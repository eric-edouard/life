import LifeUI
import SwiftUI

/// A question inside Life's answer: its answers as equal pills two to a line, the likelier one filled and last (owner,
/// 24 Nov 2026). When any answer would wrap at half the width, or at the largest Dynamic Type sizes, every answer takes
/// the full width, so no two pills side by side ever differ in height (his ask of 6 Dec 2026).
struct QuestionBlock: View {
    let answers: [String]
    var recommended: String?
    var say: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.sendFlight) private var flight
    /// Each answer's place on screen, kept out of SwiftUI's state so scrolling redraws nothing.
    @State private var frames = Frames()

    var body: some View {
        let ordered = answers.filter { $0 != recommended } + answers.filter { $0 == recommended }
        PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
            ForEach(ordered, id: \.self) { answer in
                Button(answer) {
                    if let flight {
                        flight.leaving(from: frames.byAnswer[answer]) { say(answer) }
                    } else {
                        say(answer)
                    }
                }
                .buttonStyle(PillStyle(kind: answer == recommended ? .filled : .quiet, size: .row))
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .global)
                } action: {
                    frames.byAnswer[answer] = $0
                }
            }
        }
    }
}

private final class Frames { var byAnswer: [String: CGRect] = [:] }

/// Pills two to a line at equal width, an odd last one the full width; all stacked full width when any one would not
/// fit its half on one line (`QuestionBlock`, `AnswerPills`, `VoicesRow`).
struct PairsOrStack: Layout {
    let spacing: CGFloat
    var isStacked = false

    private func isPaired(_ subviews: Subviews, width: CGFloat) -> Bool {
        let half = (width - spacing) / 2
        return !isStacked && subviews.count > 1 && subviews.allSatisfy { $0.sizeThatFits(.unspecified).width <= half }
    }

    /// Each pill's frame, from the top left.
    private func frames(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
        let paired = isPaired(subviews, width: width)
        let half = (width - spacing) / 2
        var (frames, y, i) = ([CGRect](), CGFloat(0), 0)
        while i < subviews.count {
            let isPair = paired && i + 1 < subviews.count
            let w = isPair ? half : width
            let row = isPair ? [i, i + 1] : [i]
            let h = row.map { subviews[$0].sizeThatFits(.init(width: w, height: nil)).height }.max() ?? 0
            for (n, _) in row.enumerated() {
                frames.append(CGRect(x: CGFloat(n) * (half + spacing), y: y, width: w, height: h))
            }
            y += h + spacing
            i += row.count
        }
        return frames
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        return CGSize(width: width, height: frames(subviews, width: width).last?.maxY ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
            view.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: .init(width: frame.width, height: frame.height))
        }
    }
}
