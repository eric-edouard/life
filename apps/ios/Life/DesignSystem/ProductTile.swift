import LifeUI
import LifeWire
import SwiftUI

/// A product's mark alone, in its own colour, grey when off. For a product this app doesn't know, uses its server-sent
/// `appearance` symbol and accent when present, otherwise the first letter of `name`.
struct ProductMark: View {
    private static let symbolMarks: [String: Glyph.Mark] = [
        "doc": .doc, "doc.text": .doc, "doc.plaintext": .doc, "note.text": .doc, "folder": .doc,
        "calendar": .calendar,
        "mail": .mail, "envelope": .mail, "envelope.fill": .mail,
        "chat": .chat, "bubble": .chat, "bubble.left": .chat, "message": .chat,
        "phone": .phone,
        "person": .person,
        "users": .users, "person.2": .users,
        "bookmark": .bookmark,
        "pin": .pin, "mappin": .pin,
        "clock": .clock,
        "card": .card, "creditcard": .card,
        "bank": .bank, "building.columns": .bank,
        "wave": .wave, "waveform": .wave,
        "bell": .bell,
        "heart": .heart,
        "camera": .camera,
        "moon": .moon,
        "pulse": .pulse, "waveform.path.ecg": .pulse,
        "shield": .shield,
        "key": .key,
        "lock": .lock,
        "pencil": .pencil,
        "apps": .apps, "square.grid.2x2": .apps, "globe": .apps,
        "photo": .photo,
        "clip": .clip, "paperclip": .clip,
        "mic": .mic,
        "video": .video,
        "computer": .computer, "mac": .computer, "macbook": .computer, "desktopcomputer": .computer,
        "settings": .settings, "gear": .settings, "gearshape": .settings,
        "wifi": .wifi,
        "plane": .plane, "paperplane": .plane,
        "paintbrush": .paintbrush,
        "search": .search, "magnifyingglass": .search,
        "archive": .archive, "archivebox": .archive,
        "ghost": .ghost, "phantom": .ghost,
    ]

    let product: KnownProduct?
    let name: String
    var size = Metrics.Settings.nameMark
    var isOn = true
    var appearance: IntegrationAppearance?

    var body: some View {
        mark
            .foregroundStyle(isOn ? ProductTile.color(product, appearance: appearance) : Palette.faint)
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
            if let paths = appearance?.iconPaths, !paths.isEmpty {
                LifeIcon(paths: paths, size: size)
            } else if let glyph = Self.glyph(for: appearance?.symbol) {
                Glyph(glyph, size: size)
            } else {
                Text(name.prefix(1).uppercased())
                    .font(size < Metrics.Settings.hiddenBadgeLarge ? .lineStrong : .settingsFigure).fixedSize()
            }
        }
    }

    private static func glyph(for raw: String?) -> Glyph.Mark? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return symbolMarks[trimmed]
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
    /// Server-sent symbol and accent for an external plugin integration (`product == nil`).
    var appearance: IntegrationAppearance?

    /// A product's own colour, for its mark and the lines it draws.
    static func color(_ product: KnownProduct?, appearance: IntegrationAppearance? = nil) -> Color {
        if let color = product?.color {
            return Palette.token(dark: color.dark, light: color.light)
        }
        return accentColor(appearance?.accent) ?? Palette.muted
    }

    /// Resolves a server-sent 6-digit hex accent (solid or light/dark pair) into a dynamic colour.
    static func accentColor(_ accent: IntegrationAppearance.Accent?) -> Color? {
        switch accent {
        case let .solid(value):
            guard let rgb = hex(value) else { return nil }
            return Palette.token(dark: rgb, light: rgb)
        case let .pair(light, dark):
            guard let lightRGB = hex(light), let darkRGB = hex(dark) else { return nil }
            return Palette.token(dark: darkRGB, light: lightRGB)
        case nil:
            return nil
        }
    }

    private static func hex(_ raw: String) -> UInt32? {
        let digits = raw.hasPrefix("#") ? raw.dropFirst() : raw[...]
        guard digits.count == 6 else { return nil }
        return UInt32(digits, radix: 16)
    }

    private static let well = Palette.token(dark: KnownProduct.well.dark, light: KnownProduct.well.light)

    private var pluginAccent: Color? {
        guard product == nil else { return nil }
        return Self.accentColor(appearance?.accent)
    }

    var body: some View {
        let shape = isRound ? AnyShape(.circle) : AnyShape(.rect(cornerRadius: size * 0.29))
        ProductMark(
            product: product, name: name, size: size * (isRound ? 0.5 : 0.58), isOn: isOn, appearance: appearance
        )
        .opacity(isOn && isHidden ? Metrics.Opacity.faded : 1)
        .frame(width: size, height: size)
        .background {
            shape.fill(isOn ? fill ?? Self.well : Palette.tint)
            if isOn, fill == nil, let accent = pluginAccent {
                shape.fill(accent.opacity(0.12))
            }
        }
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
