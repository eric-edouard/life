import Foundation

/// A top-level destination opened by a `life://open?screen=<screen>` link. Unknown names fail to parse so a bogus
/// screen link never closes the owner's open screens.
public enum ScreenLink: Equatable, Sendable {
    case thread
    /// The main chat, its field listening on his own tap ("Talk to Life" on the Lock Screen).
    case talk
    /// The main chat, for what he shared from another app; an open draft edit or name keeps its page.
    case share
    case pendant
    case voices
    /// Pairing a pendant (from outside the app, only the Pendant with its button), and what its light means.
    case pendantPair, pendantLight
    /// What his agents are doing now.
    case agentWork
    /// His computer's screen; from outside the app, only the Computer page with its button.
    case computerScreen
    /// The Messaging tab's list.
    case messaging
    /// Settings, at its root (nil) or a place in it: a setting by its key, or a page by its name (`SettingsLinks`).
    case settings(String?)
    /// The thread, at one of Life's entries, by its id (`entry/<id>`): a "Hey Life" ask's answer or end.
    case entry(Int)

    public init?(_ raw: String) {
        switch raw {
        case "thread": self = .thread
        case "talk": self = .talk
        case "share": self = .share
        case "pendant": self = .pendant
        case "pendant/pair": self = .pendantPair
        case "pendant/light": self = .pendantLight
        case "voices": self = .voices
        case "agent-work": self = .agentWork
        case "computer-screen": self = .computerScreen
        case "messaging": self = .messaging
        case "settings": self = .settings(nil)
        default:
            if raw.hasPrefix("entry/") {
                guard let id = Int(raw.dropFirst("entry/".count)), id > 0 else { return nil }
                self = .entry(id)
                return
            }
            guard raw.hasPrefix("settings/"), raw.count > "settings/".count else { return nil }
            self = .settings(String(raw.dropFirst("settings/".count)))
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
