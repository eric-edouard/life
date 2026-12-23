import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let old = "1111-11"
private let mine = "4821-77"

/// A read with the switch at `isOn` (nil: Life couldn't read it), on a Mac or a Windows computer, `left` when the Mac
/// still has some of Unlock.
private func read(_ isOn: Bool?, isMac: Bool = true, left: Bool = false) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn ?? false),"isChanged":true,"isUnavailable":\#(isOn == nil)}"#
    let step =
        #"{"id":"unlock","label":"Remove Unlock from iPhone","section":"host","status":"needed","canOpen":true}"#
    let unlock = isMac ? #","hostUnlock":{"hasRule":\#(left),"isInstalled":\#(left),"isLocked":true}"# : ""
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(#"{"sections":[],"settings":[\#(row)],"macSteps":[\#(left ? step : "")]\#(unlock)}"#.utf8))
}

@Test func unlockIsPausedWhateverTheMacHolds() throws {
    for isOn in [true, false] {
        for left in [true, false] {
            let state = UnlockState.of(try read(isOn, left: left))
            #expect(state == .paused(isOn: isOn, isOnComputer: left))
            #expect(state.word == "Paused")
        }
    }
    // A Windows computer was never unlocked from here, and what isn't read isn't known to be paused.
    #expect(UnlockState.of(try read(true, isMac: false)) == .atComputerOnly)
    #expect(UnlockState.of(try read(nil)) == .unknown)
    #expect(UnlockState.of(nil) == .unknown)
}

@Test func unlocksSwitchIsOnTheComputersPageNeverUnderMore() throws {
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: try read(true))
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}

@Test func aKeyTheComputerDoesNotTrustNeverSigns() {
    #expect(UnlockKeys.signer([old, mine], trusted: mine) == mine)
    #expect(UnlockKeys.signer([old, mine], trusted: "9999-99") == nil)
    #expect(UnlockKeys.signer([old, mine], trusted: nil) == nil)
    #expect(UnlockKeys.current([old, mine], trusted: mine) == [mine])
    #expect(UnlockKeys.current([old, mine], trusted: "9999-99") == [old, mine])
}
