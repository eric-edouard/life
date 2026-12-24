import LifeUI
import LifeWire
import SwiftUI

/// A product's mark alone, in its own colour, grey when off. The first letter of `name` only for a product this app
/// doesn't know.
struct ProductMark: View {
    let product: KnownProduct?
    let name: String
    var size = Metrics.Settings.nameMark
    var isOn = true

    var body: some View {
        mark
            .foregroundStyle(isOn ? ProductTile.color(product) : Palette.faint)
            .frame(width: size, height: size)
            .opacity(isOn ? 1 : Metrics.Opacity.pending)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var mark: some View {
        switch product {
        case .life, .toldLife: Glyph(.life, size: size)
        case .pendant: Glyph(.pendant, size: size)
        case .agentReports: Glyph(.doc, size: size)
        case let product?:
            if let asset = product.asset {
                Image(asset).renderingMode(product.isManyColoured && isOn ? .original : .template).resizable()
                    .scaledToFit()
            }
        case nil:
            Text(name.prefix(1).uppercased())
                .font(size < Metrics.Settings.hiddenBadgeLarge ? .lineStrong : .settingsFigure).fixedSize()
        }
    }
}

/// A product as a tile: its mark in its own colour on one quiet tile. Off is grey; hidden is dimmed, with a closed eye.
struct ProductTile: View {
    let product: KnownProduct?
    let name: String
    var size = Metrics.Settings.rowTile
    var isOn = true
    var isHidden = false
    /// Someone who receives something, rather than an app: a disc.
    var isRound = false
    /// A tile that stands alone in a drawing needs a fill the page or sheet behind it can't swallow.
    var fill: Color?

    /// A product's own colour, for its mark and the lines it draws.
    static func color(_ product: KnownProduct?) -> Color {
        guard let color = product?.color else { return Palette.muted }
        return Palette.token(dark: color.dark, light: color.light)
    }

    private static let well = Palette.token(dark: KnownProduct.well.dark, light: KnownProduct.well.light)

    var body: some View {
        let shape = isRound ? AnyShape(.circle) : AnyShape(.rect(cornerRadius: size * 0.29))
        ProductMark(product: product, name: name, size: size * (isRound ? 0.5 : 0.58), isOn: isOn)
            .opacity(isOn && isHidden ? Metrics.Opacity.faded : 1)
            .frame(width: size, height: size)
            .background(isOn ? fill ?? Self.well : Palette.tint, in: shape)
            .overlay(alignment: .bottomTrailing) { if isOn, isHidden { closedEye } }
            .accessibilityHidden(true)
    }

    private var closedEye: some View {
        let isLarge = size >= Metrics.tapTarget
        let badge = isLarge ? Metrics.Settings.hiddenBadgeLarge : Metrics.Settings.hiddenBadge
        let out: CGFloat = isLarge ? 5 : 4
        return Glyph(.hidden, size: badge * 0.7).foregroundStyle(Palette.fg)
            .frame(width: badge, height: badge)
            .background(Palette.bg, in: .circle)
            .offset(x: out, y: out)
    }
}

/// Every product the app knows, then an unknown one.
struct ProductTileGrid: View {
    var size = Metrics.Settings.rowTile
    var isOn = true
    var isHidden = false

    var body: some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: size), spacing: Metrics.Spacing.m)], spacing: Metrics.Spacing.m
        ) {
            ForEach(KnownProduct.allCases, id: \.self) {
                ProductTile(product: $0, name: $0.rawValue, size: size, isOn: isOn, isHidden: isHidden)
            }
            ProductTile(product: nil, name: "Unknown", size: size, isOn: isOn, isHidden: isHidden)
        }
    }
}

#if DEBUG
    private struct ProductTileStates: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xl) {
                    ProductTileGrid(size: Metrics.Settings.sourceIcon)
                    ProductTileGrid(size: Metrics.Settings.sourceIcon, isHidden: true)
                    ProductTileGrid(size: Metrics.Settings.sourceIcon, isOn: false)
                    ProductTileGrid()
                    ProductTileGrid(isHidden: true)
                    ProductTileGrid(isOn: false)
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Every product, light") { ProductTileStates().preferredColorScheme(.light) }
    #Preview("Every product, dark") { ProductTileStates().preferredColorScheme(.dark) }
#endif
