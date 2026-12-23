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

@Test func puttingOneAwayBringsTheNextAndKeepsItsMark() {
    let step = SetupStep(id: "power", name: "Never sleep", gain: "x", landing: .computerStep("power"), wayOut: nil)
    let setup = SetupProgress(done: 2, left: [step])
    var reminders = SettingsReminders()
    func needs(_ setup: SetupProgress? = nil) -> SettingsNeeds {
        SettingsNeeds(all: [.backupStopped, .pendantFull], setup: setup, reminders: reminders, now: .now)
    }
    reminders.putAway("backup", .tomorrow, now: .now)
    #expect(needs(setup).alerts == [.pendantFull] && needs(setup).setup == setup)
    #expect(needs(setup).marked == [.computer, .pendant] && needs(setup).away == ["Backup"])
    reminders.putAway("pendantFull", .never, now: .now)
    reminders.putAway(SettingsReminders.setup, .never, now: .now)
    #expect(needs(setup).isEmpty && needs(setup).away == ["Backup", "Pendant", "Setup"])
    // Setup done: nothing of it is away any more.
    #expect(needs(SetupProgress(done: 3, left: [])).away == ["Backup", "Pendant"])
}
