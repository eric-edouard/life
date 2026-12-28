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

/// Regression case `nightly-report-by-email`: a refused email's own tile signs in again, whatever permission Google lists.
@Test func aRefusedReportSignsInAgain() {
    let refused = NightlyReport(
        accounts: [Account(address: ada, canSend: true)], last: .init(state: .failed, at: .now, needsSignIn: true))
    #expect(refused.choices(chosen: ada).map(\.act) == [.signIn(again: true)])
}

/// Regression case `nightly-report-by-email`: a sign-in turns on only the account it made ready, never one held before.
@Test func aSignInReadiesOnlyItsOwnAccount() throws {
    let before = [Account(address: ada, canSend: true), Account(address: bob, canSend: false)]
    let choices = NightlyReport(accounts: before).choices(chosen: nil)
    let bobs = try #require(choices.last)
    #expect(NightlyReport(accounts: before).newlyReady(for: bobs, since: before) == nil)
    let after = [Account(address: ada, canSend: true), Account(address: bob, canSend: true)]
    #expect(NightlyReport(accounts: after).newlyReady(for: bobs, since: before) == bob)
    let connect = try #require(NightlyReport(accounts: []).choices(chosen: nil).first)
    #expect(NightlyReport(accounts: [Account(address: ada, canSend: true)]).newlyReady(for: connect, since: []) == ada)
    // Two at once: which one he meant can't be told.
    #expect(NightlyReport(accounts: after).newlyReady(for: connect, since: []) == nil)
}

/// Regression case `nightly-report-by-email`: "Off" tapped while the read after a sign-in is still going wins over the tap before it.
@Test func aLaterTapDropsTheWaitingOne() throws {
    let none = NightlyReport(accounts: [])
    let signedIn = NightlyReport(accounts: [Account(address: ada, canSend: true)])
    let connect = try #require(none.choices(chosen: nil).first)
    var tap = NightlyReport.WaitingTap()
    tap.hold(connect, over: none)
    let dropped = tap.id
    tap.drop()
    #expect(tap.take(dropped, signedIn) == nil)
    tap.hold(connect, over: none)
    let first = tap.id
    #expect(tap.take(first, signedIn) == ada)
    #expect(tap.take(first, signedIn) == nil)
    // Closed without signing in: over, whoever signs in later.
    tap.hold(connect, over: none)
    let cancelled = tap.id
    #expect(tap.take(cancelled, none) == nil && tap.id == nil)
    #expect(tap.take(cancelled, signedIn) == nil)
    // Closed without signing in, then a second sign-in before the first read is back: the second waits for its own.
    tap.hold(connect, over: none)
    let closed = tap.id
    tap.hold(connect, over: none)
    let second = tap.id
    #expect(tap.take(closed, none) == nil)
    #expect(tap.take(second, signedIn) == ada)
    #expect(tap.id == nil)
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
