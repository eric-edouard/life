import LifeWire

/// How hard an AI thinks, drawn as a row of dots: the deeper, the more of them.
public struct ThinkingDepth: Sendable, Equatable {
    public static let dots = 14

    /// How many dots are full.
    public let full: Int
    /// He picked an effort this app can place; else the account's own is drawn, fainter.
    public let isSet: Bool
    /// What the picture means; nil for an effort this app can't place.
    public let words: String?

    /// T3's efforts from the lightest to the deepest. T3 lists them in either order, so their place there says nothing.
    private static let order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "ultrathink"]

    public init(_ selection: SettingValue, in choices: [Setting.Choice]) {
        let held = AISelection(selection)
        let mine = choices.filter { choice in
            choice.agent?.instanceId == held?.instanceId && (held?.model == nil || choice.agent?.modelId == held?.model)
        }
        let ranks = Set(mine.compactMap { Self.efforts($0.value).compactMap(Self.rank).first }).sorted()
        let chosen = Self.efforts(selection)
        guard let rank = chosen.compactMap(Self.rank).first, let place = ranks.firstIndex(of: rank), ranks.count > 1
        else {
            (full, isSet) = (Self.dots / 2, false)
            words = chosen.isEmpty ? "Its usual thinking" : nil
            return
        }
        let share = Double(place + 1) / Double(ranks.count) * Double(Self.dots)
        (full, isSet) = (max(2, Int(share.rounded())), true)
        words =
            place == 0
            ? "Quick, and light on your plan"
            : place == ranks.count - 1 ? "Thinks longest, uses the most" : "Between quick and deep"
    }

    private static func rank(_ effort: String) -> Int? { order.firstIndex(of: effort.lowercased()) }

    private static func efforts(_ selection: SettingValue) -> [String] {
        guard case .record(let parts) = selection else { return [] }
        if let main = parts["main"] { return efforts(main) }
        return (parts["options"]?.items ?? []).compactMap { option in
            guard case .record(let option) = option else { return nil }
            return option["value"]?.text
        }
    }
}
