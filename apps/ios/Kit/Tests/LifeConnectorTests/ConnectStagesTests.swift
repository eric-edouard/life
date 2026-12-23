import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let made = Date(timeIntervalSince1970: 1_800_000_000)
private let ends = made.addingTimeInterval(ConnectAppStage.codeSeconds)
private let day: TimeInterval = 24 * 60 * 60

private func read(address: Bool = true, open: Date? = nil, apps: String = "") throws -> SettingsView {
    let address = address ? #","connectorAddress":"https://life.example.test/mcp""# : ""
    let open = open.map { #","openPairingExpiresAt":"\#($0.formatted(.iso8601))""# } ?? ""
    return try SettingsView.parsed(
        #"{"sections":[],"settings":[],"pairedApps":[\#(apps)]\#(address)\#(open)}"#)
}

private func app(_ client: String = "c1", usedAt: Date?, isPhone: Bool = false, agent: Bool = false) -> String {
    let used = usedAt.map { #","lastUsedAt":"\#($0.formatted(.iso8601))""# } ?? ""
    let agent = agent ? #","agent":"agt_1""# : ""
    return #"{"client":"\#(client)","name":"Claude","isPhone":\#(isPhone)\#(agent)\#(used)}"#
}

private func state(_ view: SettingsView, after seconds: TimeInterval = 60) -> ConnectAppStage.State {
    ConnectAppStage(view: view, codeEnds: ends, now: made.addingTimeInterval(seconds), isOutOfReach: false).state
}

@Test func connectingAnAppStartsWithAnAddress() throws {
    func start(_ view: SettingsView) -> ConnectAppStage {
        ConnectAppStage(view: view, codeEnds: nil, now: made, isOutOfReach: false)
    }
    #expect(start(try read(address: false)).state == .noAddress)
    #expect(start(try read()).state == .start)
    // An app used long ago is no sign of this one.
    #expect(start(try read(apps: app(usedAt: made))).state == .start)
}

@Test func onlyAUsedCodeAndAnAppSeenSinceSayConnected() throws {
    let seen = made.addingTimeInterval(50)
    #expect(state(try read(open: ends)) == .code)
    #expect(state(try read(open: nil, apps: app(usedAt: seen))) == .connected)
    // It stays connected once the code's five minutes are over.
    #expect(state(try read(open: nil, apps: app(usedAt: seen)), after: 900) == .connected)
    // Another app renewed its own tokens while the code still waits.
    #expect(state(try read(open: ends, apps: app(usedAt: seen))) == .code)
    // The code is used, and its app hasn't asked for its tokens yet.
    #expect(state(try read(open: nil, apps: app(usedAt: made.addingTimeInterval(-60)))) == .code)
    #expect(state(try read(open: nil, apps: app(usedAt: nil))) == .code)
    // His phone and an agent take no code from here.
    #expect(state(try read(open: nil, apps: app(usedAt: seen, isPhone: true))) == .code)
    #expect(state(try read(open: nil, apps: app(usedAt: seen, agent: true))) == .code)
}

@Test func aCodeRunsOutOrIsReplaced() throws {
    #expect(state(try read(open: ends), after: 300) == .ranOut)
    #expect(state(try read(open: ends.addingTimeInterval(30))) == .replaced)
    // A read from before this code, with an older one still open, replaces nothing.
    #expect(state(try read(open: ends.addingTimeInterval(-30))) == .code)
    func over(isOutOfReach: Bool) throws -> String {
        ConnectAppStage(view: try read(), codeEnds: ends, now: ends, isOutOfReach: isOutOfReach).lead
    }
    #expect(try over(isOutOfReach: false).contains("Nothing was connected"))
    #expect(try !over(isOutOfReach: true).contains("Nothing was connected"))
}

@Test func onePasswordStandsWhereTheComputerSays() {
    func stage(
        _ facts: OnePasswordStage.Facts?, isReading: Bool = false, hasToken: Bool = false, isChecking: Bool = false
    ) -> OnePasswordStage {
        OnePasswordStage(facts: facts, isReading: isReading, hasToken: hasToken, isChecking: isChecking)
    }
    func facts(_ isConnected: Bool, _ hasTool: Bool, _ isSupported: Bool, vault: String? = nil)
        -> OnePasswordStage.Facts
    {
        .init(isConnected: isConnected, hasTool: hasTool, isToolSupported: isSupported, vault: vault)
    }
    #expect(stage(nil, isReading: true).state == .reading)
    #expect(stage(nil).state == .unknown)
    #expect(stage(facts(false, false, false), hasToken: true).state == .noTool)
    #expect(stage(facts(false, true, false)).state == .oldTool)
    #expect(stage(facts(false, true, true)).state == .start)
    #expect(stage(facts(false, true, true), hasToken: true).state == .paste)
    #expect(stage(facts(false, true, true), hasToken: true, isChecking: true).state == .checking)
    #expect(stage(facts(true, true, true, vault: "Shared")).lead.contains("“Shared”"))
    #expect(stage(facts(true, true, true)).lead.contains("the vault you gave it"))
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
