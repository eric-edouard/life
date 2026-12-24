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
        (self.label, self.url, self.fallback) = (label, url, fallback)
    }

    /// The app it opens in, read off the label ("WhatsApp" from "Open in WhatsApp", "LINE" from "Open LINE"): what a
    /// tap nothing took names ("WhatsApp isn't on this phone").
    public var appName: String {
        for prefix in ["Open in ", "Open "] where label.hasPrefix(prefix) {
            return String(label.dropFirst(prefix.count))
        }
        return label
    }

    /// An `https` link opens only in its app (`.universalLinksOnly`), never Safari; a custom scheme opens as is.
    public var isUniversal: Bool { url.scheme == "https" || url.scheme == "http" }

    /// Whether `target` is an `sms:` / `imessage:` URL that lacks a concrete recipient (e.g. `sms:`, `sms://`,
    /// `sms:/open?addresses=...`), which on iOS silently opens a blank new message composer.
    public static func isBlankMessageRecipient(_ target: URL) -> Bool {
        guard let scheme = target.scheme?.lowercased(), scheme == "sms" || scheme == "imessage" else { return false }
        let raw = target.absoluteString
        guard let colon = raw.firstIndex(of: ":") else { return true }
        let rest = raw[raw.index(after: colon)...]
        let recipient =
            rest.split(
                maxSplits: 1, omittingEmptySubsequences: false, whereSeparator: { $0 == "?" || $0 == "&" || $0 == "#" }
            ).first ?? ""
        let trimmed = recipient.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed.hasPrefix("/")
    }

    /// Primary URL when safe to open; `nil` if it would silently open a blank SMS/iMessage recipient.
    public var safeURL: URL? { Self.isBlankMessageRecipient(url) ? nil : url }

    /// Fallback URL when safe to open.
    public var safeFallback: URL? { fallback.flatMap { Self.isBlankMessageRecipient($0) ? nil : $0 } }

    /// Whether an app on the phone takes it, asking `isInstalled` (`canOpenURL`) of the root, else of a custom-scheme
    /// link. `canOpenURL` of an `https` link is always true, so such a link with no root is hidden.
    public func isShown(isInstalled: (URL) -> Bool) -> Bool {
        let primary = safeURL
        let root = safeFallback
        guard primary != nil || root != nil else { return false }
        guard let probe = root ?? (primary.flatMap { isUniversal ? nil : $0 }) else { return false }
        return isInstalled(probe)
    }
}
