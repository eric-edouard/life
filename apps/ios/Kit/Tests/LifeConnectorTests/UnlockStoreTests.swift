import CryptoKit
import Foundation
import LifeTransport
import LifeWire
import MacLink
import Security
import Synchronization
import Testing
import Wire

@testable import LifeActions
@testable import LifeNavigation

private let link = "linkofthepairedcomputer0000000000"

/// A keychain that holds what is added until it is deleted.
private final class Keychain: SavedLoginItems, Sendable {
    private let held = Mutex<[String: Data]>([:])
    private let addStatus: OSStatus

    init(addStatus: OSStatus = errSecSuccess) { self.addStatus = addStatus }

    var password: String? { held.withLock { $0[link].flatMap { String(bytes: $0, encoding: .utf8) } } }

    func add(_ item: [String: Any]) -> OSStatus {
        guard addStatus == errSecSuccess, let account = item[kSecAttrAccount as String] as? String,
            let data = item[kSecValueData as String] as? Data
        else { return addStatus }
        held.withLock { $0[account] = data }
        return errSecSuccess
    }
    func update(_: [String: Any], with _: [String: Any]) -> OSStatus { errSecUnimplemented }
    func delete(_ query: [String: Any]) -> OSStatus {
        let account = query[kSecAttrAccount as String] as? String
        held.withLock { rows in _ = account.map { rows.removeValue(forKey: $0) } }
        return errSecSuccess
    }
    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        held.withLock { rows in
            if let account = query[kSecAttrAccount as String] as? String {
                return rows[account].map { (errSecSuccess, $0 as NSData) } ?? (errSecItemNotFound, nil)
            }
            let list = rows.keys.map { [kSecAttrAccount as String: $0] }
            return list.isEmpty ? (errSecItemNotFound, nil) : (errSecSuccess, list as NSArray)
        }
    }
}

private func view(isOn: Bool = true, isLocked: Bool? = true) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn),"isChanged":true,"isUnavailable":false}"#
    let host = #"{"hasRule":false,"isLocked":\#(isLocked.map(String.init) ?? "null")}"#
    return try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(row)],"macSteps":[],"hostUnlock":\#(host)}"#.utf8)
    )
}

@MainActor private func phone(_ items: Keychain, look: UnlockStore.Look = .passed) -> (UnlockStore, MacPassword) {
    let passwords = MacPassword(items: items, hasBiometry: { true }, authenticate: { _ in true })
    let store = UnlockStore(
        passwords: passwords, device: UnlockStore.Device(hasFaceID: { true }, look: { _ in look }),
        defaults: UserDefaults(suiteName: UUID().uuidString) ?? .standard,
        unlockedFor: .milliseconds(20), busyFor: .milliseconds(20))
    store.paired(link)
    return (store, passwords)
}

/// One try that the computer answers `outcome`.
@MainActor private func unlock(_ store: UnlockStore, _ outcome: String, why: String? = nil) async {
    let life = FakeLife()
    let key = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
    life.unlockStart = UnlockStartAnswer(status: "ready", key: key)
    life.unlockFinish = UnlockFinishAnswer(outcome: outcome, why: why)
    _ = await store.run(api: life, isOutOfReach: false, state: .ready(isUntried: true, isOpen: false))
}

/// The switch landing on is read while he is still looking at Face ID's close: it still says off.
@MainActor @Test func aReadSayingOffMidSaveKeepsThePassword() async throws {
    let items = Keychain()
    let (store, _) = phone(items)
    let off = try view(isOn: false)
    #expect(
        await store.save("made-up") {
            store.read(off); return nil
        } == .kept)
    #expect(items.password == "made-up" && store.memory.hasPassword)
    // The same read once it is kept is the switch off.
    store.read(off)
    #expect(items.password == nil && !store.memory.hasPassword)
}

