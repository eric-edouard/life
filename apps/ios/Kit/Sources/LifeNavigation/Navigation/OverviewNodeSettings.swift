/// Maps a computer overview panel's node id to the Life Settings page opened by its "More settings" chip.
public enum OverviewNodeSettings {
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
