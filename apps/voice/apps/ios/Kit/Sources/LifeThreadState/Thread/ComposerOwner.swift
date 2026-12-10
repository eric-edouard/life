import LifeWire
import Foundation

/// What one composer (`AskField`) speaks to, passed in by its placement: Life's field computes it from Life's pages
/// (`current(door:life:)`, in the app), a chat page's field is built with its fixed `.chat`. One source of truth for
/// text and attachment cleanup, dictation reset and the attachment picker's guards, telling a loading Ask overlay from
/// the thread while keeping his words across a loading-to-resolved change on the same presentation.
public enum ComposerOwner: Equatable, Sendable {
    case thread
    case ask(UUID, ref: String?)
    case settled(UUID)
    case matter(UUID, resolved: Bool)
    case profile(UUID, resolved: Bool)
    case naming(String)
    /// A chat page's field: its words are that chat's slot in `ComposerStore`, its Send a typed card. Never changes for
    /// the field it is given to (another chat is another page, another field).
    case chat(ChatPageTarget)

    /// False while an Ask, Matter, or Profile overlay is still loading or failed to resolve, so Send stays unlit and
    /// blocked until the presentation can receive a follow-up.
    public var canSend: Bool {
        switch self {
        case .ask(_, ref: nil), .matter(_, resolved: false), .profile(_, resolved: false): false
        default: true
        }
    }

    /// True when `self` was a loading overlay that just resolved on the same presentation.
    public func resolvedInto(_ next: Self) -> Bool {
        switch (self, next) {
        case (.ask(let a, ref: nil), .ask(let b, ref: .some)): a == b
        case (.matter(let a, resolved: false), .matter(let b, resolved: true)): a == b
        case (.profile(let a, resolved: false), .profile(let b, resolved: true)): a == b
        default: false
        }
    }
}
