import LifeUI
import SwiftUI

/// A document Life shows (an invoice): its title, its lines, its total, on the `paper` fill, dark or light with the theme.
struct DocumentBlock: View {
    let title: String
    let lines: [String]
    var total: String?
    var kind: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.rowTitle)
                Spacer(minLength: Metrics.Spacing.s)
                if let kind {
                    Text(kind.prefix(1).uppercased() + kind.dropFirst()).font(.heading).foregroundStyle(Palette.muted)
                }
            }
            ForEach(lines, id: \.self) { Text($0).font(.line) }
            if let total { Text(total).font(.rowTitle) }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Palette.fg).background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
