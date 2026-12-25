import Foundation
import LifeWire

/// Stable render projections rebuilt when a page changes, never during a view's layout.
public struct ChatDisplayDay: Identifiable {
    public let day: Date
    public var items: [ChatDisplayItem]
    public var id: Date { day }

    public init(day: Date, items: [ChatDisplayItem]) {
        self.day = day
        self.items = items
    }
}

public struct ChatDisplayItem: Identifiable, Equatable, Sendable {
    public let message: ChatMessage
    public let look: ChatMessage.Look
    public let place: ChatRuns.Place
    public let index: Int
    public var id: MessageRef { message.id }
}