@MainActor @Test func nothingIsKeptOrSaidKeptWhenTheSwitchOrTheKeychainRefuses() async {
    let items = Keychain()
    let (store, _) = phone(items)
    #expect(
        await store.save("made-up") { "Your computer is out of reach" } == .refused("Your computer is out of reach"))
    #expect(items.password == nil && !store.memory.hasPassword)
    let (refusing, _) = phone(Keychain(addStatus: errSecNotAvailable))
    #expect(await refusing.save("made-up") { nil } == .notKept)
    #expect(!refusing.memory.hasPassword)
    let lockedItems = Keychain()
    let (locked, _) = phone(lockedItems, look: .locked)
    var turnedOn = false
    #expect(
        await locked.save("made-up") {
            turnedOn = true
            return nil
        } == .faceLocked)
    #expect(!turnedOn && lockedItems.password == nil && !locked.memory.hasPassword)
}

@MainActor @Test func theRedCardGoesOnlyOnAReadThatSaysOpen() async throws {
    let items = Keychain()
    let (store, _) = phone(items)
    _ = await store.save("made-up") { nil }
    await unlock(store, "not-cleared")
    #expect(store.memory.isLeftTyped && store.trouble == .leftTyped)
    for isLocked in [nil, true] {
        store.read(try view(isLocked: isLocked))
        #expect(store.memory.isLeftTyped && store.trouble == .leftTyped)
    }
    store.read(try view(isLocked: false))
    #expect(!store.memory.isLeftTyped && store.trouble == nil)
}

@MainActor @Test func aCountedFailureThatCouldNotBeClearedForgetsThePasswordAndKeepsTheCard() async {
    let items = Keychain()
    let (store, _) = phone(items)
    _ = await store.save("made-up") { nil }
    await unlock(store, "not-cleared", why: "wrong")
    #expect(items.password == nil && !store.memory.hasPassword)
    #expect(store.memory.isLeftTyped && store.trouble == .leftTyped)
}

/// The one password is the Vault's too: after "Turn off" its Run once asks for it again and works.
@MainActor @Test func afterTurnOffTheVaultAsksForThePasswordAgain() async {
    let items = Keychain()
    let (store, passwords) = phone(items)
    _ = await store.save("made-up") { nil }
    #expect(passwords.isKept(for: link))
    store.forget()
    #expect(!passwords.isKept(for: link) && items.password == nil)
    var sent: [String] = []
    func approve(_ typed: String?) async -> MacPassword.Approval {
        await passwords.approve(typed: typed, link: link, reason: "Run") {
            sent.append($0)
            return .accepted
        }
    }
    #expect(await approve(nil) == .notSent && sent.isEmpty)
    #expect(await approve("made-up-again") == .sent(.accepted))
    #expect(items.password == "made-up-again")
}

@MainActor private func settled(_ store: UnlockStore) async throws {
    for _ in 0..<200 where store.phase != .idle { try await Task.sleep(for: .milliseconds(10)) }
}

@MainActor @Test func aBusyComputerCanBeTriedAgainAndKeepsTheRedCard() async throws {
    let items = Keychain()
    let (store, _) = phone(items)
    _ = await store.save("made-up") { nil }
    await unlock(store, "not-cleared")
    let life = FakeLife()
    let ready = UnlockState.ready(isUntried: true, isOpen: false)
    life.unlockStart = UnlockStartAnswer(status: "refused", why: "busy")
    _ = await store.run(api: life, isOutOfReach: false, state: ready)
    #expect(store.phase == .sending(isSlow: true))
    try await settled(store)
    #expect(store.phase == .idle && store.memory.isLeftTyped && life.sealedUnlocks.isEmpty)
    let key = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation.base64EncodedString()
    life.unlockStart = UnlockStartAnswer(status: "ready", key: key)
    life.unlockFinish = UnlockFinishAnswer(outcome: "unlocked")
    #expect(await store.run(api: life, isOutOfReach: false, state: ready) == .unlocked)
    #expect(life.sealedUnlocks.count == 1 && !store.memory.isLeftTyped && store.phase == .unlocked)
    // "Unlocked" ends by itself, whichever page is up.
    try await settled(store)
    #expect(store.phase == .idle)
}
