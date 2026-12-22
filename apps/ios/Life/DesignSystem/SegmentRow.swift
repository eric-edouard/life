import SwiftUI

/// Labels side by side, each as wide as its words plus an equal share of what is left, all as tall as the tallest. Too
/// narrow for their words, they share the width by length and wrap.
struct SegmentRow: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let widths = widths(in: proposal.width, of: subviews)
        return CGSize(width: widths.reduce(0, +), height: height(subviews, widths))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (subview, width) in zip(subviews, widths(in: bounds.width, of: subviews)) {
            subview.place(
                at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: width, height: bounds.height))
            x += width
        }
    }

    private func widths(in room: CGFloat?, of subviews: Subviews) -> [CGFloat] {
        let ideal = subviews.map { $0.sizeThatFits(.unspecified).width }
        let sum = ideal.reduce(0, +)
        guard let room, room.isFinite, sum > 0 else { return ideal }
        let spare = room - sum
        return spare >= 0 ? ideal.map { $0 + spare / CGFloat(ideal.count) } : ideal.map { $0 * room / sum }
    }

    private func height(_ subviews: Subviews, _ widths: [CGFloat]) -> CGFloat {
        zip(subviews, widths).map { $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height }.max() ?? 0
    }
}
