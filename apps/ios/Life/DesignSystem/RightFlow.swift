import SwiftUI

/// Views in lines that wrap whole, each line flush right.
struct RightFlow: Layout {
    var spacing: CGFloat
    /// Between lines.
    var lineSpacing: CGFloat

    private func lines(_ subviews: Subviews, width: CGFloat) -> [[Int]] {
        var lines: [[Int]] = [[]]
        var x: CGFloat = 0
        for (i, view) in subviews.enumerated() {
            let w = view.sizeThatFits(.unspecified).width
            if x > 0, x + w > width { lines.append([]); x = 0 }
            lines[lines.count - 1].append(i)
            x += w + spacing
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = lines(subviews, width: width)
        var heights: [CGFloat] = []
        var widest: CGFloat = 0
        for row in rows {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            heights.append(sizes.map(\.height).max() ?? 0)
            let total: CGFloat = sizes.map(\.width).reduce(0, +)
            widest = max(widest, total + spacing * CGFloat(max(row.count - 1, 0)))
        }
        let gaps: CGFloat = lineSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(
            width: proposal.width ?? widest, height: heights.reduce(0, +) + gaps)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in lines(subviews, width: bounds.width) {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            var x = bounds.maxX - sizes.map(\.width).reduce(0, +) - spacing * CGFloat(max(row.count - 1, 0))
            for (i, size) in zip(row, sizes) {
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += (sizes.map(\.height).max() ?? 0) + lineSpacing
        }
    }
}
