import Foundation

/// A chat's network as he knows it ("WhatsApp", "iMessage"), from the source Life names it by; "The chat" when none.
public enum NetworkName {
    public static func name(_ source: String?) -> String {
        guard let source else { return "The chat" }
        return names[source] ?? source.capitalized
    }

    /// Whether `source` is a network Life knows by name (a `channel:` scope on a network, not one chat).
    public static func isNetwork(_ source: String) -> Bool { names[source] != nil }

    private static let names = [
        "whatsapp": "WhatsApp", "imessage": "iMessage", "messenger": "Messenger", "instagram": "Instagram",
        "linkedin": "LinkedIn", "telegram": "Telegram", "line": "LINE", "gmail": "Mail", "mail": "Mail",
    ]

    /// The app a network's chat opens in, from its name ("iMessage" opens in Messages; every other in its own).
    public static func app(_ network: String) -> String {
        network.lowercased() == "imessage" ? "Messages" : network
    }
}
