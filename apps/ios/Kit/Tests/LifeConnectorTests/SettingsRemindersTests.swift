import Foundation
import LifeWire
import Testing

@testable import LifeNavigation

private func calendar(_ zone: String) throws -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: zone))
    return calendar
}

private func at(_ day: Int, _ hour: Int, _ calendar: Calendar) throws -> Date {
    try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour)))
}

@Test func tomorrowIsTheNextMorningWhereHeIs() throws {
    for zone in ["Asia/Bangkok", "America/Los_Angeles"] {
        let calendar = try calendar(zone)
        // In the evening; just after midnight, when "tomorrow" is the morning about to come; and early, before eight.
        for (day, hour, back) in [(10, 22, 11), (11, 1, 11), (11, 6, 12)] {
            var reminders = SettingsReminders()
            let tap = try at(day, hour, calendar)
            reminders.putAway("backup", .tomorrow, now: tap, calendar: calendar)
            let morning = try at(back, 8, calendar)
            #expect(reminders.isAway("backup", now: tap))
            #expect(reminders.isAway("backup", now: morning.addingTimeInterval(-1)))
            #expect(!reminders.isAway("backup", now: morning))
        }
    }
}

@Test func aWeekIsSevenDaysAndNeverIsForGood() throws {
    let calendar = try calendar("Europe/Paris")
    let tap = try at(1, 12, calendar)
    var reminders = SettingsReminders()
    reminders.putAway("backup", .inAWeek, now: tap, calendar: calendar)
    reminders.putAway("access", .never, now: tap, calendar: calendar)
    #expect(reminders.isAway("backup", now: try at(8, 11, calendar)))
    #expect(!reminders.isAway("backup", now: try at(8, 12, calendar)))
    #expect(reminders.isAway("access", now: .distantFuture) && reminders.isAway("access", now: .distantPast))
    #expect(!reminders.isAway("pendantFull", now: tap))
    reminders.remindAgain("access")
    #expect(!reminders.isAway("access", now: tap))
}

@Test func noChangeOfClockHidesItForEver() throws {
    let bangkok = try calendar("Asia/Bangkok")
    var reminders = SettingsReminders()
    // Put away while the clock was a year ahead, then set right.
    let ahead = try at(10, 12, bangkok).addingTimeInterval(365 * 24 * 60 * 60)
    reminders.putAway("backup", .inAWeek, now: ahead, calendar: bangkok)
    #expect(!reminders.isAway("backup", now: try at(10, 12, bangkok)))
    // Flown west after his tap: back within the day it was promised for.
    reminders.putAway("access", .tomorrow, now: try at(10, 22, bangkok), calendar: bangkok)
    #expect(!reminders.isAway("access", now: try at(11, 8, try calendar("America/Los_Angeles"))))
}

@Test func itIsKeptAsWritten() {
    var reminders = SettingsReminders()
    reminders.putAway("backup", .inAWeek, now: .now)
    reminders.putAway("access", .never, now: .now)
    let read = SettingsReminders(rawValue: reminders.rawValue)
    #expect(read?.isAway("backup", now: .now) == true && read?.isAway("access", now: .now) == true)
    #expect(SettingsReminders(rawValue: "not ours") == nil)
}

@Test func puttingOneAwayBringsTheNextWithItsMark() {
    let setup = SetupProgress(
        done: 2, left: [ListedSetupStep(id: "power", label: "Never sleep", gain: "x", macStep: "power")])
    var reminders = SettingsReminders()
    func needs(_ setup: SetupProgress? = nil) -> SettingsNeeds {
        SettingsNeeds(all: [.backupStopped, .pendantFull], setup: setup, reminders: reminders, now: .now)
    }
    #expect(needs(setup).marked == .computer)
    reminders.putAway("backup", .tomorrow, now: .now)
    #expect(needs(setup).alerts == [.pendantFull] && needs(setup).marked == .pendant && needs(setup).setup == setup)
    reminders.putAway("pendantFull", .never, now: .now)
    reminders.putAway(SettingsReminders.setup, .never, now: .now)
    // Nothing to show, and still not settled.
    #expect(needs(setup).isEmpty && !needs(setup).isSettled && needs(setup).marked == nil)
    #expect(SettingsNeeds(all: [], setup: SetupProgress(done: 3, left: []), reminders: reminders, now: .now).isSettled)
}

