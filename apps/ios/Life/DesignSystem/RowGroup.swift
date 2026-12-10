import LifeUI
import SwiftUI

/// Rows in one filled group with a hairline between them, starting at the text, and a label above.
struct RowGroup<Content: View>: View {
    var label: String?
    var labelColor = Palette.faint
    var surface = Surface.page
    @ViewBuilder var content: Content

    var body: some View {
        Group(subviews: content) { rows in
            if !rows.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if let label {
                        Caps(label, color: labelColor).padding(.horizontal, Metrics.Spacing.l).accessibilityAddTraits(
                            .isHeader)
                    }
                    VStack(spacing: Metrics.Spacing.zero) {
                        ForEach(rows) { row in
                            row.appears()
                        }
                    }
                    .foregroundStyle(Palette.fg)
                    // A list sits on the page with hairlines; only a sheet's group keeps its tile.
                    .background(
                        surface == .sheet ? surface.fill : .clear, in: .rect(cornerRadius: Metrics.Radius.block))
                }
                .appears()
            }
        }
    }
}
