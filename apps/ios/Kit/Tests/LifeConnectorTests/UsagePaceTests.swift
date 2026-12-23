import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let now = Date(timeIntervalSince1970: 1_797_854_400)

/// A window of 100 minutes, `gone` of them passed.
private func window(_ id: String = "w", used: Double?, gone: Double?, minutes: Int? = 100, models: String = "") throws
    -> String
{
    let reset = gone.map { #","resetsAt":"\#(now.addingTimeInterval((100 - $0) * 60).ISO8601Format())""# } ?? ""
    let percent = used.map { #","usedPercent":\#($0)"# } ?? ""
    let length = minutes.map { #","windowDurationMins":\#($0)"# } ?? ""
    return #"{"id":"\#(id)","kind":"session","label":"Session"\#(reset)\#(percent)\#(length)\#(models)}"#
}

private func pace(used: Double?, gone: Double?, minutes: Int? = 100) throws -> UsagePace? {
    let text = try window(used: used, gone: gone, minutes: minutes)
    return try JSONDecoder.wire.decode(AccountPlanUsage.Window.self, from: Data(text.utf8)).pace(now: now)
}

@Test func paceIsAheadOnOrUnderByMoreThanFivePoints() throws {
    #expect(try pace(used: 60, gone: 40)?.words == "Ahead of pace")
    #expect(try pace(used: 42, gone: 40)?.words == "On pace")
    #expect(try pace(used: 20, gone: 40)?.words == "Under pace")
    #expect(try pace(used: 60, gone: 40)?.spoken == "Ahead of pace: it is being used faster than the time passes.")
    #expect(try pace(used: 42, gone: 40)?.spoken == "On pace: it lasts until it resets.")
    #expect(try pace(used: 20, gone: 40)?.spoken == "Under pace: some will be left when it resets.")
    // Exactly 5 points is still on pace, each way.
    #expect(try pace(used: 55, gone: 50)?.state == .on)
    #expect(try pace(used: 56, gone: 50)?.state == .ahead)
    #expect(try pace(used: 45, gone: 50)?.state == .on)
    #expect(try pace(used: 44, gone: 50)?.state == .under)
}

@Test func theMarkSitsAtWhatAnEvenUseWouldLeave() throws {
    #expect(try pace(used: 20, gone: 25)?.evenLeft == 0.75)
    #expect(try pace(used: 0, gone: 0) == UsagePace(state: .on, evenLeft: 1), "just reset")
    // A reset further off than the window is long: the window has not begun.
    #expect(try pace(used: 0, gone: -10)?.evenLeft == 1)
}

@Test func theMarkStaysInsideTheBar() throws {
    #expect(try pace(used: 0, gone: 0)?.place == 0.98)
    #expect(try pace(used: 98, gone: 99.5)?.place == 0.02)
    #expect(try pace(used: 20, gone: 25)?.place == 0.75)
}

@Test func anUnknownPaceIsNeverGuessed() throws {
    #expect(try pace(used: nil, gone: 40) == nil)
    #expect(try pace(used: 40, gone: nil) == nil)
    #expect(try pace(used: 40, gone: 40, minutes: nil) == nil)
    #expect(try pace(used: 40, gone: 40, minutes: 0) == nil)
    #expect(try pace(used: 40, gone: 100) == nil, "at its reset")
    #expect(try pace(used: 40, gone: 120) == nil, "past its reset")
    #expect(try pace(used: 100, gone: 40) == nil, "used up")
}

@Test func anAccountsPaceIsOfTheWindowItShows() throws {
    let windows = [
        try window("a", used: 20, gone: 10), try window("b", used: 70, gone: 80),
        // The most used, but of a model nobody runs on.
        try window("c", used: 95, gone: 10, models: #","modelIds":["small"]"#),
    ]
    let text = """
        {"at":"2026-12-21T12:00:00Z","memory":{"provider":"Claude","usage":{"usedPercent":50,"resetsAt":"2027-01-01T00:00:00Z"}},
         "askLife":{"effective":"Claude · Big","configured":"","source":"custom","instanceId":"a"},
         "agents":{"effective":"Claude · Big","configured":"","instanceId":"a"},
         "accounts":[{"instanceId":"a","driver":"claudeAgent","label":"Claude","checkedAt":"2026-12-21T12:00:00Z",
          "windows":[\(windows.joined(separator: ","))]}]}
        """
    let choices = try JSONDecoder.wire.decode(
        [Setting.Choice].self,
        from: Data(
            """
            [{"label":"","value":{"instanceId":"a","model":"big-1"},
              "agent":{"account":"Claude","instanceId":"a","model":"Big","modelId":"big-1"}}]
            """.utf8))
    let shares = AccountShare.of(
        try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8)), spending: nil, choices: choices)
    #expect(shares[0].left == 0.5 && shares[0].pace(now: now) == nil, "Life isn't told how long memory's window is")
    #expect(shares[1].window?.id == "b" && shares[1].left == AccountShare.room(usedPercent: 70))
    #expect(shares[1].resetsAt == shares[1].window?.resetsAt)
    #expect(shares[1].pace(now: now)?.state == .under, "never the 20% window, which is ahead")
}
