@testable import LifeTransport
import Foundation
import Testing

@testable import MacLink
@testable import ServerAPI

// Regression case: credential-keys-unchanged. A paired phone keeps its pairings across an update only while every
// stored name stays the same: the Keychain's service and accounts, and the defaults' keys. The Keychain itself is not
// written here (a test must never touch his login Keychain); its names are pinned instead.

@Test func theKeychainServiceAndAccountsKeepTheirNames() {
    #expect(Keychain(appID: "com.example.life").service == "com.example.life.server")
    #expect(DeviceToken.account == "device-token")
    #expect(LifeToken.account == "life-tokens")
    #expect(MacLinkSecret.account == "mac-link-secret")
}

@Test func theDefaultsKeysKeepTheirNames() throws {
    #expect(DeviceToken.serverKey == "pairedServer")
    #expect(DeviceToken.macLinkKey == "pairedServerMacLink")
    #expect(LifeToken.endpointKey == "lifeEndpoint")
    // A Mac link stored under the old literal key reads back through the moved code.
    let suite = "credential-keys-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let mac = String(repeating: "a1", count: 32)
    defaults.set([mac, "https://relay.example./"], forKey: "pairedServerMacLink")
    let token = DeviceToken(defaults: defaults, keychain: Keychain(appID: "com.example.life"))
    #expect(token.macLink == MacLinkAddress(mac: mac, relay: "https://relay.example./"))
}

@Test func forgettingVoiceCredentialsKeepsRecordingState() throws {
    let suite = "forget-voice-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(URL(string: "https://voice.example.test"), forKey: DeviceToken.serverKey)
    defaults.set(["mac", "https://relay.example.test"], forKey: DeviceToken.macLinkKey)
    defaults.set(42, forKey: "recordingCursor")
    // No token is written to the Keychain. Clear removes a nonexistent item in this test-only service.
    let token = DeviceToken(defaults: defaults, keychain: Keychain(appID: "com.example.\(UUID().uuidString)"))
    defaults.set("same-server", forKey: DeviceToken.lastServerIDKey)
    token.clear()
    #expect(defaults.object(forKey: DeviceToken.serverKey) == nil)
    #expect(token.macLink == nil && token.paired == nil)
    #expect(token.lastServerID == "https://voice.example.test")
    #expect(defaults.integer(forKey: "recordingCursor") == 42)
}
