import Wire
import Foundation
import MacLink
import Synchronization

/// Where this phone keeps its pairing with Life: the endpoint (not secret) in the app group's defaults and mirrored
/// beside the tokens in the Keychain (`ThisDeviceOnly`), both readable by the notification extension. Keeping the
/// endpoint inside the Keychain item lets a same-phone delete and reinstall recover the still-valid pairing without
/// re-scanning a QR code.
public final class LifeToken: TokenStore {
    /// Never renamed: a phone's pairing is stored under them.
    static let endpointKey = "lifeEndpoint"
    private static let revokedKey = "macPairingWasRevoked"
    static let account = "life-tokens"

    /// What the Keychain item holds: backward-compatible with earlier JSON holding tokens alone, plus the mirrored
    /// endpoint for same-phone reinstall recovery.
    private struct StoredTokens: Codable {
        let access: String
        let refresh: String
        let expiresAt: Date
        let endpoint: LifeEndpoint?

        init(_ credentials: LifeCredentials) {
            access = credentials.tokens.access
            refresh = credentials.tokens.refresh
            expiresAt = credentials.tokens.expiresAt
            endpoint = credentials.endpoint
        }

        var tokens: LifeTokens { LifeTokens(access: access, refresh: refresh, expiresAt: expiresAt) }
    }

    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let readKeychain: @Sendable (String) -> String?
    private let saveKeychain: @Sendable (String, String) -> Bool
    private let deleteKeychain: @Sendable (String) -> Void
    private let destination: PairLink.Destination
    private let cached = Mutex<LifeCredentials?>(nil)

    /// `defaults`: the app group's, which the notification extension reads too.
    public convenience init(
        defaults: UserDefaults, keychain: Keychain = .app, destination: PairLink.Destination
    ) {
        self.init(
            defaults: defaults,
            readKeychain: { keychain.read($0) },
            saveKeychain: { keychain.save($0, account: $1) },
            deleteKeychain: { keychain.delete($0) },
            destination: destination
        )
    }

    internal init(
        defaults: UserDefaults,
        readKeychain: @escaping @Sendable (String) -> String?,
        saveKeychain: @escaping @Sendable (String, String) -> Bool,
        deleteKeychain: @escaping @Sendable (String) -> Void,
        destination: PairLink.Destination
    ) {
        self.defaults = defaults
        self.readKeychain = readKeychain
        self.saveKeychain = saveKeychain
        self.deleteKeychain = deleteKeychain
        self.destination = destination
    }

    var wasRevoked: Bool { defaults.bool(forKey: Self.revokedKey) }

    private var canPairAtLaunch: Bool {
        destination == .mac && !wasRevoked
            && defaults.data(forKey: Self.endpointKey) == nil
            && load() == nil
    }

    /// Never replace an endpoint, even if its Keychain is temporarily unreadable.
    public func pairLocalMacIfFresh(
        isolation: isolated (any Actor)? = #isolation,
        readLink: () async -> URL?, pair: (URL) async -> Void
    ) async {
        guard canPairAtLaunch, let url = await readLink(), !Task.isCancelled, canPairAtLaunch else { return }
        await pair(url)
    }

    public func load() -> LifeCredentials? {
        cached.withLock { cached in
            let defaultsEndpoint = decode(LifeEndpoint.self, from: defaults.data(forKey: Self.endpointKey))
            if let defaultsEndpoint, let cached, cached.endpoint == defaultsEndpoint { return cached }
            cached = nil
            if defaultsEndpoint == nil, destination == .mac, wasRevoked { return nil }
            guard let held = readKeychain(Self.account),
                let stored = decode(StoredTokens.self, from: Data(held.utf8))
            else { return nil }
            let endpoint: LifeEndpoint
            if let defaultsEndpoint {
                endpoint = defaultsEndpoint
                if stored.endpoint != defaultsEndpoint,
                    let backfilled = encodeString(
                        StoredTokens(LifeCredentials(endpoint: defaultsEndpoint, tokens: stored.tokens)))
                {
                    _ = saveKeychain(backfilled, Self.account)
                }
            } else if let recovered = stored.endpoint {
                endpoint = recovered
                if let encoded = encodeData(recovered) {
                    defaults.set(encoded, forKey: Self.endpointKey)
                }
            } else {
                return nil
            }
            let credentials = LifeCredentials(endpoint: endpoint, tokens: stored.tokens)
            cached = credentials
            return credentials
        }
    }

    public func reload() -> LifeCredentials? {
        cached.withLock { $0 = nil }
        return load()
    }

    public func save(_ credentials: LifeCredentials) -> Bool {
        guard let endpoint = encodeData(credentials.endpoint),
            let stored = encodeString(StoredTokens(credentials))
        else { return false }
        // The Keychain item first: a Keychain write failure leaves the previous pairing intact.
        guard saveKeychain(stored, Self.account) else { return false }
        defaults.set(endpoint, forKey: Self.endpointKey)
        if destination == .mac { defaults.removeObject(forKey: Self.revokedKey) }
        cached.withLock { $0 = nil }
        return true
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data?) -> T? {
        guard let data else { return nil }
        do { return try JSONDecoder.json().decode(type, from: data) } catch { return nil }
    }

    private func encodeData<T: Encodable>(_ value: T) -> Data? {
        do { return try JSONEncoder().encode(value) } catch { return nil }
    }

    private func encodeString<T: Encodable>(_ value: T) -> String? {
        guard let data = encodeData(value) else { return nil }
        return String(bytes: data, encoding: .utf8)
    }

    public func clear() {
        let endpoint = load()?.endpoint
        if destination == .phone, let endpoint { ActivityEnrollment.device.forget(endpoint) }
        if destination == .mac, defaults.data(forKey: Self.endpointKey) != nil || endpoint != nil {
            defaults.set(true, forKey: Self.revokedKey)
            MacLinkSecret.forgetDesktopIdentity(delete: deleteKeychain)
        }
        deleteKeychain(Self.account)
        defaults.removeObject(forKey: Self.endpointKey)
        cached.withLock { $0 = nil }
    }
}
