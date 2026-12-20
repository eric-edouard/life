import Foundation

/// Whether Life's private ChatGPT login is linked with the primary Codex account, separate, or unreadable.
public enum CodexScope: Equatable, Sendable {
    case linked
    case separate
    case unknown
}
