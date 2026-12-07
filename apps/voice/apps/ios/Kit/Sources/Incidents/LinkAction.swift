import Foundation

/// What a link opened in the app does: a pairing link is asked, `life://open?ref=` opens a `life:` ref,
/// `life://open?screen=` opens a top-level screen (`thread`, `pendant`, `settings`, `voices`), anything else, or a
/// pairing link while one is in flight (one pairing at a time), does nothing.
public enum LinkAction: Equatable, Sendable {
    case pair
    case open(String, life: String? = nil, client: String? = nil, kind: String? = nil)
    case screen(String)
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
            } else if let screen = items.first(where: { $0.name == "screen" })?.value, !screen.isEmpty {
                self = .screen(screen)
            } else {
                self = .ignore
            }
        } else {
            self = .ignore
        }
    }
}
