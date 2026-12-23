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

@Test func everyStateOfUnlockHasItsStepsItsTapAndItsWords() {
    let cases: [(state: UnlockState, steps: [UnlockState.Step])] = [
        (.ready, []),
        (.off, [.turnOn, .sendKey, .openOnComputer]),
        (.sendKey, [.sendKey, .openOnComputer]),
        (.otherKey, [.sendKey, .openOnComputer]),
        (.broken(code: nil), [.sendKey, .openOnComputer]),
        (.broken(code: mine), [.openOnComputer]),
        (.approveOnComputer(code: mine), [.openOnComputer]),
        (.noFaceID, []),
        (.atComputerOnly, []),
        (.unknown, []),
    ]
    for (state, steps) in cases {
        #expect(state.steps == steps)
        #expect((state.word == nil) == (state == .ready))
        // Never gone and never silent: Face ID now, or a tap to its sheet with why under it.
        for isLocked in [true, false] {
            let isNow = state == .ready && isLocked
            #expect(state.tap(isLocked: isLocked) == (isNow ? .unlock : .openSheet))
            #expect((state.note(isLocked: isLocked) ?? "").isEmpty == isNow)
        }
    }
}

@Test func aSwitchOnWithNoKeySentIsSetUpInPlaceNeverUnderMore() throws {
    let view = try read(true, nothing)
    #expect(UnlockState.of(view, myCode: nil, hasFaceID: true).tap(isLocked: true) == .openSheet)
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: view)
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}
