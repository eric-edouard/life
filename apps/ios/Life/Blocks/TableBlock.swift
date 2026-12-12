import LifeUI
import SwiftUI

/// Life's table: its columns muted, its rows, its total.
struct TableBlock: View {
    let columns: [String]
    let rows: [[String]]
    var total: String?

    var body: some View {
        // Full width: only the last column right-aligned, no rules (spacing only).
        Grid(alignment: .trailing, horizontalSpacing: Metrics.Spacing.l, verticalSpacing: Metrics.Spacing.s) {
            GridRow {
                ForEach(Array(columns.enumerated()), id: \.offset) { i, name in
                    Text(name).font(.heading).foregroundStyle(Palette.muted)
                        .gridColumnAlignment(i == columns.count - 1 ? .trailing : .leading)
                        .frame(
                            maxWidth: i == 0 ? .infinity : nil, alignment: i == columns.count - 1 ? .trailing : .leading
                        )
                }
            }
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                GridRow {
                    ForEach(Array(row.enumerated()), id: \.offset) { i, cell in
                        Text(cell).monospacedDigit().frame(
                            maxWidth: i == 0 ? .infinity : nil, alignment: i == columns.count - 1 ? .trailing : .leading
                        )
                    }
                }
            }
            if let total {
                GridRow {
                    if columns.count > 1 {
                        Text(UICopy.total).font(.rowTitle).frame(maxWidth: .infinity, alignment: .leading)
                            .gridCellColumns(columns.count - 1)
                        Text(total).font(.rowTitle).monospacedDigit()
                    } else {
                        Text("\(UICopy.total) \(total)").font(.rowTitle).monospacedDigit()
                    }
                }
                .padding(.top, Metrics.Spacing.xs)
            }
        }
        .frame(maxWidth: .infinity)
    }
}
