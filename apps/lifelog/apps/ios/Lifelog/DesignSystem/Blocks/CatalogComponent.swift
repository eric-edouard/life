import LifeConnector
import SwiftUI

/// One component of the design catalog, drawn from its tree (`DesignCatalog.component`): the look lives in
/// `design-catalog.json`, the blocks here in Swift. A screen names the component and hands it its data.
///
/// The served entry wins when this build can draw it; else the bundled one (`DesignCatalog.component`), so one bad edit
/// falls back for that component alone. No block draws a size, a colour or a number of its own: a type step, a `Metrics`
/// value, a `Palette` colour.
struct CatalogComponent: View {
    /// The answer block kind it draws (`place`, `phrase`).
    let name: String
    /// Its data: each param's value by name, as its tree's `$name` slots read them.
    let data: [String: String]
    /// The action its data offers, when a node names one (`CatalogAction`).
    var tap: (CatalogAction) -> Void = { _ in }
    @Environment(\.designCatalog) private var catalog

    var body: some View {
        if let entry = catalog.component(name), entry.isSupported {
            CatalogNodeView(node: entry.tree, data: data, tap: tap)
        }
    }
}

/// A node of a component's tree, and the place each building block's look lives.
private struct CatalogNodeView: View {
    let node: CatalogNode
    let data: [String: String]
    var tap: (CatalogAction) -> Void = { _ in }

    var body: some View {
        switch node {
        case .card(let children, let action): card(children, action)
        case .text(let text, let style, let weight):
            Text(value(text)).font(Self.step(style, weight)).foregroundStyle(Self.colour(style))
        case .icon(let mark, let isRound): CatalogMark(name: mark, isRound: isRound)
        case .listItem(let title, let subtitle, let icon, let trailing, let children):
            listRow(title, subtitle, icon, trailing, children)
        case .row(let children, let gap):
            HStack(spacing: Self.spacing(gap)) { nodes(children) }
        case .stack(let children, let gap):
            VStack(alignment: .leading, spacing: Self.spacing(gap)) { nodes(children) }
        // The locked draft draws with the one Swift view that owns a draft and its Send control, from the card's own
        // data: no component arranges it, and it is wired when cards move onto the catalog (M4).
        case .draft, .unknown: EmptyView()
        }
    }

    private func card(_ children: [CatalogNode], _ action: CatalogAction?) -> some View {
        let content = VStack(alignment: .leading, spacing: Metrics.Spacing.m) { nodes(children) }
            .padding(.vertical, Metrics.Spacing.m).padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
        return Button {
            if let action { tap(action) }
        } label: {
            content
        }
        .buttonStyle(.plain).disabled(action == nil)
    }

    private func listRow(
        _ title: String, _ subtitle: String?, _ icon: CatalogNode.Icon?,
        _ trailing: CatalogNode.Trailing?, _ children: [CatalogNode]
    ) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            if let icon { CatalogMark(name: icon.mark, isRound: icon.isRound) }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(value(title)).font(.rowTitle)
                if let subtitle { Text(value(subtitle)).font(.line).foregroundStyle(Palette.muted) }
                nodes(children)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let trailing {
                if let text = trailing.text {
                    Text(value(text)).font(.lineStrong).foregroundStyle(Palette.muted)
                }
                if let symbol = trailing.symbol { CatalogMark(name: symbol, isRound: false) }
            }
        }
    }

    private func nodes(_ list: [CatalogNode]) -> some View {
        ForEach(Array(list.enumerated()), id: \.offset) { _, child in
            CatalogNodeView(node: child, data: data, tap: tap)
        }
    }

    /// A slot's value, or its literal text.
    private func value(_ text: String) -> String {
        guard text.hasPrefix("$") else { return text }
        return data[String(text.dropFirst())] ?? ""
    }

    private static func spacing(_ gap: CatalogGap) -> CGFloat {
        switch gap {
        case .xs: Metrics.Spacing.xs
        case .s: Metrics.Spacing.s
        case .m: Metrics.Spacing.m
        case .l: Metrics.Spacing.l
        case .xl: Metrics.Spacing.xl
        }
    }

    /// A style and a weight, each an existing step of the scale (`Typography`): no size of its own.
    private static func step(_ style: CatalogStyle, _ weight: CatalogWeight) -> TypeStep {
        switch (style, weight) {
        case (.title, .strong): .rowTitle
        case (.title, .regular): .titleLight
        case (.body, .strong): .bodyStrong
        case (.body, .regular): .body15
        case (.secondary, .strong): .lineStrong
        case (.secondary, .regular): .line
        case (.caption, .strong): .metaStrong
        case (.caption, .regular): .meta
        }
    }

    private static func colour(_ style: CatalogStyle) -> Color {
        switch style {
        case .title, .body: Palette.fg
        case .secondary: Palette.muted
        case .caption: Palette.faint
        }
    }
}

/// One of Life's own marks, by the name the catalog writes (`records/design-catalog.ts`, `Mark`), on a faded round disc
/// when the catalog asks for one.
private struct CatalogMark: View {
    let name: String
    var isRound = false

    var body: some View {
        Glyph(Glyph.Mark(name) ?? .pin)
            .foregroundStyle(Palette.muted)
            .frame(width: Metrics.disc, height: Metrics.disc)
            .background(isRound ? Palette.tint : Color.clear, in: .circle)
            .accessibilityHidden(true)
    }
}

extension Glyph.Mark {
    /// Life's marks by the name the catalog writes: a mark added there without its case here draws the pin, so both
    /// change together, and a new mark comes with a new building-block version (`DesignCatalog.blocks`).
    init?(_ name: String) {
        let marks: [String: Glyph.Mark] = [
            "search": .search, "mic": .mic, "send": .send, "close": .close, "fold": .fold, "offline": .offline,
            "mac": .mac, "open": .open, "tick": .tick, "bubble": .bubble, "calendar": .calendar, "pin": .pin,
            "doc": .doc, "person": .person, "undo": .undo, "back": .back, "stop": .stop, "clock": .clock,
            "card": .card, "wave": .wave, "life": .life, "bank": .bank, "speak": .speak, "full": .full,
            "paintbrush": .paintbrush,
        ]
        guard let mark = marks[name] else { return nil }
        self = mark
    }
}
