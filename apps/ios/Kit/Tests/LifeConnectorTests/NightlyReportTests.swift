@testable import LifeWire
import Foundation
import Testing

private let ada = "ada@example.com"
private let bob = "bob@example.com"
private typealias Account = NightlyReport.Account

/// Regression case `nightly-report-by-email`: each way to get it, and what a tap on it does.
@Test func nightlyReportChoices() {
    let ready = NightlyReport(accounts: [Account(address: ada, canSend: true), Account(address: bob, canSend: false)])
    #expect(ready.choices(chosen: nil).map(\.act) == [.turnOn(ada), .signIn(again: true)])
    #expect(ready.choices(chosen: ada).map(\.isChosen) == [true, false])
    #expect(ready.choices(chosen: ada).first?.act == .nothing)
    // An account he signed out of stays shown while the report goes to it.
    let gone = ready.choices(chosen: "cam@example.com")
    #expect(gone.first?.isChosen == true && gone.first?.act == .signIn(again: true) && gone.count == 3)
    #expect(NightlyReport(accounts: []).choices(chosen: nil).map(\.act) == [.signIn(again: false)])
    // Google unread is never "connect Google".
    #expect(NightlyReport(accounts: nil).choices(chosen: nil).map(\.act) == [.nothing])
    #expect(NightlyReport(accounts: nil).choices(chosen: ada).map(\.isChosen) == [true])
}

@Test func nightlyReportStanding() throws {
    let now = try Date("2026-12-28T09:00:00Z", strategy: .iso8601)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    func standing(_ last: NightlyReport.Last?, canSend: Bool = true) -> (words: String, isFlagged: Bool) {
        NightlyReport(accounts: [Account(address: ada, canSend: canSend)], last: last)
            .standing(chosen: ada, now: now, calendar: calendar)
    }
    #expect(standing(nil).words == "First one tomorrow morning")
    #expect(standing(.init(state: .sent, at: now.addingTimeInterval(-3600))).words.hasPrefix("Last sent today, "))
    #expect(standing(.init(state: .sent, at: now.addingTimeInterval(-86400))).words.hasPrefix("Last sent yesterday, "))
    #expect(standing(.init(state: .failed, at: now)).isFlagged)
    #expect(standing(.init(state: .failed, at: now, needsSignIn: true)).words == "Google needs you to sign in again.")
    #expect(standing(nil, canSend: false).isFlagged)
    #expect(!standing(.init(state: .unsure, at: now)).isFlagged)
}
