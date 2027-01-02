import CryptoKit
import Foundation
import LifeThreadState
import LifeTransport
import LifeWire
import MacLink
import Observation
import Security
import Synchronization
import Testing
import Wire
import os

@testable import LifeActions
@testable import LifeNavigation

private let link = "linkofthepairedcomputer0000000000"

/// A keychain that holds what is added until it is deleted.
private final class Keychain: SavedLoginItems, Sendable {
    private let held = Mutex<[String: Data]>([:])
    let blocksDeletion = Mutex(false)
    let blocksMetadata = Mutex(false)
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
        if blocksDeletion.withLock({ $0 }) { return errSecInteractionNotAllowed }
        guard let account else {
            held.withLock { $0.removeAll() }
            return errSecSuccess
        }
        return held.withLock { $0.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess }
    }
    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        held.withLock { rows in
            if let account = query[kSecAttrAccount as String] as? String {
                return rows[account].map { (errSecSuccess, $0 as NSData) } ?? (errSecItemNotFound, nil)
            }
            if blocksMetadata.withLock({ $0 }) { return (errSecInteractionNotAllowed, nil) }
            let list = rows.keys.map { [kSecAttrAccount as String: $0] }
            return list.isEmpty ? (errSecItemNotFound, nil) : (errSecSuccess, list as NSArray)
        }
    }
}

private func view(isOn: Bool = true, isLocked: Bool? = true) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn),"isChanged":true,"isUnavailable":false}"#
    let host = #"{"isLocked":\#(isLocked.map(String.init) ?? "null")}"#
    return try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(row)],"macSteps":[],"hostUnlock":\#(host)}"#.utf8)
    )
}

@MainActor private func phone(
    _ items: Keychain, look: UnlockStore.Look = .passed,
    feel: @escaping @MainActor @Sendable (Bool) -> Void = { _ in /* none here */ }
) -> (UnlockStore, MacPassword) {
    let passwords = MacPassword(items: items, hasBiometry: { true }, authenticate: { _ in true })
    let store = UnlockStore(
        passwords: passwords, device: UnlockStore.Device(hasBiometry: { true }, look: { _ in look }, feel: feel),
        defaults: UserDefaults(suiteName: UUID().uuidString) ?? .standard,
        unlockedFor: .milliseconds(20), busyFor: .milliseconds(20))
    store.paired(link)
    return (store, passwords)
}

@MainActor @Test func drawingUnlockUsesOnlyMetadataAndActionsStillCheckTheKeychain() async throws {
    let items = Keychain()
    let (store, passwords) = phone(items)
    let on = try view(isOn: true)
    #expect(await store.save("made-up") { nil } == .kept)
    #expect(await passwords.readPresence(for: link) == true)
    items.blocksMetadata.withLock { $0 = true }
    #expect(await passwords.readPresence(for: link) == nil)
    items.blocksMetadata.withLock { $0 = false }
    passwords.forget(link)
    let unavailable = PhoneBiometry(type: .none, canEvaluate: false, error: nil)
    #expect(store.displayState(on, biometry: unavailable, isMissing: false).isReady)
    #expect(!store.state(on).isReady)
    #expect(!store.displayState(on, biometry: unavailable, isMissing: true).isReady)
    #expect(await store.save("replacement") { nil } == .kept)
    let isMissing = await passwords.readPresence(for: link) == false
    #expect(store.displayState(on, biometry: unavailable, isMissing: isMissing).isReady)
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
        } == .biometryLocked)
    #expect(!turnedOn && lockedItems.password == nil && !locked.memory.hasPassword)
}

