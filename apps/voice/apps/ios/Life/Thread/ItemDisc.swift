import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ItemDisc: View {
    let face: ItemFace?
    var icon = Glyph.Mark.doc
    var isExpanded = false
    var bare: CGFloat?
    @ScaledMetric private var disc = Metrics.disc
    private var size: CGFloat { bare ?? (isExpanded ? disc * Metrics.askDisc / Metrics.disc : disc) }
    private var ink: Color { bare == nil ? Palette.muted : Palette.fg }

    var body: some View {
        Group {
            switch face {
            case .party(let party): Face(party: party, size: size)
            case .initial(let letter): Text(letter.uppercased()).font(.rowTitle).foregroundStyle(Palette.muted)
            case .network(let network): NetworkMark(network: network, size: bare ?? 22)
            // A filled symbol weighs more than the stroked marks: bare, it is drawn lighter and a little smaller.
            case .symbol(let name):
                Image(systemName: name).font(
                    .system(size: bare.map { $0 - 2 } ?? 17, weight: bare == nil ? .regular : .light)
                )
                .foregroundStyle(ink)
            case .icon(let key): LifeIcon(key, size: bare ?? 20).foregroundStyle(ink)
            case .mark(let mark): Glyph(mark, size: bare ?? 20).foregroundStyle(ink)
            case nil: Glyph(icon, size: bare ?? 20).foregroundStyle(ink)
            }
        }
        .frame(width: size, height: size).background(bare == nil ? Palette.tint : .clear, in: .circle)
        .accessibilityHidden(true)
    }
}
