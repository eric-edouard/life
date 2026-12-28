import Wire
import Foundation
import MacLink
import Synchronization

/// Where this phone keeps its pairing with Life: the endpoint (not secret) in the app group's defaults, the tokens in
/// the Keychain, both readable by the notification extension. The tokens are one item, so a refresh replaces both of
/// them at once.
public final class LifeToken: TokenStore {
    /// Never renamed: a phone's pairing is stored under them.
    static let endpointKey = "lifeEndpoint"
    static let account = "life-tokens"

    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let readKeychain: @Sendable (String) -> String?
    private let saveKeychain: @Sendable (String, String) -> Bool
    private let deleteKeychain: @Sendable (String) -> Void
    private let onClear: @Sendable () -> Void
    private let cached = Mutex<LifeCredentials?>(nil)

    /// `defaults`: the app group's, which the notification extension reads too.
    public convenience init(
        defaults: UserDefaults, keychain: Keychain = .app, destination: PairLink.Destination = .phone
    ) {
        self.init(
            defaults: defaults,
            readKeychain: { keychain.read($0) },
            saveKeychain: { keychain.save($0, account: $1) },
            deleteKeychain: { keychain.delete($0) },
            onClear: { if destination == .mac { MacLinkSecret.forgetDesktopIdentity() } }
        )
    }

    internal init(
        defaults: UserDefaults,
        readKeychain: @escaping @Sendable (String) -> String?,
        saveKeychain: @escaping @Sendable (String, String) -> Bool,
        deleteKeychain: @escaping @Sendable (String) -> Void, onClear: @escaping @Sendable () -> Void = {}
    ) {
        self.defaults = defaults
        self.readKeychain = readKeychain
        self.saveKeychain = saveKeychain
        self.deleteKeychain = deleteKeychain
        self.onClear = onClear
    }

    public func load() -> LifeCredentials? {
        cached.withLock { cached in
            guard let data = defaults.data(forKey: Self.endpointKey),
                let endpoint = try? JSONDecoder.json().decode(LifeEndpoint.self, from: data)
            else { cached = nil; return nil }
            if let cached, cached.endpoint == endpoint { return cached }
            cached = nil
            guard let held = readKeychain(Self.account),
                let tokens = try? JSONDecoder.json().decode(LifeTokens.self, from: Data(held.utf8))
            else { return nil }
            let credentials = LifeCredentials(endpoint: endpoint, tokens: tokens)
            cached = credentials
            return credentials
        }
    }

    public func reload() -> LifeCredentials? {
        cached.withLock { $0 = nil }
        return load()
    }

    public func save(_ credentials: LifeCredentials) -> Bool {
        guard let endpoint = try? JSONEncoder().encode(credentials.endpoint),
            let tokens = try? JSONEncoder().encode(credentials.tokens)
        else { return false }
        // The tokens first: a Keychain write failure leaves the previous pairing intact.
        guard saveKeychain(String(decoding: tokens, as: UTF8.self), Self.account) else { return false }
        defaults.set(endpoint, forKey: Self.endpointKey)
        cached.withLock { $0 = nil }
        return true
    }

    public func clear() {
        if defaults.data(forKey: Self.endpointKey) != nil { onClear() }
        deleteKeychain(Self.account)
        defaults.removeObject(forKey: Self.endpointKey)
        cached.withLock { $0 = nil }
    }
}
