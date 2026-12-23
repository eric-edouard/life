import LifeWire

/// What the other person's app draws under their newest message, by whether they may see that he read it.
public enum ReceiptSign: Hashable, Sendable {
    case nothing
    /// Ticks under it; `isLit`: in the network's own colour for read.
    case ticks(Int, isLit: Bool)
    case words(String)

    /// The sign in `source`'s own way; a network this app doesn't know says "Read".
    public static func of(_ source: String, isRead: Bool) -> Self {
        switch source {
        case "whatsapp": .ticks(2, isLit: isRead)
        case "telegram": .ticks(isRead ? 2 : 1, isLit: false)
        case "imessage": .words(isRead ? "Read 14:02" : "Delivered")
        case "messenger": .words(isRead ? "Seen" : "Delivered")
        case "instagram", "linkedin": isRead ? .words("Seen") : .nothing
        default: isRead ? .words("Read") : .nothing
        }
    }
}

/// What people on one network see of him: nothing the network can't show from Life, whatever its switch says.
public struct SeenSignals: Equatable, Sendable {
    public let read: Bool
    public let typing: Bool

    public init(in network: ListedReach, isOn: (ChatSignal) -> Bool) {
        read = network.takes[.readReceipts] && isOn(.readReceipts)
        typing = network.takes[.typing] && isOn(.typing)
    }

    /// The picture in one sentence.
    public func spoken(in network: String) -> String {
        "In \(network), people \(read ? "see" : "don’t see") that you read, and "
            + "\(typing ? "see" : "don’t see") that you type."
    }
}

/// His switches Life refused that have no row in front of him: another app's, or one the app shown can't take now.
public enum MissedRefusals {
    public static func lines(
        in networks: [ListedReach], shown: String, refusal: (String, ChatSignal) -> String?
    ) -> [String] {
        networks.flatMap { network in
            ChatSignal.allCases.compactMap { signal in
                guard network.source != shown || !network.takes[signal],
                    let refusal = refusal(network.source, signal)
                else { return nil }
                return "\(network.label) \(signal == .readReceipts ? "read receipts" : "typing"). \(refusal)"
            }
        }
    }
}