@Test func undoingOneKeepsTheOthersAway() {
    var reminders = SettingsReminders()
    reminders.putAway("backup", .tomorrow, now: .now)
    reminders.putAway("access", .tomorrow, now: .now)
    // What ✕'s Undo does, though another was put away since.
    reminders.remindAgain("backup")
    #expect(!reminders.isAway("backup", now: .now) && reminders.isAway("access", now: .now))
}

@Test func aSolvedProblemEndsAWaitButNotANever() {
    var reminders = SettingsReminders()
    reminders.putAway("backup", .inAWeek, now: .now)
    reminders.putAway("access", .never, now: .now)
    reminders.putAway("pendantFull", .tomorrow, now: .now)
    reminders.putAway("memoryAI", .tomorrow, now: .now)
    reminders.forgetSolved { ["backup", "access"].contains($0) }
    #expect(!reminders.isAway("backup", now: .now) && reminders.isAway("access", now: .now))
    #expect(reminders.isAway("pendantFull", now: .now) && reminders.isAway("memoryAI", now: .now))
    #expect(reminders.back("access", now: .now) == .distantFuture && reminders.back("backup", now: .now) == nil)
}

@Test func aReminderSaysItsDay() throws {
    let calendar = try calendar("Asia/Bangkok")
    // 10 December 2026 is a Thursday.
    let now = try at(10, 22, calendar)
    func words(_ day: Int) throws -> String {
        SettingsReminders.words(until: try at(day, 8, calendar), now: now, calendar: calendar)
    }
    #expect(try words(10) == "You’ll be reminded today")
    #expect(try words(11) == "You’ll be reminded tomorrow")
    #expect(try words(16) == "You’ll be reminded on Wednesday")
    // The same weekday as today would read as today.
    #expect(try words(17) == "You’ll be reminded on 17 December")
    #expect(SettingsReminders.words(until: .distantFuture, now: now) == "You won’t be reminded")
}

@Test func aProblemBackWithinAWeekOfItsFixSaysTheFixDidNotHold() throws {
    let calendar = try calendar("Europe/Paris")
    let fixed = try at(10, 12, calendar)
    var repairs = SettingsRepairs()
    func didNotHold(_ day: Int) throws -> Bool { repairs.didNotHold(.backupStopped, now: try at(day, 12, calendar)) }
    // Solved with no fix of his: nothing to say when it comes back.
    repairs.settle(now: fixed) { _ in true }
    #expect(try !didNotHold(11))
    repairs.open(.backupStopped, now: fixed)
    // Opened, and still broken: his first fix has not failed him yet.
    repairs.settle(now: fixed) { _ in false }
    #expect(try !didNotHold(10))
    repairs.settle(now: fixed) { $0 == "backup" }
    #expect(try didNotHold(11) && !didNotHold(17))
    // Another problem, and a clock set back.
    #expect(!repairs.didNotHold(.accessGone, now: fixed))
    #expect(try !didNotHold(9))
    let read = SettingsRepairs(rawValue: repairs.rawValue)
    #expect(try read?.didNotHold(.backupStopped, now: at(11, 12, calendar)) == true)
    #expect(SettingsRepairs(rawValue: "not ours") == nil)
    // A week on, it is forgotten.
    repairs.settle(now: try at(18, 12, calendar)) { _ in false }
    #expect(repairs == SettingsRepairs())
}

@Test func whatComesAndGoesByItselfWasNeverFixed() {
    let used = SettingsAlert.memoryAIStopped(.usedUp(name: "Claude", until: .distantFuture))
    var repairs = SettingsRepairs()
    for alert in [SettingsAlert.offline, .outOfReach, .pendantFull, used] { repairs.open(alert, now: .now) }
    #expect(repairs == SettingsRepairs())
    // Signed in again, then used up: the same card, another cause.
    repairs.open(.memoryAIStopped(.signedOut(name: "Claude")), now: .now)
    repairs.settle(now: .now) { _ in true }
    #expect(!repairs.didNotHold(used, now: .now))
    #expect(repairs.didNotHold(.memoryAIStopped(.signedOut(name: "Claude")), now: .now))
}
