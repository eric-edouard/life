import Foundation
import MacLink

/// The existing voice address pins pending recordings to their computer. Life owns authentication.
/// Mirrored in the device-only Keychain so a same-phone reinstall keeps the voice pairing alongside `LifeToken`.
public struct DeviceToken: Sendable {
    /// Never renamed: a phone's pairing is stored under them.
    static let serverKey = "pairedServer"
    static let lastServerIDKey = "lastPairedVoiceServerID"
    /// The Mac link the server is reached over (`mac`, `relay`), beside it; absent: directly.
    static let macLinkKey = "pairedServerMacLink"
    static let account = "device-token"
    static let pairingAccount = "voice-pairing"

    private struct StoredPairing {
        let server: URL
        let macLink: MacLinkAddress?

        var encoded: String {
            macLink.map { "\(server.absoluteString)\n\($0.mac)\n\($0.relay)" } ?? server.absoluteString
        }

        static func parse(_ raw: String) -> Self? {
            let lines = raw.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            guard let first = lines.first, let server = URL(string: first) else { return nil }
            if lines.count == 1 { return Self(server: server, macLink: nil) }
            guard lines.count == 3, let macLink = MacLinkAddress(mac: lines[1], relay: lines[2]) else { return nil }
            return Self(server: server, macLink: macLink)
        }
    }

    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let readKeychain: @Sendable (String) -> String?
    private let saveKeychain: @Sendable (String, String) -> Bool
    private let deleteKeychain: @Sendable (String) -> Void

    public init(defaults: UserDefaults, keychain: Keychain) {
        self.init(
            defaults: defaults,
            readKeychain: { keychain.read($0) },
            saveKeychain: { keychain.save($0, account: $1) },
            deleteKeychain: { keychain.delete($0) }
        )
    }

    internal init(
        defaults: UserDefaults,
        readKeychain: @escaping @Sendable (String) -> String?,
        saveKeychain: @escaping @Sendable (String, String) -> Bool,
        deleteKeychain: @escaping @Sendable (String) -> Void
    ) {
        self.defaults = defaults
        self.readKeychain = readKeychain
        self.saveKeychain = saveKeychain
        self.deleteKeychain = deleteKeychain
    }

    /// The app's: its own defaults and its Keychain.
    public static let app = DeviceToken(defaults: .standard, keychain: .app)

    /// The paired server: the address alone grants no access.
    public var paired: URL? {
        if let server = defaults.url(forKey: Self.serverKey) { return server }
        return restoreFromKeychain()?.server
    }

    public var macLink: MacLinkAddress? {
        if let parts = defaults.stringArray(forKey: Self.macLinkKey) {
            return parts.count == 2 ? MacLinkAddress(mac: parts[0], relay: parts[1]) : nil
        }
        if defaults.url(forKey: Self.serverKey) != nil { return nil }
        return restoreFromKeychain()?.macLink
    }

    /// Snapshot of the currently paired Voice server, and optional Mac link.
    public var pinned: ServerClient.PinnedPairing? {
        guard let server = paired else { return nil }
        return ServerClient.PinnedPairing(server: server, macLink: macLink)
    }

    /// Last server identity survives Forget so reconnecting preserves its upload state.
    public var lastServerID: String? { pinned?.serverID ?? defaults.string(forKey: Self.lastServerIDKey) }

    /// Keep the address only after a successful authenticated probe.
    public func pair(_ pairing: Pairing) -> Bool {
        retireCredential()
        writeMirror(server: pairing.server, macLink: pairing.macLink)
        defaults.set(pairing.macLink.map { [$0.mac, $0.relay] }, forKey: Self.macLinkKey)
        defaults.set(pairing.server, forKey: Self.serverKey)
        return true
    }

    /// Backfills the device-only Keychain mirror for an already-paired phone upgrading from a defaults-only build.
    public func mirrorIfNeeded() {
        guard let server = defaults.url(forKey: Self.serverKey), readKeychain(Self.pairingAccount) == nil else {
            return
        }
        let link = defaults.stringArray(forKey: Self.macLinkKey).flatMap {
            $0.count == 2 ? MacLinkAddress(mac: $0[0], relay: $0[1]) : nil
        }
        writeMirror(server: server, macLink: link)
    }

    /// Removes credentials only; recordings and their upload cursors stay on the phone.
    public func clear() {
        if let serverID = pinned?.serverID { defaults.set(serverID, forKey: Self.lastServerIDKey) }
        deleteKeychain(Self.account)
        deleteKeychain(Self.pairingAccount)
        defaults.removeObject(forKey: Self.serverKey)
        defaults.removeObject(forKey: Self.macLinkKey)
    }

    /// The upload identity is URL and link only, so no queue keys change.
    public func retireCredential() { deleteKeychain(Self.account) }

    private func writeMirror(server: URL, macLink: MacLinkAddress?) {
        _ = saveKeychain(StoredPairing(server: server, macLink: macLink).encoded, Self.pairingAccount)
    }

    private func restoreFromKeychain() -> StoredPairing? {
        guard let text = readKeychain(Self.pairingAccount),
            let stored = StoredPairing.parse(text)
        else { return nil }
        defaults.set(stored.macLink.map { [$0.mac, $0.relay] }, forKey: Self.macLinkKey)
        defaults.set(stored.server, forKey: Self.serverKey)
        return stored
    }
}
