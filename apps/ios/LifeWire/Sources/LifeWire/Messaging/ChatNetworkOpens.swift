/// One network of a chat page's head and where a tap on its mark goes: its own chat in its own app.
public struct ChatNetworkOpen: Identifiable, Sendable, Equatable {
    public let network: String
    /// Nil while only its row is held: a merged row's chats carry no link of their own until the page is read.
    public let open: ChatOpen?
    public var id: String { network }

    public init(network: String, open: ChatOpen?) { (self.network, self.open) = (network, open) }
}

extension ChatPageChat {
    /// Each of its networks that opens somewhere, newest first: a merged page's newest chat on each, else its own.
    public var networkOpens: [ChatNetworkOpen] {
        guard let merged else {
            guard let ref, let open else { return [] }
            return [ChatNetworkOpen(network: ref.source, open: open)]
        }
        let opening = merged.filter { $0.open != nil }.sorted { $0.last.at > $1.last.at }
        return networks.compactMap { network in
            opening.first { $0.ref.source == network }.map { ChatNetworkOpen(network: network, open: $0.open) }
        }
    }

    /// The link of the message's own chat, including a member of a merged page.
    public func open(in chat: ChatRef) -> ChatOpen? {
        guard let merged else { return open }
        return merged.first { $0.ref == chat }?.open
    }
}

extension ChatRow {
    /// The same before its page is read, so the head's marks stand there from its first frame.
    public var networkOpens: [ChatNetworkOpen] {
        guard merged == nil else { return networks.map { ChatNetworkOpen(network: $0, open: nil) } }
        return open.map { [ChatNetworkOpen(network: source, open: $0)] } ?? []
    }
}
