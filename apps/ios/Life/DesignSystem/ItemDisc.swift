import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// Whose face an item has: a person's picture or initial (who asks), else a mark (a thing with no one behind it).
enum ItemFace: Equatable {
    case party(Party)
    case initial(String)
    /// A network's own mark (`NetworkMark`): a fix of a network that signed Life out.
    case network(String)
    /// The mark of the provider an agent runs on (`ProviderMark`).
    case provider(String)
    /// An SF Symbol (onboarding's rows).
    case symbol(String)
    /// An icon Life names by key (`LifeIcon`): the ask's own, else its matter's.
    case icon(String)
    /// The matter's icon the prototype draws with its own mark (a place's pin, a bank).
    case mark(Glyph.Mark)
}

/// An item's face, 40 pt (v3's `.disc`): who asks, in their face's shape (`Face.outline`), else a mark, round. It grows
/// with the text size. Bare (a chat row's lead, `ChatLinkRow`): the mark alone at `bare` points in the words' colour, no
/// disc behind it.
struct ItemDisc: View {
    let face: ItemFace?
    var icon = Glyph.Mark.doc
    var isExpanded = false
    var bare: CGFloat?
    @ScaledMetric private var disc = Metrics.disc
    private var size: CGFloat { bare ?? (isExpanded ? disc * Metrics.askDisc / Metrics.disc : disc) }
    private var kind: Party.Kind? { if case .party(let party) = face { party.kind } else { nil } }
    private var ink: Color { bare == nil ? Palette.muted : Palette.fg }

    var body: some View {
        Group {
            switch face {
            case .party(let party): Face(party: party, size: size)
            case .initial(let letter): Text(letter.uppercased()).font(.rowTitle).foregroundStyle(Palette.muted)
            case .provider(let driver): ProviderMark(driver: driver, size: bare ?? 22)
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
        .frame(width: size, height: size)
        .background(bare == nil ? Palette.tint : .clear, in: Face.outline(kind, size: size))
        .accessibilityHidden(true)
    }
}
