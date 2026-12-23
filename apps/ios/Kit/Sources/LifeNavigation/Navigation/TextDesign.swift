import LifeWire

/// The thread's text and spacing as Text size and spacing groups them: every basic Life serves, with a name of its own.
public enum TextDesign {
    public struct Named: Hashable, Sendable, Identifiable {
        /// A basic's name, or the part of it its measures share (`answer.body`).
        public let id: String
        public let title: String
    }

    public static let styles: [Named] = [
        Named(id: "greeting", title: "Greeting"), Named(id: "answer.heading2", title: "Large heading"),
        Named(id: "answer.heading3", title: "Small heading"), Named(id: "answer.body", title: "Answers"),
        Named(id: "answer.strong", title: "Bold text"), Named(id: "thread.secondary", title: "Secondary text"),
        Named(id: "thread.caption", title: "Captions"), Named(id: "owner.message", title: "Your messages"),
        Named(id: "answer.code", title: "Code"),
    ]

    public static let gaps: [Named] = [
        Named(id: "thread.speakerGap", title: "Between speakers"), Named(id: "thread.turnGap", title: "Between turns"),
        Named(id: "thread.gutter", title: "Screen edges"), Named(id: "thread.itemGap", title: "Between parts"),
        Named(id: "answer.paragraphGap", title: "Between paragraphs"),
        Named(id: "answer.headingBefore", title: "Above a heading"),
        Named(id: "answer.headingAfter", title: "Below a heading"),
        Named(id: "answer.listItemGap", title: "Between list items"),
        Named(id: "answer.listMarkerGap", title: "After a list mark"),
    ]

    /// Your bubble's own spaces.
    public static let bubble: [Named] = [
        Named(id: "owner.horizontalPadding", title: "Inside, left and right"),
        Named(id: "owner.verticalPadding", title: "Inside, top and bottom"), Named(id: "owner.inset", title: "Outside"),
        Named(id: "owner.statusGap", title: "Above the status"),
    ]
    public static let position = "owner.alignment"
    public static let color = "owner.background"

    /// What each style can change, its step on the slider last.
    public static let measures: [(id: String, title: String, step: Double)] = [
        ("size", "Size", 1), ("weight", "Weight", 50), ("lineSpacing", "Line spacing", 1),
    ]

    public static func measures(of style: String) -> [String] { measures.map { "\(style).\($0.id)" } }

    /// Every basic the page changes, once each.
    public static let all: [String] =
        styles.flatMap { measures(of: $0.id) } + gaps.map(\.id) + bubble.map(\.id) + [position, color]

    public static func definition(_ name: String) -> DesignCatalog.BasicDefinition? {
        DesignCatalog.basicDefinitions.first { $0.name == name }
    }

    /// The ones of `names` that are not as Life came, with the value they came with.
    public static func standards(_ names: [String], in catalog: DesignCatalog) -> [String: String] {
        names.reduce(into: [:]) { found, name in
            guard let standard = definition(name)?.default, catalog.value(name) != standard else { return }
            found[name] = standard
        }
    }

    /// How much "All text" can change.
    public static let scales = 60.0...200.0
    private static let sizes: [String] = styles.map { "\($0.id).size" }

    /// Every style's size against the one it came with, on average, in percent.
    public static func scale(of catalog: DesignCatalog) -> Double {
        let shares = sizes.compactMap { name in
            definition(name).flatMap { Double($0.default) }.map { catalog.number(name) / $0 * 100 }
        }
        return shares.isEmpty ? 100 : (shares.reduce(0, +) / Double(shares.count)).rounded()
    }

    /// Every style at `scale` percent of the size it came with, inside what Life takes.
    public static func sizes(at scale: Double) -> [String: String] {
        let scale = min(max(scale, scales.lowerBound), scales.upperBound)
        return sizes.reduce(into: [:]) { found, name in
            guard let basic = definition(name), let standard = Double(basic.default) else { return }
            found[name] = written(standard * scale / 100, for: basic)
        }
    }

    /// One basic at `value`, a whole number inside its bounds.
    public static func written(_ value: Double, for basic: DesignCatalog.BasicDefinition) -> String {
        String(Int(min(max(value.rounded(), basic.min ?? value), basic.max ?? value)))
    }
}

/// His bubble's own two colours, as Life keeps them: `#RRGGBB/#RRGGBB`, light then dark.
public struct BubbleColors: Equatable, Sendable {
    public var light, dark: String

    /// What "Your own colors" starts from: the bubble as it came.
    public static let start = BubbleColors(light: "#DBDCDE", dark: "#1A1A19")

    public init(light: String, dark: String) { (self.light, self.dark) = (light, dark) }

    /// Nil: one of the named colours.
    public init?(_ value: String) {
        let pair = value.split(separator: "/").map(String.init)
        guard pair.count == 2 else { return nil }
        self.init(light: pair[0], dark: pair[1])
    }

    public var value: String { "\(light)/\(dark)" }
}
