import LifeNavigation
/// Maps a computer overview panel's node id to the Life Settings page opened by its "More settings" chip,
/// and computes the page zoom keeping the 3-column map above its 860 px narrow-list breakpoint.
public enum OverviewNodeSettings {
    /// The overview page switches to narrow lists at `max-width: 860px` (inclusive), so zoom targets 864.
    public static let mapTargetWidth: Double = 864
    /// Floor that keeps a 748 pt pane on the 3-column map (`748 / 864 = 0.8657`).
    public static let minZoom: Double = 0.86

    public static func zoom(forWidth width: Double) -> Double {
        guard width > 0, width < mapTargetWidth else { return 1 }
        return max(minZoom, width / mapTargetWidth)
    }

    private static let messagingNetworks: Set<String> = [
        "whatsapp",
        "imessage",
        "instagram",
        "line",
        "messenger",
        "linkedin",
        "telegram",
    ]

    /// Nil for `memory` and for nodes whose own primary button already opens their Settings page (`ai`, `backup`).
    public static func path(for node: String) -> SettingsPath? {
        if messagingNetworks.contains(node) {
            return .messagingNetwork(node)
        }
        switch node {
        case "memory", "ai", "backup":
            return nil
        case "voice":
            return .area(.pendant)
        case "screen", "screen-words":
            return .rememberedScreen
        case "agents":
            return .agents
        case "computer":
            return .area(.computer)
        case "phone-app":
            return .area(.phone)
        default:
            return .privacy(.sources)
        }
    }
}
