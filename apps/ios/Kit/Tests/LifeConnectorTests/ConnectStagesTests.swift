import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private let made = Date(timeIntervalSince1970: 1_800_000_000)
private let ends = made.addingTimeInterval(ConnectAppStage.codeSeconds)
private let day: TimeInterval = 24 * 60 * 60

private func read(
    address: Bool = true, open: Date? = nil, locked: Date? = nil, used: Date? = nil, apps: String = ""
) throws -> SettingsView {
    let address = address ? #","connectorAddress":"https://life.example.test/mcp""# : ""
    let ends = [("open", open), ("locked", locked), ("used", used)].compactMap { name, end in
        end.map { #","\#(name)PairingExpiresAt":"\#($0.formatted(.iso8601))""# }
    }
    return try SettingsView.parsed(
        #"{"sections":[],"settings":[],"pairedApps":[\#(apps)]\#(address)\#(ends.joined())}"#)
}

private func app(_ client: String = "c1", usedAt: Date?) -> String {
    let used = usedAt.map { #","lastUsedAt":"\#($0.formatted(.iso8601))""# } ?? ""
    return #"{"client":"\#(client)","name":"Claude","isPhone":false\#(used)}"#
}

private func state(_ view: SettingsView, after seconds: TimeInterval = 60) -> ConnectAppStage.State {
    ConnectAppStage(view: view, codeEnds: ends, now: made.addingTimeInterval(seconds)).state
}

@Test func connectingAnAppStartsWithAnAddress() throws {
    func start(_ view: SettingsView) -> ConnectAppStage {
        ConnectAppStage(view: view, codeEnds: nil, now: made)
    }
    #expect(start(try read(address: false)).state == .noAddress)
    #expect(start(try read()).state == .start)
    // An app used long ago is no sign of this one.
    #expect(start(try read(apps: app(usedAt: made))).state == .start)
}

@Test func onlyThisCodeUsedSaysConnected() throws {
    let renewed = app(usedAt: made.addingTimeInterval(50))
    #expect(state(try read(open: ends)) == .code)
    #expect(state(try read(used: ends)) == .connected)
    // Used just before its end, and read after it.
    #expect(state(try read(used: ends), after: 900) == .connected)
    // It ran out unused while an app paired before renewed its tokens.
    #expect(state(try read(open: ends, apps: renewed)) == .code)
    #expect(state(try read(apps: renewed), after: 300) == .ranOut)
    // The code used was an older one, or a newer one.
    #expect(state(try read(open: ends, used: made.addingTimeInterval(-30))) == .code)
    // Another code's use alone replaces nothing: only an open or locked one does.
    #expect(state(try read(used: ends.addingTimeInterval(30), apps: renewed)) == .code)
}

@Test func aCodeRunsOutIsReplacedOrStopsWorking() throws {
    #expect(state(try read(open: ends), after: 300) == .ranOut)
    let newer = ends.addingTimeInterval(30)
    #expect(state(try read(open: newer)) == .replaced)
    #expect(state(try read(locked: newer)) == .replaced)
    // The newer one, made on another phone, ended unused.
    #expect(state(try read(apps: app(usedAt: made.addingTimeInterval(50))), after: 400) == .ranOut)
    // A read from before this code, with an older one still open or stopped, says nothing of it.
    #expect(state(try read(open: ends.addingTimeInterval(-30))) == .code)
    #expect(state(try read(locked: ends.addingTimeInterval(-30))) == .code)
    #expect(state(try read(locked: ends)) == .wrongTries)
    // Another device's newer code was used: this one ran out, and something was connected.
    let other = try read(used: newer)
    #expect(state(other, after: 400) == .ranOut)
    #expect(ConnectAppStage(view: other, codeEnds: ends, now: ends).lead == "Codes work for 5 minutes.")
}

@Test func onePasswordStandsWhereTheComputerSays() {
    func stage(
        _ facts: OnePasswordStage.Facts?, isReading: Bool = false, hasToken: Bool = false, isChecking: Bool = false
    ) -> OnePasswordStage {
        OnePasswordStage(facts: facts, isReading: isReading, hasToken: hasToken, isChecking: isChecking)
    }
    func facts(
        _ isConnected: Bool, _ hasTool: Bool, _ isSupported: Bool, vault: String? = nil, opVersion: String? = nil,
        isMac: Bool = false
    ) -> OnePasswordStage.Facts {
        .init(
            isConnected: isConnected, hasTool: hasTool, isToolSupported: isSupported, vault: vault,
            opVersion: opVersion, isMac: isMac)
    }
    #expect(stage(nil, isReading: true).state == .reading)
    #expect(stage(nil).state == .unknown)
    #expect(stage(facts(false, false, false), hasToken: true).state == .noTool)
    #expect(stage(facts(false, true, false, opVersion: "2.16")).state == .toolTooOld)
    #expect(stage(facts(false, true, false, opVersion: "2.16")).lead.contains("op 2.16"))
    #expect(stage(facts(true, false, false)).needsAttention)
    #expect(stage(facts(true, true, false)).needsAttention)
    #expect(stage(facts(true, false, false)).button == "Check again")
    #expect(stage(facts(false, true, true)).state == .start)
    #expect(stage(facts(false, true, true), hasToken: true).state == .paste)
    #expect(
        stage(facts(false, true, true, isMac: true), hasToken: true).lead == "It is kept with Life on your computer.")
    #expect(stage(facts(false, true, true), hasToken: true, isChecking: true).state == .checking)
    #expect(stage(facts(true, true, true, vault: "Household")).lead == "Life sees only the vault Household.")
    #expect(stage(facts(true, true, true)).lead == "Life sees only the vault you gave it.")
    let unasked = OnePasswordStage.Facts(
        isConnected: true, hasTool: true, isToolSupported: true, vault: "Household", isAutoSignIn: true)
    #expect(!stage(unasked).lead.contains("asks before"))
}

@Test func anAppsLastUseReadsAsADay() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    calendar.locale = Locale(identifier: "en_US")
    // 15 January 2027, 08:00 in Greenwich.
    func words(_ days: Double) -> String {
        AppUse.words(made.addingTimeInterval(-days * day), now: made, calendar: calendar)
    }
    #expect(words(0) == "Last used: today")
    #expect(words(1) == "Last used: yesterday")
    #expect(words(4) == "Last used: 4 days ago")
    #expect(words(10) == "Last used: this month")
    #expect(words(50) == "Last used: in November")
    let apps = try read(apps: [app("a", usedAt: nil), app("b", usedAt: made)].joined(separator: ",")).pairedApps
    #expect(AppUse.words(apps, ownClient: nil, now: made, calendar: calendar) == "Last used: today. Paired 2 times")
    #expect(AppUse.words(apps, ownClient: "a", now: made, calendar: calendar) == "In use now. Paired 2 times")
    #expect(AppUse.words([apps[0]], ownClient: "b", now: made, calendar: calendar) == "Last use unknown")
}

@Test func historysBarGivesTheNearMonthsMostOfTheRoom() {
    #expect([0, 0.5, 1, 2].map(HistoryReach.months(at:)) == [1, 30, 120, 120])
    for months in [1, 3, 12, 60, 120] { #expect(HistoryReach.months(at: HistoryReach.share(of: months)) == months) }
    #expect(HistoryReach.share(of: 300) == 1)
    #expect(HistoryReach.usual == "The last 7 days")
    let words = [0, 1, 3, 12, 27, 60].map(HistoryReach.words(months:))
    #expect(
        words == [
            "Less than a month back", "1 month back", "3 months back", "1 year back", "2 years, 3 months back",
            "5 years back",
        ])
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let back = HistoryReach.day(monthsBack: 12, from: made, calendar: calendar)
    #expect(HistoryReach.months(since: back, now: made, calendar: calendar) == 12)
    #expect(HistoryReach.day(stored: "2026-01-15", calendar: calendar) == back)
    #expect(HistoryReach.day(stored: nil) == nil && HistoryReach.day(stored: "2026-01") == nil)
    calendar.locale = Locale(identifier: "en_US")
    #expect(HistoryReach.words(month: "2026-01", calendar: calendar) == "January 2026")
    #expect(HistoryReach.words(month: "2026-13") == nil && HistoryReach.words(month: "soon") == nil)
    #expect(HistoryReach.months(since: made.addingTimeInterval(day), now: made, calendar: calendar) == 0)
}
