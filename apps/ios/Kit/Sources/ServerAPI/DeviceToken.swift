import Foundation
import MacLink

/// The server this phone is paired with and its bearer token: the token in the Keychain (this device only, readable
/// after first unlock so background processing can use it, never logged), the server in the app's defaults. A pairing
/// link (`Pairing`, a QR code on the server's Mac) sets both.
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
    private let kept = KeptToken()

    public init(defaults: UserDefaults, keychain: Keychain) {
        self.defaults = defaults
        self.keychain = keychain
    }

    /// The app's: its own defaults and its Keychain.
    public static let app = DeviceToken(defaults: .standard, keychain: .app)

    /// The paired server: one only with a token beside it.
    public var paired: URL? {
        read() == nil ? nil : defaults.url(forKey: Self.serverKey)
    }

    public var macLink: MacLinkAddress? {
        defaults.stringArray(forKey: Self.macLinkKey).flatMap {
            $0.count == 2 ? MacLinkAddress(mac: $0[0], relay: $0[1]) : nil
        }
    }

    /// Snapshot of the currently paired Voice server, bearer token, and optional Mac link.
    public var pinned: ServerClient.PinnedPairing? {
        guard let server = paired, let token = read() else { return nil }
        return ServerClient.PinnedPairing(server: server, token: token, macLink: macLink)
    }

    /// Last server identity survives Forget so reconnecting preserves its upload state.
    public var lastServerID: String? { pinned?.serverID ?? defaults.string(forKey: Self.lastServerIDKey) }

    /// Keeps a pairing: the token, then the server and its Mac link. Returns whether the Keychain took the token.
    public func pair(_ pairing: Pairing) -> Bool {
        guard save(pairing.token) else { return false }
        defaults.set(pairing.macLink.map { [$0.mac, $0.relay] }, forKey: Self.macLinkKey)
        defaults.set(pairing.server, forKey: Self.serverKey)
        return true
    }

    /// Removes credentials only; recordings and their upload cursors stay on the phone.
    public func clear() {
        if let serverID = pinned?.serverID { defaults.set(serverID, forKey: Self.lastServerIDKey) }
        keychain.delete(Self.account)
        kept.forget()
        defaults.removeObject(forKey: Self.serverKey)
        defaults.removeObject(forKey: Self.macLinkKey)
    }

    /// The token, from memory once the Keychain gave it (`KeptToken`).
    public func read() -> String? { kept.read { keychain.read(Self.account) } }

    @discardableResult
    public func save(_ token: String) -> Bool {
        guard keychain.save(token, account: Self.account) else { return false }
        kept.keep(token)
        return true
    }

    #if DEBUG
        /// Development only: launch with `VOICE_DEVICE_TOKEN` and `VOICE_SERVER_URL` in the environment (for
        /// example `SIMCTL_CHILD_VOICE_DEVICE_TOKEN=… xcrun simctl launch …`) to pair with that server, http too.
        /// Never in release builds.
        public func importFromEnvironment() {
            let environment = ProcessInfo.processInfo.environment
            guard let token = environment["VOICE_DEVICE_TOKEN"], !token.isEmpty,
                let server = environment["VOICE_SERVER_URL"].flatMap(URL.init(string:)),
                token != read() || server != paired, save(token)
            else { return }
            defaults.set(server, forKey: Self.serverKey)
        }
    #endif
}