@MainActor @Test func survivingKeychainPasswordRestoresUnlockAfterSamePhoneReinstall() async throws {
    let items = Keychain()
    let (original, _) = phone(items)
    let on = try view(isOn: true)
    #expect(await original.save("made-up") { nil } == .kept)
    #expect(items.password == "made-up")

    // Reinstalling on the same phone wipes UserDefaults while the Face ID-guarded Keychain item survives.
    let (reinstalled, _) = phone(items)
    #expect(!reinstalled.memory.hasPassword)
    reinstalled.read(on)
    #expect(reinstalled.memory.hasPassword)
    #expect(reinstalled.state(on).isReady)

    // Explicit forget removes the Keychain item, so a later read never resurrects it.
    #expect(reinstalled.forget(for: link))
    reinstalled.read(on)
    #expect(!reinstalled.memory.hasPassword)
    #expect(!reinstalled.state(on).isReady)
}

@MainActor @Test func runOncePasswordSurvivesWhenUnlockSwitchIsOff() async throws {
    let items = Keychain()
    let (_, passwords) = phone(items)
    #expect(passwords.keep("made-up", for: link))
    let (store, _) = phone(items)
    store.read(try view(isOn: false))
    #expect(!store.memory.hasPassword)
    #expect(items.password == "made-up")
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

/// Regression: See my computer kept offering Unlock to a computer that was open already, because its answer read as a
/// failure. Nothing is typed; UnlockStore reports `.alreadyOpen`, and an unlock card settles locally as `.recorded`
/// without forging `ownerVerified`.
@MainActor @Test func aComputerOpenAlreadyIsNoFailureAndNoUnlock() async {
    var felt: [Bool] = []
    let (store, _) = phone(Keychain(), feel: { felt.append($0) })
    _ = await store.save("made-up") { nil }
    let life = FakeLife()
    life.unlockStart = UnlockStartAnswer(status: "refused", why: "not-locked")
    let ready = UnlockState.ready(isUntried: false, isOpen: false)
    #expect(await store.run(api: life, isOutOfReach: false, state: ready) == .alreadyOpen)
    #expect(felt == [true])
    #expect(life.sealedUnlocks.isEmpty && store.phase == .idle)
    let settled = ActionState<ActionProof>.succeeded(.recorded, steps: [])
    #expect(settled.isConfirmed(isSend: false))
    #expect(ThreadRequests.settles(by: AnswerRequest(ref: "dec_unlock", options: ["unlock"]), as: settled))
    life.unlockStart = UnlockStartAnswer(status: "refused", why: "no-field")
    #expect(await store.run(api: life, isOutOfReach: false, state: ready) == .failed(UnlockTrouble.noField.title))
    #expect(felt == [true, false])
}

/// Regression: a settings read started before a Touch ID/Face ID save must never undo the save when it lands late,
/// and enabled state persists before first unlock while an actual post-save off still forgets the password.
@MainActor @Test func staleSettingsReadAfterSaveDoesNotUndoEnablementWhileFreshOffDoes() async throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite) ?? .standard
    let items = Keychain()
    let passwords = MacPassword(items: items, hasBiometry: { true }, authenticate: { _ in true })
    let store = UnlockStore(
        passwords: passwords, device: UnlockStore.Device(hasBiometry: { true }, look: { _ in .passed }),
        defaults: defaults, unlockedFor: .milliseconds(20), busyFor: .milliseconds(20))
    store.paired(link)

    let offOpen = try view(isOn: false, isLocked: false)
    let onOpen = try view(isOn: true, isLocked: false)
    let onLocked = try view(isOn: true, isLocked: true)

    // Pre-save settings read starts before biometric save finishes.
    let staleToken = store.beginRead()
    #expect(await store.save("made-up") { nil } == .kept)
    #expect(items.password == "made-up" && store.memory.hasPassword && store.memory.isUntried)

    // Even before a fresh settings read lands, a stale off view still reports enabled and reflects Mac open state.
    #expect(store.state(offOpen) == .ready(isUntried: true, isOpen: true))
    #expect(store.state(offOpen).keyTitle == "Your computer is unlocked")

    // The pre-save read lands late with isOn == false: it must NOT delete the saved password or revert to setup.
    store.read(offOpen, from: staleToken)
    #expect(items.password == "made-up" && store.memory.hasPassword)
    #expect(store.state(offOpen) == .ready(isUntried: true, isOpen: true))

    // A fresh post-save read confirms on: state persists before first unlock across both open and locked Mac states.
    let confirmedToken = store.beginRead()
    store.read(onOpen, from: confirmedToken)
    #expect(store.state(onOpen) == .ready(isUntried: true, isOpen: true))
    #expect(store.state(onLocked) == .ready(isUntried: true, isOpen: false))
    #expect(store.state(onLocked).keyTitle == "Unlock your computer")

    // Relaunch before first unlock preserves enabled state for the same pairing.
    let relaunched = UnlockStore(
        passwords: passwords, device: UnlockStore.Device(hasBiometry: { true }, look: { _ in .passed }),
        defaults: defaults, unlockedFor: .milliseconds(20), busyFor: .milliseconds(20))
    relaunched.paired(link)
    #expect(relaunched.memory.hasPassword && relaunched.memory.isUntried)
    #expect(relaunched.state(onOpen) == .ready(isUntried: true, isOpen: true))
    #expect(relaunched.state(onLocked) == .ready(isUntried: true, isOpen: false))

    // An actual off on the Mac (read started after save) forgets the password and turns Unlock off.
    let freshOffToken = relaunched.beginRead()
    relaunched.read(offOpen, from: freshOffToken)
    #expect(items.password == nil && !relaunched.memory.hasPassword)
    #expect(relaunched.state(offOpen) == .off)
}

