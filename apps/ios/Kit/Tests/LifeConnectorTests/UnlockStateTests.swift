import CryptoKit
import Foundation
import LifeTransport
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

/// A read with the switch at `isOn` (nil: Life couldn't read it), on a Mac or a Windows computer, `left` when the Mac
/// still has some of Unlock.
private func read(_ isOn: Bool?, isMac: Bool = true, left: Bool = false) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn ?? false),"isChanged":true,"isUnavailable":\#(isOn == nil)}"#
    let step =
        #"{"id":"unlock","label":"Remove Unlock from iPhone","section":"host","status":"needed","canOpen":true}"#
    let unlock = isMac ? #","hostUnlock":{"hasRule":\#(left),"isLocked":true}"# : ""
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(#"{"sections":[],"settings":[\#(row)],"macSteps":[\#(left ? step : "")]\#(unlock)}"#.utf8))
}

private func memory(_ change: (inout UnlockMemory) -> Void = { _ in /* As new. */ }) -> UnlockMemory {
    var memory = UnlockMemory()
    change(&memory)
    return memory
}

@Test func unlockStateSaysWhatIsMissing() throws {
    let saved = memory { $0.saved() }
    let on = try read(true)
    #expect(UnlockState.of(on, memory: saved, hasFaceID: true) == .ready(isUntried: true, isOpen: false))
    #expect(UnlockState.of(on, memory: saved, hasFaceID: true).note == "Not tried yet")
    #expect(UnlockState.of(on, memory: saved, hasFaceID: false).note == "Needs Face ID")
    #expect(UnlockState.of(on, memory: memory(), hasFaceID: true).note == "Tap to turn on")
    let wrong = memory { $0.forgot(.wrong) }
    #expect(UnlockState.of(on, memory: wrong, hasFaceID: true).note == "Type it again")
    #expect(UnlockState.of(try read(false), memory: saved, hasFaceID: true) == .off)
    // The old Unlock comes first, whatever else holds.
    #expect(UnlockState.of(try read(true, left: true), memory: saved, hasFaceID: true) == .oldUnlockThere)
    #expect(UnlockState.of(try read(true, isMac: false), memory: saved, hasFaceID: true) == .atComputerOnly)
    #expect(UnlockState.of(try read(nil), memory: saved, hasFaceID: true) == .unknown)
    #expect(UnlockState.of(nil, memory: saved, hasFaceID: true) == .unknown)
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
        (.of(refusal: "not-locked"), .trouble(.alreadyOpen), false),
        (.of(refusal: "no-field"), .trouble(.noField), false),
        (.of(refusal: "other-user"), .trouble(.anotherUser), false),
        (.of(refusal: "field-disabled"), .trouble(.mustWait), false),
        (.outOfReach, .trouble(.outOfReach), false),
        (.of(refusal: "off"), .off, true),
        (.of(refusal: "no-accessibility"), .allowTyping, false),
        (.of(refusal: "no-post-access"), .allowTyping, false),
        (.of(refusal: "old-install"), .removeOldUnlock, false),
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
    func run(_ password: UnlockTry.Password) async -> UnlockTry.End {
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
    #expect(UnlockMemory.stale(["old-mac", "this-mac"], current: "this-mac") == ["old-mac"])
    #expect(UnlockMemory.stale(["old-mac"], current: nil) == ["old-mac"])
}

@Test func unlocksSwitchIsOnTheComputersPageNeverUnderMore() throws {
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: try read(true))
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}
