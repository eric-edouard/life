import Foundation
import LifeNavigation
import LifeSettingsMeta
import LifeWire
import Testing

private let made = Date(timeIntervalSince1970: 1_800_000_000)
private let ends = made.addingTimeInterval(300)

private func state(
    _ said: [String: Date] = [:], isRead: Bool = true, asked: Bool = true, isShowing: Bool = true,
    after seconds: TimeInterval = 60
) throws -> NewPhoneStage.State {
    let words = said.map { #","\#($0.key)PairingExpiresAt":"\#($0.value.formatted(.iso8601))""# }.joined()
    let view = try SettingsView.parsed(#"{"sections":[],"settings":[],"pairedApps":[]\#(words)}"#)
    return NewPhoneStage(
        view: isRead ? view : nil, codeEnds: asked ? ends : nil, isShowing: isShowing,
        now: made.addingTimeInterval(seconds)
    ).state
}

@Test func newPhoneCodeShowsUntilItIsUsedOrEnds() throws {
    // No web address is needed: the new phone comes over the Mac link.
    #expect(try state(asked: false, isShowing: false) == .start)
    #expect(try state(["open": ends]) == .code)
    #expect(try state(isRead: false) == .code)
    #expect(try state(isRead: false, after: 300) == .ranOut)
    #expect(try state(after: 300) == .ranOut)
    #expect(try state(["used": ends]) == .paired)
    #expect(try state(["open": ends.addingTimeInterval(30)]) == .replaced)
    #expect(try state(["locked": ends]) == .wrongTries)
}

@Test func aCodeHiddenByLeavingTheAppIsAskedForAgainButItsUseIsStillSeen() throws {
    #expect(try state(["open": ends], isShowing: false) == .start)
    #expect(try state(["used": ends], isShowing: false) == .paired)
    // Another code's use says nothing of this one.
    #expect(try state(["used": ends.addingTimeInterval(-60)]) == .code)
}

@Test func newPhoneCodeReadsWhatTheComputerSends() throws {
    let code = try NewPhoneCode.parsed(
        Data(#"{"expiresAt":"2027-01-15T08:05:00.000Z","link":"life://pair?code=made-up"}"#.utf8))
    #expect(code.expiresAt == ends)
    #expect(code.link == "life://pair?code=made-up")
}

@Test func aCodeMadeWhileHeLeftTheAppNeverShows() {
    var held = NewPhoneCodeHeld()
    held.ask()
    held.leave()
    // He is back before it came.
    held.receive("first")
    #expect(held.link == nil)
    held.ask()
    held.receive("second")
    #expect(held.link == "second")
    held.leave()
    #expect(held.link == nil)
}