/// Regression: pairing another computer or unpairing sweeps the password, clears pending save state, and ignores
/// stale reads from the previous pairing.
@MainActor @Test func pairingChangeClearsUnlockAndIgnoresPreviousPairingReads() async throws {
    let items = Keychain()
    let (store, _) = phone(items)
    let onLocked = try view(isOn: true, isLocked: true)
    let offLocked = try view(isOn: false, isLocked: true)

    #expect(await store.save("made-up") { nil } == .kept)
    let oldPairingToken = store.beginRead()
    #expect(store.state(offLocked) == .ready(isUntried: true, isOpen: false))

    let otherLink = "anotherpairedcomputer000000000000"
    store.paired(otherLink)
    #expect(items.password == nil && !store.memory.hasPassword)
    #expect(store.state(offLocked) == .off)

    // Save on the new pairing, then deliver an old pairing's off read: must be ignored.
    #expect(await store.save("second-pass") { nil } == .kept)
    store.read(offLocked, from: oldPairingToken)
    #expect(store.memory.hasPassword)
    #expect(store.state(onLocked) == .ready(isUntried: true, isOpen: false))
}

@MainActor @Test func aBlockedMetadataReadDoesNotUndoSaveButActualRemovalDoes() async throws {
    let items = Keychain()
    let (store, passwords) = phone(items)
    let open = try view(isLocked: false)
    #expect(await store.save("made-up") { nil } == .kept)
    items.blocksMetadata.withLock { $0 = true }
    #expect(store.state(open).isOpen)
    items.blocksMetadata.withLock { $0 = false }
    passwords.forget(link)
    #expect(store.state(open) == .noPassword(again: nil))
}

@MainActor @Test func unpairRetriesAfterKeychainBecomesAvailable() async {
    let items = Keychain()
    let (store, _) = phone(items)
    #expect(await store.save("first") { nil } == .kept)
    items.blocksDeletion.withLock { $0 = true }
    items.blocksMetadata.withLock { $0 = true }
    store.paired(nil)
    #expect(items.password != nil)
    store.paired(link)
    #expect(await store.save("replacement") { nil } == .notKept)
    items.blocksDeletion.withLock { $0 = false }
    store.retryPasswordCleanup()
    #expect(items.password == nil)
}

