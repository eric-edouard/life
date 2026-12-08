import Foundation
import MacLink

/// Where this phone keeps its pairing with Life: the endpoint (not secret) in the app group's defaults, the tokens in
/// the Keychain, both readable by the notification extension. The tokens are one item, so a refresh replaces both of
/// them at once.
public struct LifeToken: TokenStore {
    /// Never renamed: a phone's pairing is stored under them.
    static let endpointKey = "lifeEndpoint"
    static let account = "life-tokens"

    /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
    private nonisolated(unsafe) let defaults: UserDefaults
    private let keychain: Keychain

    /// `defaults`: the app group's, which the notification extension reads too.
    public init(defaults: UserDefaults, keychain: Keychain = .app) {
        self.defaults = defaults
        self.keychain = keychain
    }

    public func load() -> LifeCredentials? {
        guard let data = defaults.data(forKey: Self.endpointKey),
            let endpoint = try? JSONDecoder().decode(LifeEndpoint.self, from: data),
            let held = keychain.read(Self.account),
            let tokens = try? JSONDecoder().decode(LifeTokens.self, from: Data(held.utf8))
        else { return nil }
        return LifeCredentials(endpoint: endpoint, tokens: tokens)
    }

    public func save(_ credentials: LifeCredentials) {
        guard let endpoint = try? JSONEncoder().encode(credentials.endpoint),
            let tokens = try? JSONEncoder().encode(credentials.tokens)
        else { return }
        // The tokens first: an endpoint without them reads as not paired.
        keychain.save(String(decoding: tokens, as: UTF8.self), account: Self.account)
        defaults.set(endpoint, forKey: Self.endpointKey)
    }

    public func clear() {
        keychain.delete(Self.account)
        defaults.removeObject(forKey: Self.endpointKey)
    }
}
