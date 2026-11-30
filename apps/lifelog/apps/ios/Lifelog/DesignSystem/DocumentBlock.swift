import SwiftUI

/// A document Life shows (an invoice): its title, its lines, its total, on a card.
struct DocumentBlock: View {
    let title: String
    let lines: [String]
    var total: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title).font(.rowTitle)
            ForEach(lines, id: \.self) { Text($0).font(.line).foregroundStyle(Palette.muted) }
            if let total { Text(total).font(.rowTitle) }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}