@MainActor @Test func vaultPasswordDeletionRequiresTheConfirmedLinkAndKeychainResult() async {
    let items = Keychain()
    let (store, _) = phone(items)
    #expect(await store.save("first") { nil } == .kept)
    #expect(!store.forget(for: "different"))
    items.blocksDeletion.withLock { $0 = true }
    items.blocksMetadata.withLock { $0 = true }
    #expect(!store.forget(for: link))
    #expect(store.memory.hasPassword && items.password == "first")
    items.blocksDeletion.withLock { $0 = false }
    #expect(store.forget(for: link))
    #expect(!store.memory.hasPassword && items.password == nil)
    #expect(store.forget(for: link))
}

@MainActor @Test func turningOffDuringAPasswordChangeWinsOverTheOlderSave() async {
    let items = Keychain()
    let (store, _) = phone(items)
    #expect(await store.save("first") { nil } == .kept)
    let result = await store.save("second") {
        #expect(store.forget(for: link))
        return nil
    }
    #expect(result == .cancelled)
    #expect(items.password == nil && !store.memory.hasPassword)
}

@MainActor @Test func wakingCaptionDoesNotPromptBiometricsBeforeComputerIsReady() async {
    #expect(UnlockStore.Phase.looking.caption == "Waking your computer…")
    #expect(UnlockStore.Phase.confirming.caption == PhoneBiometry.current.prompt)
    let items = Keychain()
    let (store, _) = phone(items)
    _ = await store.save("made-up") { nil }
    let life = FakeLife()
    life.unlockStart = UnlockStartAnswer(status: "refused", why: "no-field")
    _ = await store.run(api: life, isOutOfReach: false, state: .ready(isUntried: true, isOpen: false))
    #expect(store.phase == .idle)
    #expect(store.trouble == .noField)
}

/// A tap that can't unlock says why as a sentence, never a settings row's "Not set up".
@MainActor @Test func aTapThatCannotUnlockSaysWhatToDo() async {
    let (store, _) = phone(Keychain())
    for state in [UnlockState.off, .noPassword(again: nil), .noPassword(again: .wrong), .unknown, .atComputerOnly] {
        let outcome = await store.run(api: FakeLife(), isOutOfReach: false, state: state)
        #expect(outcome == .failed(state.whyNot) && state.whyNot.hasSuffix("."))
        #expect(state.whyNot != state.summary)
    }
    // Out of reach comes first: nothing can be set up without the computer.
    #expect(
        await store.run(api: FakeLife(), isOutOfReach: true, state: .noPassword(again: nil))
            == .failed(UnlockTrouble.outOfReach.title))
}

/// What a card suggests is known on the phone, before any read of the computer.
@MainActor @Test func thePhoneKnowsByItselfWhetherItKeepsThePassword() async {
    let items = Keychain()
    let (store, passwords) = phone(items)
    #expect(!store.hasPassword)
    _ = await store.save("made-up") { nil }
    #expect(store.hasPassword)
    // "Run once" shares it, and can have forgotten it.
    passwords.forget(link)
    #expect(!store.hasPassword)
    _ = await store.save("made-up") { nil }
    store.paired("anothercomputer00000000000000000")
    #expect(!store.hasPassword)
}

/// Only biometrics not ready are said to be missing, and his return redraws what asks for them.
@MainActor @Test func unlockSaysBiometricsAreMissingAndReadsThemAgainOnReturn() async {
    let (store, _) = phone(Keychain())
    let refused = await store.run(api: FakeLife(), isOutOfReach: false, state: .noBiometry)
    #expect(refused == .failed(UnlockState.noBiometry.whyNot, missing: .biometrics))
    let off = await store.run(api: FakeLife(), isOutOfReach: false, state: .off)
    #expect(off == .failed(UnlockState.off.whyNot))
    let isRedrawn = OSAllocatedUnfairLock(initialState: false)
    withObservationTracking {
        _ = store.hasBiometry
    } onChange: {
        isRedrawn.withLock { $0 = true }
    }
    store.cameBack()
    let wasRedrawn = isRedrawn.withLock { $0 }
    #expect(wasRedrawn && store.phase == .idle)
}
