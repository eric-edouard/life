import SwiftUI

/// A place as a wide tile: a pin, its name over its address, then what it opens in (`opens`: a chip for each maps app,
/// in the app). A notification can't ask which are on the phone: its whole tile is the link (`isLink`).
public struct PlaceBlock<Opens: View>: View {
    private let name: String
    private let address: String
    private let isLink: Bool
    private let opens: Opens

    public init(name: String, address: String, isLink: Bool = false, @ViewBuilder opens: () -> Opens) {
        (self.name, self.address, self.isLink, self.opens) = (name, address, isLink, opens())
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.pin)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(Palette.tint, in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(name).font(.rowTitle)
                    if !address.isEmpty { Text(address).font(.line).foregroundStyle(Palette.muted) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if isLink {
                    Glyph(.open).foregroundStyle(Palette.muted).accessibilityHidden(true)
                }
            }
            opens.padding(.leading, Metrics.disc + Metrics.Spacing.m)
        }
        .foregroundStyle(Palette.fg)
        .padding(.vertical, Metrics.Spacing.m)
        .padding(.horizontal, Metrics.Spacing.l)
        .card(Palette.tile)
    }
}

extension PlaceBlock where Opens == EmptyView {
    /// The whole tile is the link.
    public init(linking name: String, address: String) {
        self.init(name: name, address: address, isLink: true) { EmptyView() }
    }
}
