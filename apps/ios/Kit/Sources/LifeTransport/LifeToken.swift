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
    private let keychain: Keychain
    private let cached = Mutex<LifeCredentials?>(nil)

    /// `defaults`: the app group's, which the notification extension reads too.
    public init(defaults: UserDefaults, keychain: Keychain = .app) {
        self.defaults = defaults
        self.keychain = keychain
    }

    public func load() -> LifeCredentials? {
        cached.withLock { cached in
            guard let data = defaults.data(forKey: Self.endpointKey),
                let endpoint = try? JSONDecoder.json().decode(LifeEndpoint.self, from: data)
            else { cached = nil; return nil }
            if let cached, cached.endpoint == endpoint { return cached }
            cached = nil
            guard let held = keychain.read(Self.account),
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

    public func save(_ credentials: LifeCredentials) {
        guard let endpoint = try? JSONEncoder().encode(credentials.endpoint),
            let tokens = try? JSONEncoder().encode(credentials.tokens)
        else { return }
        // The tokens first: an endpoint without them reads as not paired.
        keychain.save(String(decoding: tokens, as: UTF8.self), account: Self.account)
        defaults.set(endpoint, forKey: Self.endpointKey)
        cached.withLock { $0 = nil }
    }

    public func clear() {
        keychain.delete(Self.account)
        defaults.removeObject(forKey: Self.endpointKey)
        cached.withLock { $0 = nil }
    }
}
