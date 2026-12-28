import Foundation
import MacLink

/// The existing voice address pins pending recordings to their computer. Life owns authentication.
public struct DeviceToken: Sendable {
    /// Never renamed: a phone's pairing is stored under them.
    static let serverKey = "pairedServer"
    static let lastServerIDKey = "lastPairedVoiceServerID"
    /// The Mac link the server is reached over (`mac`, `relay`), beside it; absent: directly.
    static let macLinkKey = "pairedServerMacLink"
    static let account = "device-token"

    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let keychain: Keychain

    public init(defaults: UserDefaults, keychain: Keychain) {
        self.defaults = defaults
        self.keychain = keychain
    }

    /// The app's: its own defaults and its Keychain.
    public static let app = DeviceToken(defaults: .standard, keychain: .app)

    /// The paired server: the address alone grants no access.
    public var paired: URL? {
        defaults.url(forKey: Self.serverKey)
    }

    public var macLink: MacLinkAddress? {
        defaults.stringArray(forKey: Self.macLinkKey).flatMap {
            $0.count == 2 ? MacLinkAddress(mac: $0[0], relay: $0[1]) : nil
        }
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
        defaults.set(pairing.macLink.map { [$0.mac, $0.relay] }, forKey: Self.macLinkKey)
        defaults.set(pairing.server, forKey: Self.serverKey)
        return true
    }

    /// Removes credentials only; recordings and their upload cursors stay on the phone.
    public func clear() {
        if let serverID = pinned?.serverID { defaults.set(serverID, forKey: Self.lastServerIDKey) }
        keychain.delete(Self.account)
        defaults.removeObject(forKey: Self.serverKey)
        defaults.removeObject(forKey: Self.macLinkKey)
    }

    /// The upload identity is URL and link only, so no queue keys change.
    public func retireCredential() { keychain.delete(Self.account) }
}
