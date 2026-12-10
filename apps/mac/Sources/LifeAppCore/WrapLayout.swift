import SwiftUI

/// Wrapping horizontal flow for pills that exceed one line.
public struct WrapLayout: Layout {
    public var spacing: CGFloat

    public init(spacing: CGFloat = 8) {
        self.spacing = spacing
    }

    /// Where each item goes, relative to the top-left of the space, and the size of them all: an item that would cross
    /// `width` starts a new row, unless it is first in its row.
    public static func origins(of sizes: [CGSize], width: CGFloat, spacing: CGFloat) -> (
        origins: [CGPoint], size: CGSize
    ) {
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0
        var origins: [CGPoint] = []
        for size in sizes {
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            origins.append(CGPoint(x: x, y: y))
            x += size.width
            widest = max(widest, x)
            x += spacing
            rowHeight = max(rowHeight, size.height)
        }
        return (origins, CGSize(width: min(width, widest), height: y + rowHeight))
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        Self.origins(
            of: subviews.map { $0.sizeThatFits(.unspecified) }, width: proposal.width ?? .infinity, spacing: spacing
        )
        .size
    }

    public func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let origins = Self.origins(of: sizes, width: bounds.width, spacing: spacing).origins
        for (view, (origin, size)) in zip(subviews, zip(origins, sizes)) {
            view.place(
                at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: ProposedViewSize(size))
        }
    }
}
