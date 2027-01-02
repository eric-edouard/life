@testable import LifeSettingsMeta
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

/// The backup's fix opened on the 10th, and what a read says of it on each day after.
private func repairs(_ reads: [(day: Int, SolvedNow.Standing?)], _ calendar: Calendar) throws -> SettingsRepairs {
    var repairs = SettingsRepairs()
    repairs.open(.backupStopped, now: try at(10, 12, calendar))
    for (day, standing) in reads { repairs.settle(now: try at(day, 12, calendar)) { _ in standing } }
    return repairs
}

@Test func aProblemBackWithinAWeekOfItsFixSaysTheFixDidNotHold() throws {
    let calendar = try calendar("Europe/Paris")
    func didNotHold(_ repairs: SettingsRepairs, _ day: Int) throws -> Bool {
        repairs.didNotHold(.backupStopped, now: try at(day, 12, calendar))
    }
    // Solved with no fix of his: nothing to say when it comes back.
    var none = SettingsRepairs()
    none.settle(now: try at(10, 12, calendar)) { _ in .working }
    #expect(try !didNotHold(none, 11))
    // Opened, and still broken: his first fix has not failed him yet.
    #expect(try !didNotHold(repairs([(10, nil)], calendar), 11))
    let worked = try repairs([(10, .working)], calendar)
    #expect(try didNotHold(worked, 11) && !didNotHold(worked, 17))
    // Another problem, and a clock set back.
    #expect(try !worked.didNotHold(.accessGone, now: at(11, 12, calendar)) && !didNotHold(worked, 9))
    let read = try #require(SettingsRepairs(rawValue: worked.rawValue))
    #expect(try didNotHold(read, 11) && SettingsRepairs(rawValue: "not ours") == nil)
    // A week on, it is forgotten.
    #expect(try repairs([(10, .working), (18, nil)], calendar) == SettingsRepairs())
}

@Test func turnedOffAfterItsFixAndOnAgainIsNoFailedFix() throws {
    let calendar = try calendar("Europe/Paris")
    #expect(try repairs([(10, .off)], calendar) == SettingsRepairs())
    #expect(try repairs([(10, .working), (11, .off), (12, .working)], calendar) == SettingsRepairs())
}

@Test func theWeekStartsAtHisTapHoweverLateItIsNoticed() throws {
    let calendar = try calendar("Europe/Paris")
    let late = try repairs([(16, .working)], calendar)
    #expect(try late.didNotHold(.backupStopped, now: at(16, 13, calendar)))
    #expect(try !late.didNotHold(.backupStopped, now: at(18, 12, calendar)))
}

@Test func whatRecoveredLongAfterWasNotHisFix() throws {
    let calendar = try calendar("Europe/Paris")
    #expect(try repairs([(20, .working)], calendar) == SettingsRepairs())
}

@Test func anotherComputerStartsWithNoFixes() throws {
    let suite = "settings.repairs.tests"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(SettingsRepairs().rawValue, forKey: SettingsRepairs.key)
    SettingsRepairs.startOver(in: defaults)
    #expect(defaults.string(forKey: SettingsRepairs.key) == nil)
}

@Test func anotherComputerStartsWithNoReminders() throws {
    let suite = "settings.reminders.tests"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var reminders = SettingsReminders()
    reminders.putAway("backup", .never, now: .now)
    defaults.set(reminders.rawValue, forKey: SettingsReminders.key)
    SettingsReminders.startOver(in: defaults)
    #expect(defaults.string(forKey: SettingsReminders.key) == nil)
    let after = defaults.string(forKey: SettingsReminders.key).flatMap(SettingsReminders.init) ?? SettingsReminders()
    #expect(!after.isAway("backup", now: .now))
}

@Test func whatComesAndGoesByItselfWasNeverFixed() {
    let used = SettingsAlert.memoryAIStopped(.usedUp(name: "Claude", until: .distantFuture))
    var repairs = SettingsRepairs()
    for alert in [SettingsAlert.offline, .outOfReach, .pendantFull, used] { repairs.open(alert, now: .now) }
    #expect(repairs == SettingsRepairs())
    // Signed in again, then used up: the same card, another cause.
    repairs.open(.memoryAIStopped(.signedOut(name: "Claude")), now: .now)
    repairs.settle(now: .now) { _ in .working }
    #expect(!repairs.didNotHold(used, now: .now))
    #expect(repairs.didNotHold(.memoryAIStopped(.signedOut(name: "Claude")), now: .now))
}
