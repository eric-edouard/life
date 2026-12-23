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

    /// Under the network's app, in one word.
    public var word: String {
        switch (read, typing) {
        case (true, true): "Both"
        case (true, false): "Read"
        case (false, true): "Typing"
        case (false, false): "Off"
        }
    }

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
