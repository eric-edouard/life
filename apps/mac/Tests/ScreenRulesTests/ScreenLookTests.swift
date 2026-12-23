import Foundation
import Testing

@testable import ScreenRules

struct ScreenLookTests {
    private let inUse = ScreenMoment(
        isLocked: false, isSecureInput: false, isDisplayAsleep: false, isLowPower: false, secondsSinceInput: 2)

    @Test func nothingIsLookedAtWhileLockedAsleepIdleSavingPowerOrInAPasswordField() {
        #expect(inUse.canLook)
        for stop in [
            \ScreenMoment.isLocked, \ScreenMoment.isSecureInput, \ScreenMoment.isDisplayAsleep,
            \ScreenMoment.isLowPower,
        ] {
            var moment = inUse
            moment[keyPath: stop] = true
            #expect(!moment.canLook)
        }
        var idle = inUse
        idle.secondsSinceInput = ScreenMoment.idleAfter
        #expect(!idle.canLook)
    }

    @Test func anExcludedAppIsKnownByItsIdItsHelpersOrItsName() {
        let excluded = ExcludedApps(["com.example.vault", "Diary"])
        #expect(excluded.holds(bundle: "com.example.vault", name: nil))
        #expect(excluded.holds(bundle: "com.example.Vault.helper", name: "Vault Helper"))
        #expect(excluded.holds(bundle: "org.other", name: "diary"))
        #expect(!excluded.holds(bundle: "com.example.vaulted", name: "Vaulted"))
        #expect(!excluded.holds(bundle: "com.example.reader", name: "Reader"))
        #expect(excluded.holds(bundle: nil, name: "Reader"))
    }

    /// A small grey picture, its first `dark` pixels dark.
    private func picture(_ dark: Int) -> [UInt8] {
        (0..<1000).map { $0 < dark ? 0 : 255 }
    }

    @Test func aWindowIsReadOnceItSettlesAndAgainOnlyWhenItChanged() {
        var windows = SettledWindows()
        // Each look: the window, how much of it is dark, and whether it is read.
        let looks: [(window: UInt32, dark: Int, isDue: Bool)] = [
            (1, 0, false), (1, 0, true), (1, 0, false),
            // A blinking caret is no change; a line of text is, once it settled.
            (1, 3, false), (1, 90, false), (1, 90, true),
            // Back in a window already read: nothing to read.
            (2, 500, false), (2, 500, true), (1, 90, false), (1, 90, false),
        ]
        let due = looks.map { windows.isDue($0.window, picture($0.dark)) }
        #expect(due == looks.map(\.isDue))
    }

    @Test func aWindowThatNeverSettlesIsStillReadNowAndThen() {
        var windows = SettledWindows()
        let due = (1...12).filter { windows.isDue(1, picture($0 * 50)) }
        #expect(due == [6, 11])
    }

    @Test func aLineIsOneJsonObjectWhateverTheWordsHold() throws {
        let line = try ScreenWordsLine.look(
            .init(app: "com.example.reader", appName: "Reader", title: "A \"quay\"", lines: ["one\ntwo", "é"]))
        #expect(line.last == UInt8(ascii: "\n"))
        #expect(line.filter { $0 == UInt8(ascii: "\n") }.count == 1)
        let read = try #require(try JSONSerialization.jsonObject(with: line) as? [String: Any])
        #expect(read["lines"] as? [String] == ["one\ntwo", "é"])
        #expect(
            String(decoding: try ScreenWordsLine.state(.notAllowed), as: UTF8.self) == "{\"state\":\"not-allowed\"}\n")
    }
}
