import Foundation

/// A chat's open link as the server sends it (`open` on a chat row or a chat page, §9.2): the exact thread in its app
/// on his phone, or only the app's root. Not `chatLinkOf`, a handle's link that opens anywhere.
public struct ChatOpen: Decodable, Sendable, Equatable {
    /// "Open in WhatsApp" for the exact thread, "Open LINE" for only the app's root, shown as is.
    public let label: String
    public let url: URL
    /// The app's root, sent exactly when `url` is `https` (Instagram, LinkedIn).
    public let fallback: URL?

    public init(label: String, url: URL, fallback: URL? = nil) {
        self.label = label
        self.url = url
        self.fallback = fallback
    }

    /// An `https` link opens only in its app (`.universalLinksOnly`), never Safari; a custom scheme opens as is.
    public var isUniversal: Bool { url.scheme == "https" || url.scheme == "http" }

    /// Whether an app on the phone takes it, asking `isInstalled` (`canOpenURL`) of the root, else of a custom-scheme
    /// link. `canOpenURL` of an `https` link is always true, so such a link with no root is hidden.
    public func isShown(isInstalled: (URL) -> Bool) -> Bool {
        guard let probe = fallback ?? (isUniversal ? nil : url) else { return false }
        return isInstalled(probe)
    }
}
