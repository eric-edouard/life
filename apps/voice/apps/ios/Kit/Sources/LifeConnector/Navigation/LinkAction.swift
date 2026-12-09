import Foundation

/// One part of the phone's settings, by the key Life's settings block and `life://open?screen=settings/<key>` name it
/// with; the last four are also pages of the Settings screen.
public enum SettingsKey: String, Hashable, Sendable {
    case needs, faceid, appear, aura, messaging, dictation, pendant, allows, help
    case connection, diagnostics, backup, pair
}

/// A top-level destination opened by a `life://open?screen=<screen>` link. Unknown names fail to parse so a bogus
/// screen link never closes the owner's open screens.
public enum ScreenLink: Equatable, Sendable {
    case thread
    case pendant
    case voices
    /// The Messaging tab's list.
    case messaging
    case settings(SettingsKey?)

    public init?(_ raw: String) {
        switch raw {
        case "thread": self = .thread
        case "pendant": self = .pendant
        case "voices": self = .voices
        case "messaging": self = .messaging
        case "settings": self = .settings(nil)
        default:
            guard raw.hasPrefix("settings/"),
                let key = SettingsKey(rawValue: String(raw.dropFirst("settings/".count)))
            else { return nil }
            self = .settings(key)
        }
    }
}

/// What a link opened in the app does: a pairing link is asked, `life://open?ref=` opens a `life:` ref,
/// `life://open?screen=` opens a typed `ScreenLink`, anything else, or a pairing link while one is in flight (one
/// pairing at a time), does nothing.
public enum LinkAction: Equatable, Sendable {
    case pair
    case open(String, life: String? = nil, client: String? = nil, kind: String? = nil)
    case screen(ScreenLink)
    case ignore

    /// `isPairLink`: the link names a server or a Life to pair with (the app parses it); `isPairing`: a pairing is
    /// being checked now.
    public init(url: URL, isPairLink: Bool, isPairing: Bool) {
        if isPairLink {
            self = isPairing ? .ignore : .pair
        } else if url.host == "open",
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        {
            if let ref = items.first(where: { $0.name == "ref" })?.value, !ref.isEmpty {
                let life = items.first(where: { $0.name == "life" })?.value.flatMap { $0.isEmpty ? nil : $0 }
                let client = items.first(where: { $0.name == "client" })?.value.flatMap { $0.isEmpty ? nil : $0 }
                let kind = items.first(where: { $0.name == "kind" })?.value.flatMap { $0.isEmpty ? nil : $0 }
                self = .open(ref, life: life, client: client, kind: kind)
            } else if let raw = items.first(where: { $0.name == "screen" })?.value,
                let screen = ScreenLink(raw)
            {
                self = .screen(screen)
            } else {
                self = .ignore
            }
        } else {
            self = .ignore
        }
    }
}
