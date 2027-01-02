import MacLink
import Foundation
import Synchronization
import Testing

@testable import LifeTransport

// Regression token-read-overflows-concurrency-stack. Report delivery must not call securityd for every request.
private final class FakeKeychain: Sendable {
    let value = Mutex<String?>(nil)
    let loads = Mutex(0)
    let available = Mutex(true)

    func store(_ defaults: UserDefaults) -> LifeToken {
        LifeToken(
            defaults: defaults,
            readKeychain: { [self] _ in
                loads.withLock { $0 += 1 }
                return available.withLock { $0 } ? value.withLock { $0 } : nil
            },
            saveKeychain: { [self] token, _ in
                value.withLock { $0 = token }
                return true
            }, deleteKeychain: { [self] _ in value.withLock { $0 = nil } }, destination: .phone)
    }
}

@Test func theTokenIsReadFromTheKeychainOnceThenKept() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let keychain = FakeKeychain()
    let store = keychain.store(defaults)
    let first = credentials(host: newHost())
    #expect(store.save(first))
    for _ in 0..<50 { #expect(store.load() == first) }
    #expect(keychain.loads.withLock { $0 } == 1)
}

@Test func aMissIsNotKeptSoTheTokenIsFoundAfterTheFirstUnlock() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let keychain = FakeKeychain()
    let first = credentials(host: newHost())
    #expect(keychain.store(defaults).save(first))
    let store = keychain.store(defaults)
    keychain.available.withLock { $0 = false }
    #expect(store.load() == nil)
    keychain.available.withLock { $0 = true }
    #expect(store.load() == first)
    keychain.available.withLock { $0 = false }
    #expect(store.load() == first)
}

@Test func aNewPairingReplacesTheKeptTokenAndForgettingDropsIt() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = FakeKeychain().store(defaults)
    for _ in 0..<2 {
        let next = credentials(host: newHost())
        #expect(store.save(next))
        #expect(store.load() == next)
    }
    store.clear()
    #expect(store.load() == nil)
}

@Test func pairingSurvivesWipedDefaultsOnSamePhoneReinstall() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let keychain = FakeKeychain()
    let first = credentials(host: newHost())
    #expect(keychain.store(defaults).save(first))

    // Deleting and reinstalling on the same phone wipes UserDefaults while the Keychain item survives.
    defaults.removePersistentDomain(forName: suite)
    let reinstalled = keychain.store(defaults)
    #expect(reinstalled.load() == first)
    #expect(defaults.data(forKey: LifeToken.endpointKey) != nil)

    // Explicit forget removes both defaults and Keychain so a later reinstall stays unpaired.
    reinstalled.clear()
    defaults.removePersistentDomain(forName: suite)
    #expect(keychain.store(defaults).load() == nil)
}

@Test func legacyTokensWithoutEmbeddedEndpointBackfillOnLoad() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let keychain = FakeKeychain()
    let first = credentials(host: newHost())
    defaults.set(try JSONEncoder().encode(first.endpoint), forKey: LifeToken.endpointKey)
    let legacyData = try JSONEncoder().encode(first.tokens)
    let legacyTokens = try #require(String(bytes: legacyData, encoding: .utf8))
    keychain.value.withLock { $0 = legacyTokens }

    let upgraded = keychain.store(defaults)
    #expect(upgraded.load() == first)

    // After the one-time backfill, wiping UserDefaults still recovers the pairing.
    defaults.removePersistentDomain(forName: suite)
    #expect(keychain.store(defaults).load() == first)
}
