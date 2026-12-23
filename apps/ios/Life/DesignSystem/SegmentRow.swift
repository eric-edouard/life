import SwiftUI

/// Labels side by side in equal parts, all as tall as the tallest. Where a word is wider than its part, or equal parts
/// cost the labels another line, each gets what its longest word needs and a share of the rest by length.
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
        let whole = subviews.map { $0.sizeThatFits(.unspecified).width }
        guard let room, room.isFinite, !whole.isEmpty else { return whole }
        // Asked for no width, a label answers with its longest word's.
        let word = subviews.map { $0.sizeThatFits(ProposedViewSize(width: 0, height: nil)).width }
        let equal = whole.map { _ in room / CGFloat(whole.count) }
        let more = zip(whole, word).map { max(0, $0 - $1) }
        let spare = room - word.reduce(0, +), wish = more.reduce(0, +)
        guard spare > 0, wish > 0 else { return equal }
        let shared = zip(word, more).map { $0 + spare * $1 / wish }
        let fits = zip(word, equal).allSatisfy { $0 <= $1 }
        return fits && height(subviews, equal) <= height(subviews, shared) ? equal : shared
    }

    private func height(_ subviews: Subviews, _ widths: [CGFloat]) -> CGFloat {
        zip(subviews, widths).map { $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height }.max() ?? 0
    }
}
