@testable import LifeSettingsMeta
@testable import LifeActions
import CryptoKit
import Foundation
import LocalAuthentication
import LifeTransport
import LifeWire
import MacLink
import Testing
import Wire

@testable import LifeNavigation

/// A read with the switch at `isOn` (nil: Life couldn't read it), on a Mac or a Windows computer.
private func read(_ isOn: Bool?, isMac: Bool = true, isLocked: Bool? = true) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn ?? false),"isChanged":true,"isUnavailable":\#(isOn == nil)}"#
    let unlock = isMac ? #","hostUnlock":{"isLocked":\#(isLocked.map(String.init) ?? "null")}"# : ""
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(#"{"sections":[],"settings":[\#(row)],"macSteps":[]\#(unlock)}"#.utf8))
}

private func memory(_ change: (inout UnlockMemory) -> Void = { _ in /* As new. */ }) -> UnlockMemory {
    var memory = UnlockMemory()
    change(&memory)
    return memory
}

@Test func unlockStateSaysWhatIsMissing() throws {
    let saved = memory { $0.saved() }
    let onLocked = try read(true, isLocked: true)
    let onOpen = try read(true, isLocked: false)
    let readyLocked = UnlockState.of(onLocked, memory: saved, hasBiometry: true)
    #expect(readyLocked == .ready(isUntried: true, isOpen: false))
    #expect(readyLocked.keyTitle == "Unlock your computer")
    #expect(readyLocked.note == nil)
    #expect(readyLocked.canUnlockNow && !readyLocked.isOpen && readyLocked.isUntried)

    let readyOpen = UnlockState.of(onOpen, memory: saved, hasBiometry: true)
    #expect(readyOpen == .ready(isUntried: true, isOpen: true))
    #expect(readyOpen.keyTitle == "Your computer is unlocked")
    #expect(readyOpen.summary == "Your computer is unlocked")
    #expect(readyOpen.note == nil)
    #expect(!readyOpen.canUnlockNow && readyOpen.isOpen && readyOpen.isUntried)

    // Pending post-save confirmation keeps Unlock ready even while a pre-save view still says off.
    let pendingOpen = UnlockState.of(
        try read(false, isLocked: false), memory: saved, hasBiometry: true, isSwitchConfirmed: true)
    #expect(pendingOpen == .ready(isUntried: true, isOpen: true))
    #expect(pendingOpen.keyTitle == "Your computer is unlocked")

    #expect(UnlockState.of(onLocked, memory: saved, hasBiometry: false).note == UnlockTrouble.noBiometry.title)
    #expect(UnlockState.of(onLocked, memory: memory(), hasBiometry: true).note == "Tap to turn on")
    #expect(UnlockState.of(onLocked, memory: memory(), hasBiometry: true).keyTitle == "Unlock")
    let wrong = memory { $0.forgot(.wrong) }
    #expect(UnlockState.of(onLocked, memory: wrong, hasBiometry: true).note == "Type it again")
    #expect(UnlockState.of(try read(false), memory: saved, hasBiometry: true) == .off)
    #expect(UnlockState.of(try read(true, isMac: false), memory: saved, hasBiometry: true) == .atComputerOnly)
    #expect(UnlockState.of(try read(nil), memory: saved, hasBiometry: true) == .unknown)
    #expect(UnlockState.of(nil, memory: saved, hasBiometry: true) == .unknown)
}

/// The plan's outcomes table (section 9), row by row: what he sees, and whether the password is kept.
@Test func everyOutcomeShowsItsScreenAndKeepsOrForgetsThePassword() {
    typealias Row = (UnlockResult, UnlockResult.Shows, forgets: Bool)
    func finish(_ outcome: String, _ why: String? = nil) -> UnlockResult {
        .of(finish: UnlockFinishAnswer(outcome: outcome, why: why))
    }
    let rows: [Row] = [
        (finish("unlocked"), .unlocked, false),
        (finish("refused", "busy"), .stillUnlocking, false),
        (finish("wrong"), .trouble(.wrong), true),
        (finish("unknown"), .trouble(.unsure), false),
        (.of(finish: nil), .trouble(.unsure), false),
        (finish("unknown", "time-limit"), .trouble(.unsure), false),
        (finish("refused", "fill-refused"), .trouble(.unsure), false),
        (finish("refused", "field-changed"), .trouble(.unsure), false),
        (finish("refused", "ended"), .trouble(.unsure), false),
        (finish("refused", "not-typed"), .trouble(.unsure), false),
        (finish("not-cleared"), .trouble(.leftTyped), false),
        // Counted as failed, and the field couldn’t be cleared.
        (finish("not-cleared", "wrong"), .trouble(.leftTyped), true),
        (.of(refusal: "not-locked"), .trouble(.alreadyOpen), false),
        (.of(refusal: "no-field"), .trouble(.noField), false),
        (.of(refusal: "other-user"), .trouble(.anotherUser), false),
        (.of(refusal: "field-disabled"), .trouble(.mustWait), false),
        (.outOfReach, .trouble(.outOfReach), false),
        (.of(refusal: "off"), .off, true),
        (.of(refusal: "no-accessibility"), .allowTyping, false),
        (.of(refusal: "no-post-access"), .allowTyping, false),
        (.of(refusal: "unavailable"), .trouble(.unsure), false),
    ]
    for (result, shows, forgets) in rows {
        #expect(result.shows == shows)
        #expect(result.forgets == forgets)
    }
}

