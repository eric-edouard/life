import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let mine = "4821-77"

/// A read with the switch at `isOn` (nil: Life couldn't read it) and what the Mac holds (nil: a Windows computer).
private func read(_ isOn: Bool?, _ held: String?) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn ?? false),"isChanged":true,"isUnavailable":\#(isOn == nil)}"#
    let unlock = held.map { #","hostUnlock":{\#($0)}"# } ?? ""
    return try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(row)]\#(unlock)}"#.utf8))
}

private let nothing = #""hasRule":false,"isInstalled":false,"isLocked":true"#
private let half = #""hasRule":true,"isInstalled":false,"isLocked":true"#
private let whole = #""hasRule":true,"isInstalled":true,"isLocked":true"#

@Test func unlockStandsWhereTheComputerAndThisPhoneSay() throws {
    let cases: [(isOn: Bool?, held: String?, myCode: String?, state: UnlockState)] = [
        (false, nothing, nil, .off),
        (false, whole + #","trustedCode":"4821-77""#, mine, .off),
        // His own Mac on 23 Dec: the switch on, no key ever sent.
        (true, nothing, nil, .sendKey),
        (true, nothing, mine, .sendKey),
        (true, nothing + #","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, whole + #","trustedCode":"1111-11","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, half + #","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, whole + #","trustedCode":"1111-11""#, mine, .otherKey),
        (true, whole + #","trustedCode":"1111-11""#, nil, .otherKey),
        (true, whole + #","trustedCode":"4821-77","pendingCode":"4821-77""#, mine, .ready),
        (true, half, nil, .broken(code: nil)),
        (true, half + #","trustedCode":"4821-77","pendingCode":"4821-77""#, mine, .broken(code: mine)),
        (true, nil, nil, .atComputerOnly),
        (nil, nothing, nil, .unknown),
    ]
    for (isOn, held, myCode, state) in cases {
        #expect(UnlockState.of(try read(isOn, held), myCode: myCode, hasFaceID: true) == state)
    }
    #expect(UnlockState.of(nil, myCode: mine, hasFaceID: true) == .unknown)
    #expect(UnlockState.of(try read(false, nothing), myCode: nil, hasFaceID: false) == .noFaceID)
}

@Test func everyStateOfUnlockHasItsTapAndItsWords() {
    let setUp = UnlockState.Tap.setUp
    let cases: [(state: UnlockState, locked: UnlockState.Tap?, unlocked: UnlockState.Tap?, steps: [UnlockState.Step])] =
        [
            (.ready, .unlock, nil, []),
            (.off, setUp, setUp, [.turnOn, .sendKey, .openOnComputer]),
            (.sendKey, setUp, setUp, [.sendKey, .openOnComputer]),
            (.otherKey, setUp, setUp, [.sendKey, .openOnComputer]),
            (.broken(code: nil), setUp, setUp, [.sendKey, .openOnComputer]),
            (.broken(code: mine), setUp, setUp, [.openOnComputer]),
            (.approveOnComputer(code: mine), setUp, setUp, [.openOnComputer]),
            (.noFaceID, nil, nil, []),
            (.atComputerOnly, nil, nil, []),
            (.unknown, nil, nil, []),
        ]
    for (state, locked, unlocked, steps) in cases {
        #expect(state.tap(isLocked: true) == locked)
        #expect(state.tap(isLocked: false) == unlocked)
        #expect(state.steps == steps)
        // A state that doesn't work says so, and a tap that sets it up has something to do.
        #expect((state.word == nil) == (state == .ready))
        #expect((state.tap(isLocked: true) == .setUp) == !state.steps.isEmpty)
    }
}

@Test func aSwitchOnWithNoKeySentIsSetUpInPlaceNeverUnderMore() throws {
    let view = try read(true, nothing)
    #expect(UnlockState.of(view, myCode: nil, hasFaceID: true).tap(isLocked: true) == .setUp)
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: view)
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}
