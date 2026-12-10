@testable import LifeWire
@testable import LifeMessaging
import Foundation
import Testing

/// A message as a chat page has it: no zone of its own.
private struct Line: RunItem {
    let senderRef: String
    var isOwner: Bool { senderRef == "person:me" }
    let at: Date
    var timeZone: String? = nil
}

private let start = Date(timeIntervalSince1970: 1_794_470_400)  // 2026-11-12T08:00:00Z

private func line(_ who: String, _ minutes: Double, zone: String? = nil) -> Line {
    Line(senderRef: "person:\(who)", at: start.addingTimeInterval(minutes * 60), timeZone: zone)
}

private func calendar(_ zone: String) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: zone)!
    return calendar
}

@Test func aPageRunEndsAfterTwoMinutesOfQuiet() {
    let lines = [line("inf_mai", 0), line("inf_mai", 1.5), line("inf_mai", 4), line("me", 4.5)]
    let places = ChatRuns.of(lines, gap: 120, showsNames: false, calendar: calendar("UTC"))
    #expect(places.map(\.opensRun) == [true, false, true, true])
    #expect(places.map(\.closesRun) == [false, true, true, true])
}

@Test func withNoGapOnlyAnotherSenderOrDayOpensARun() {
    let lines = [line("inf_mai", 0), line("inf_mai", 90), line("me", 91)]
    let places = ChatRuns.of(lines, gap: nil, showsNames: false, calendar: calendar("UTC"))
    #expect(places.map(\.opensRun) == [true, false, true])
}

@Test func aGroupPageNamesItsOneOtherWriterAndAOneToOneNobody() {
    let lines = [line("inf_mai", 0), line("inf_mai", 1), line("me", 2), line("inf_mai", 3)]
    let group = ChatRuns.of(lines, gap: 120, showsNames: true, calendar: calendar("UTC"))
    #expect(group.map(\.senderTone) == [0, nil, nil, 0])
    let oneToOne = ChatRuns.of(lines, gap: 120, showsNames: false, calendar: calendar("UTC"))
    #expect(oneToOne.allSatisfy { $0.senderTone == nil })
}

@Test func aPageBoundsDaysInThePhonesZoneWhenItsItemsHaveNone() {
    // 23:30 and 00:30 in Bangkok (UTC+7): two days there, one in UTC.
    let lines = [line("inf_mai", 8 * 60 + 30), line("inf_mai", 9 * 60 + 30)]
    let bangkok = ChatRuns.of(lines, gap: 120, showsNames: false, calendar: calendar("Asia/Bangkok"))
    #expect(bangkok.map(\.newDay) == [nil, calendar("Asia/Bangkok").startOfDay(for: lines[1].at)])
    #expect(bangkok.map(\.opensRun) == [true, true])
    #expect(ChatRuns.of(lines, gap: 120, showsNames: false, calendar: calendar("UTC")).map(\.newDay) == [nil, nil])
}

@Test func eachItemsOwnZoneBoundsItsDay() {
    let lines = [8 * 60 + 30, 9 * 60 + 30].map { line("inf_mai", $0, zone: "Asia/Bangkok") }
    let places = ChatRuns.of(lines, gap: nil, showsNames: false, calendar: calendar("UTC"))
    #expect(places.map(\.newDay) == [nil, calendar("Asia/Bangkok").startOfDay(for: lines[1].at)])
}