/// One try: nothing is asked of him until the computer is ready, and only sealed bytes go.
@Test func aTryAsksForFaceIDOnlyOnceTheComputerIsReadyAndSendsSealedBytes() async throws {
    let key = Curve25519.KeyAgreement.PrivateKey()
    let life = FakeLife()
    var asked = 0
    func run(_ password: MacPassword.Kept) async -> UnlockTry.End {
        await UnlockTry.run(
            api: life,
            password: {
                asked += 1; return password
            }, sending: { /* Nothing drawn here. */  })
    }
    #expect(await run(.read("made-up")) == .outOfReach)
    life.unlockStart = UnlockStartAnswer(status: "refused", why: "no-field")
    #expect(await run(.read("made-up")) == .refused("no-field"))
    #expect(asked == 0)
    life.unlockStart = UnlockStartAnswer(status: "ready", key: key.publicKey.rawRepresentation.base64EncodedString())
    #expect(await run(.cancelled) == .cancelled)
    #expect(await run(.gone) == .faceChanged)
    #expect(life.sealedUnlocks.isEmpty)
    // The answer lost on the way is no answer, never a second send.
    #expect(await run(.read("made-up")) == .answered(nil))
    life.unlockFinish = UnlockFinishAnswer(outcome: "unlocked")
    #expect(await run(.read("made-up")) == .answered(UnlockFinishAnswer(outcome: "unlocked")))
    #expect(life.sealedUnlocks.count == 2)
    #expect(try UnlockSeal.open(life.sealedUnlocks[0], with: key) == "made-up")
}

@Test func theRedCardStaysUntilTheFieldIsSeenEmptyOrTheComputerReadsOpen() {
    var held = memory { $0.saved() }
    held.took(.of(finish: UnlockFinishAnswer(outcome: "not-cleared")))
    #expect(held.isLeftTyped)
    // Neither a try that never reached the computer nor one that typed nothing and saw no empty field removes it.
    for result in [UnlockResult.outOfReach, .of(refusal: "no-field"), .of(finish: nil)] {
        held.took(result)
        #expect(held.isLeftTyped)
    }
    for result in [
        UnlockResult.of(finish: UnlockFinishAnswer(outcome: "unknown", cleared: true)),
        .of(finish: UnlockFinishAnswer(outcome: "unlocked")), .of(refusal: "not-locked"),
    ] {
        var card = held
        card.took(result)
        #expect(!card.isLeftTyped)
    }
}

@Test func theKeptPasswordGoesOnlyAfterACountedFailureOrTheSwitchOff() {
    var held = memory { $0.saved() }
    held.took(.of(finish: nil))
    #expect(held.hasPassword && held.isUntried)
    held.took(.of(finish: UnlockFinishAnswer(outcome: "unlocked")))
    #expect(held.hasPassword && !held.isUntried)
    held.took(.of(finish: UnlockFinishAnswer(outcome: "wrong")))
    #expect(!held.hasPassword && held.again == .wrong)
}

@Test func unlocksSwitchIsOnTheComputersPageNeverUnderMore() throws {
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: try read(true))
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}

@Test func unlockRecognizesBothPhoneSensorsAndKeepsPasscodeOutOfUnlock() throws {
    let on = try read(true)
    for (type, name) in [(LABiometryType.touchID, "Touch ID"), (.faceID, "Face ID")] {
        let ready = PhoneBiometry(type: type, canEvaluate: true, error: nil)
        #expect(ready.prompt == "Confirm with \(name)")
        #expect(UnlockState.of(on, memory: memory(), hasBiometry: ready.available) == .noPassword(again: nil))
        let missing = PhoneBiometry(type: type, canEvaluate: false, error: .biometryNotEnrolled)
        #expect(!missing.available)
        #expect(missing.help.contains("\(name) & Passcode"))
        let locked = PhoneBiometry(type: type, canEvaluate: false, error: .biometryLockout)
        #expect(!locked.available)
        #expect(locked.help.contains("passcode"))
        #expect(locked.help.contains(name))
    }
    #expect(!PhoneBiometry(type: .none, canEvaluate: true, error: nil).available)
}

@Test func onlyAMissingPasswordIsAskedForAtTheTap() {
    #expect(UnlockState.off.needsPassword)
    #expect(
        UnlockState.noPassword(again: nil).needsPassword && UnlockState.noPassword(again: .faceChanged).needsPassword)
    for state in [UnlockState.unknown, .atComputerOnly, .noBiometry, .ready(isUntried: true, isOpen: false)] {
        #expect(!state.needsPassword)
    }
}
