import LifeUI
import LifeWire
import SwiftUI

/// A product as a tile: its mark in white on its brand's colour, or a muted mark on a quiet tile when off. The first
/// letter of `name` only for a product this app doesn't know.
struct ProductTile: View {
    let product: KnownProduct?
    let name: String
    var size = Metrics.Settings.rowTile
    var isOn = true

    static func color(_ product: KnownProduct?) -> Color {
        let tile = product?.tile ?? KnownProduct.ink
        return Palette.token(dark: tile.dark, light: tile.light)
    }

    var body: some View {
        mark
            .foregroundStyle(isOn ? Palette.onDarkBubble : Palette.muted)
            .frame(width: size, height: size)
            .background(isOn ? Self.color(product) : Palette.tint, in: .rect(cornerRadius: size * 0.27))
            .accessibilityHidden(true)
    }

    @ViewBuilder private var mark: some View {
        let inside = size * 0.58
        switch product {
        case .life: Glyph(.life, size: inside)
        case .pendant: Glyph(.pendant, size: inside)
        case .toldLife: Glyph(.bubble, size: inside)
        case .agentReports: Glyph(.doc, size: inside)
        case let product?:
            if let asset = product.asset {
                Image(asset).renderingMode(.template).resizable().scaledToFit().frame(width: inside, height: inside)
            }
        case nil:
            Text(name.prefix(1).uppercased()).font(size < Metrics.tapTarget ? .lineStrong : .settingsFigure)
        }
    }
}

/// Every product the app knows, then an unknown one.
struct ProductTileGrid: View {
    var size = Metrics.Settings.rowTile
    var isOn = true

    var body: some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: size), spacing: Metrics.Spacing.m)], spacing: Metrics.Spacing.m
        ) {
            ForEach(KnownProduct.allCases, id: \.self) {
                ProductTile(product: $0, name: $0.rawValue, size: size, isOn: isOn)
            }
            ProductTile(product: nil, name: "Unknown", size: size, isOn: isOn)
        }
    }
}

#if DEBUG
    private struct ProductTileStates: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xl) {
                    ForEach([true, false], id: \.self) { isOn in
                        ProductTileGrid(size: Metrics.Settings.sourceIcon, isOn: isOn)
                        ProductTileGrid(isOn: isOn)
                    }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Every product, light") { ProductTileStates().preferredColorScheme(.light) }
    #Preview("Every product, dark") { ProductTileStates().preferredColorScheme(.dark) }
#endif
