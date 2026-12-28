import Foundation

/// The pairing link the Mac shows as a QR code (`pairLinkOf`, voice.ts), read once:
/// `life://pair?life=<origin>&code=<code>&phoneProof=<secret>&url=<origin>/voice&token=<token>&mac=<key>&relay=<url>`. Each half (Life,
/// the voice server) is read on its own, and each carries the Mac link's address, which its requests go over. Over the Mac link any address is
/// valid (a loopback one too): iroh carries the words, encrypted to the Mac's key. Without it, HTTPS only, but for a
/// Life on this device's own loopback (a demo Life on the Mac, read by the simulator), whose words never leave the
/// machine.
public struct PairLink: Equatable, Sendable {
    public let life: LifePairing?
    public let server: Pairing?

    private static let loopback: Set<String?> = ["127.0.0.1", "localhost"]

    /// These links can confer phone authority. Reject the entire link before parsing either credential.
    public enum Destination: Sendable {
        case phone, mac
    }

    public init?(link: URL, destination: Destination) {
        guard link.scheme == "life", link.host() == "pair",
            let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        let value = { (name: String) in items.first(where: { $0.name == name })?.value }
        let macLink = MacLinkAddress(mac: value("mac"), relay: value("relay"))
        let isLinked = macLink != nil
        func origin(_ name: String, loopback: Bool) -> URL? {
            guard let url = value(name).flatMap(URL.init(string:)), url.host() != nil,
                url.scheme == "https"
                    || (url.scheme == "http" && (isLinked || (loopback && Self.loopback.contains(url.host()))))
            else { return nil }
            return url
        }
        let names = Set(items.map(\.name))
        switch destination {
        case .mac:
            guard names == ["life", "code", "mac", "relay", "macAppProof"], names.count == items.count,
                let macLink, let origin = origin("life", loopback: true),
                let code = value("code"), code.wholeMatch(of: /[A-Za-z0-9]{6}/) != nil,
                let proof = value("macAppProof"), proof.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil
            else { return nil }
            life = LifePairing(origin: origin, code: code, macLink: macLink, macAppProof: proof)
            server = nil
            return
        case .phone:
            guard !names.contains("macAppProof") else { return nil }
        }
        let phoneProof = value("phoneProof")
        if (phoneProof == nil || phoneProof?.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil),
            let origin = origin("life", loopback: true), let code = value("code"),
            code.wholeMatch(of: /[A-Za-z0-9]{6}/) != nil
        {
            life = LifePairing(origin: origin, code: code, macLink: macLink, phoneProof: phoneProof)
        } else {
            life = nil
        }
        // The token is base64url, as `mint-token` makes it: nothing else reaches a header.
        if let server = origin("url", loopback: false), let token = value("token"),
            token.wholeMatch(of: /[A-Za-z0-9_-]{16,256}/) != nil
        {
            self.server = Pairing(server: server, token: token, macLink: macLink)
        } else {
            server = nil
        }
        if life == nil && server == nil { return nil }
    }
}

/// Life's half of a pairing link: the origin of its connector, the pairing code its Mac shows (5 minutes), and the Mac
/// link its requests go over (nil: directly).
public struct LifePairing: Equatable, Sendable {
    public let origin: URL
    public let code: String
    public let phoneProof: String?
    public let macLink: MacLinkAddress?
    public let macAppProof: String?
    public var transportProof: String? { macAppProof.map { "macApp:" + $0 } ?? phoneProof }

    fileprivate init(origin: URL, code: String, macLink: MacLinkAddress, macAppProof: String) {
        (self.origin, self.code, self.macLink, self.macAppProof) = (origin, code, macLink, macAppProof)
        phoneProof = nil
    }

    public init(origin: URL, code: String, macLink: MacLinkAddress? = nil, phoneProof: String? = nil) {
        macAppProof = nil
        (self.origin, self.code, self.macLink, self.phoneProof) = (origin, code, macLink, phoneProof)
    }
}

/// The voice server's half of a pairing link: its URL, this phone's token, which travels in every request, and the Mac
/// link they go over (nil: directly).
public struct Pairing: Equatable, Sendable {
    public let server: URL
    public let token: String
    public let macLink: MacLinkAddress?

    public init(server: URL, token: String, macLink: MacLinkAddress? = nil) {
        (self.server, self.token, self.macLink) = (server, token, macLink)
    }
}

/// Retry state for a pairing link's two halves (Life, voice server): halves already kept are retained across retries,
/// and a Mac-link code proof that succeeded once is not re-run (Life's sign-in spends the code while keeping the phone).
public struct PairAttemptState: Equatable, Sendable {
    public enum Half: Hashable, Sendable { case life, server }

    public var hasProved: Bool
    public var kept: Set<Half>

    public init(hasProved: Bool = false, kept: Set<Half> = []) {
        self.hasProved = hasProved
        self.kept = kept
    }

    public static func halves(of link: PairLink) -> [Half] {
        [link.life == nil ? nil : .life, link.server == nil ? nil : .server].compactMap(\.self)
    }

    /// Which halves of `available` have not succeeded yet and must run on this attempt.
    public func pending(from available: [Half]) -> [Half] {
        available.filter { !kept.contains($0) }
    }

    /// Whether the Mac-link proof (`life/pair/1`) still needs to run before pairing pending halves.
    public func needsProof(for link: PairLink) -> Bool {
        guard !hasProved, link.life?.macLink != nil || link.server?.macLink != nil, link.life?.code != nil else {
            return false
        }
        return !pending(from: Self.halves(of: link)).isEmpty
    }
}
