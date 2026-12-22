import Foundation

/// One explicit scroll jump on the thread (to the bottom on arrival/button tap, pinning a newly sent owner turn to the
/// top, or revealing a specific historical entry on a quote/notification tap). Each jump carries a unique `token` so
/// repeat jumps to the same target still land.
public struct ThreadScroll: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case bottom
        case pin(UUID)
        case entry(UUID)
    }

    public struct Jump: Equatable, Sendable {
        public let token: UUID
        public let target: Target

        public init(token: UUID = UUID(), target: Target) {
            self.token = token
            self.target = target
        }
    }

    public private(set) var jump: Jump?

    public init() {}

    public mutating func go(_ target: Target) {
        jump = Jump(target: target)
    }

    public mutating func clear(_ token: UUID) {
        if jump?.token == token { jump = nil }
    }
}
