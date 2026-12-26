import EventKit
import Foundation
import LifeReminderKit

// `life-eventkit reminders`: EventKit writes (create, update, done, undone, delete) and the six
// private ReminderKit actions (recently_deleted, restore_reminder, assign_section, set_urgent,
// add_url_attachments, add_subtasks). Runs inside Life.app's helper so Reminders shares Life's TCC grant.

private struct RecurrenceSpec: Decodable {
    let frequency: String
    let interval: Int?
    let daysOfWeek: [Int]?
    let weekNumbers: [Int]?
    let daysOfMonth: [Int]?
    let monthsOfYear: [Int]?
    let daysOfYear: [Int]?
    let weeksOfYear: [Int]?
    let setPositions: [Int]?
    let count: Int?
    let end: String?
}

private struct ReminderCommand: Decodable {
    let action: String
    let id: String?
    let title: String?
    let list: String?
    let listId: String?
    let notes: String?
    let due: String?
    let clearDue: Bool?
    let allDay: Bool?
    let alarm: String?
    let priority: Int?
    let recurrence: RecurrenceSpec?
    let clearRecurrence: Bool?
}

@MainActor private let localDateTime: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = TimeZone.current
    f.dateFormat = "yyyy-MM-dd HH:mm"
    return f
}()

@MainActor private let localDateTimeT: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = TimeZone.current
    f.dateFormat = "yyyy-MM-dd'T'HH:mm"
    return f
}()

@MainActor private let localDateTimeSec: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = TimeZone.current
    f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    return f
}()

@MainActor private var gregorianLocalCalendar: Calendar {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone.current
    return cal
}

@MainActor private func parseLocalDate(_ s: String) -> Date? {
    if let d = localDateTime.date(from: s) { return d }
    if let d = localDateTimeT.date(from: s) { return d }
    if let d = localDateTimeSec.date(from: s) { return d }
    if let d = isoDay.date(from: s) { return d }
    return instant(s)
}

@MainActor private func remindersAccess() async {
    do {
        let granted = try await store.requestFullAccessToReminders()
        if !granted {
            fail("no access to Reminders: allow Life in System Settings > Privacy & Security > Reminders")
        }
    } catch {
        fail("reminders access: \(error.localizedDescription)")
    }
}

private func normalizeListId(_ raw: String) -> String {
    raw.trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(
            of: "^x-apple-reminderkit://REMCDList/", with: "", options: [.regularExpression, .caseInsensitive])
}

@MainActor private func findReminderCalendar(name: String? = nil, listId: String? = nil) -> EKCalendar {
    let calendars = store.calendars(for: .reminder)
    if let rawId = listId, !rawId.isEmpty {
        let wanted = normalizeListId(rawId)
        let matches = calendars.filter {
            normalizeListId($0.calendarIdentifier).caseInsensitiveCompare(wanted) == .orderedSame
        }
        if matches.count == 1 { return matches[0] }
        if matches.count > 1 { fail("multiple reminder lists match id \(wanted)") }
        if name == nil || name?.isEmpty == true { fail("reminder list not found for id \(wanted)") }
    }
    guard let name, !name.isEmpty else {
        guard let fallback = store.defaultCalendarForNewReminders() else {
            fail("no default Reminders list found")
        }
        return fallback
    }
    let matches = calendars.filter { $0.title == name }
    if matches.count == 1 { return matches[0] }
    if matches.count > 1 { fail("multiple reminder lists named \(name)") }
    fail("reminder list not found: \(name)")
}

@MainActor private func findReminder(id: String) -> EKReminder {
    if let item = store.calendarItem(withIdentifier: id) as? EKReminder {
        return item
    }
    let ext = store.calendarItems(withExternalIdentifier: id).compactMap { $0 as? EKReminder }
    if let first = ext.first { return first }
    fail("reminder not found: \(id)")
}

private func isLocationAlarm(_ alarm: EKAlarm) -> Bool {
    alarm.structuredLocation != nil || alarm.proximity != .none
}

@MainActor private func buildRecurrenceRule(_ spec: RecurrenceSpec) -> EKRecurrenceRule? {
    let freq: EKRecurrenceFrequency
    switch spec.frequency {
    case "daily": freq = .daily
    case "weekly": freq = .weekly
    case "monthly": freq = .monthly
    case "yearly": freq = .yearly
    default: return nil
    }
    let interval = spec.interval ?? 1
    guard interval > 0 else { return nil }

    var daysOfWeek: [EKRecurrenceDayOfWeek]?
    if let days = spec.daysOfWeek {
        guard !days.isEmpty, days.allSatisfy({ 1...7 ~= $0 }) else { return nil }
        var weekNumbers: [Int]?
        if let numbers = spec.weekNumbers, !numbers.isEmpty {
            guard numbers.count == days.count else { return nil }
            let bounds: ClosedRange<Int>
            switch freq {
            case .monthly: bounds = -5...5
            case .yearly: bounds = -53...53
            default:
                guard numbers.allSatisfy({ $0 == 0 }) else { return nil }
                bounds = 0...0
            }
            guard numbers.allSatisfy({ $0 == 0 || bounds ~= $0 }) else { return nil }
            weekNumbers = numbers
        }
        let mapped = days.enumerated().compactMap { index, day -> EKRecurrenceDayOfWeek? in
            guard let weekday = EKWeekday(rawValue: day) else { return nil }
            let number = weekNumbers?[index] ?? 0
            return number == 0
                ? EKRecurrenceDayOfWeek(weekday) : EKRecurrenceDayOfWeek(dayOfTheWeek: weekday, weekNumber: number)
        }
        guard mapped.count == days.count else { return nil }
        daysOfWeek = mapped
    }

    let daysOfMonth: [NSNumber]? = spec.daysOfMonth.flatMap { days in
        guard !days.isEmpty, days.allSatisfy({ $0 != 0 && -31...31 ~= $0 }) else { return nil }
        return days.map { NSNumber(value: $0) }
    }
    if spec.daysOfMonth != nil && daysOfMonth == nil { return nil }

    var end: EKRecurrenceEnd?
    if let endStr = spec.end {
        guard spec.count == nil, let endDate = parseLocalDate(endStr) else { return nil }
        end = EKRecurrenceEnd(end: endDate)
    } else if let count = spec.count {
        guard count > 0 else { return nil }
        end = EKRecurrenceEnd(occurrenceCount: count)
    }

    return EKRecurrenceRule(
        recurrenceWith: freq,
        interval: interval,
        daysOfTheWeek: daysOfWeek,
        daysOfTheMonth: daysOfMonth,
        monthsOfTheYear: spec.monthsOfYear?.map { NSNumber(value: $0) },
        weeksOfTheYear: spec.weeksOfYear?.map { NSNumber(value: $0) },
        daysOfTheYear: spec.daysOfYear?.map { NSNumber(value: $0) },
        setPositions: spec.setPositions?.map { NSNumber(value: $0) },
        end: end
    )
}

@MainActor private func applyFields(_ reminder: EKReminder, _ cmd: ReminderCommand) {
    if let t = cmd.title { reminder.title = t }
    if let list = cmd.list {
        reminder.calendar = findReminderCalendar(name: list, listId: cmd.listId)
    } else if let listId = cmd.listId {
        reminder.calendar = findReminderCalendar(listId: listId)
    }
    if let notes = cmd.notes {
        reminder.notes = notes.isEmpty ? nil : notes
    }
    if let priority = cmd.priority {
        reminder.priority = priority
    }
    if cmd.clearDue == true {
        reminder.dueDateComponents = nil
    } else if let dueStr = cmd.due, !dueStr.isEmpty {
        guard let date = parseLocalDate(dueStr) else { fail("invalid due date: \(dueStr)") }
        // Mirror Reminders.app's save path: omit .timeZone from dueDateComponents and set reminder.timeZone
        // explicitly so CloudKit accepts the dueDate update.
        let comps: Set<Calendar.Component> =
            cmd.allDay == true ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute, .second]
        reminder.dueDateComponents = gregorianLocalCalendar.dateComponents(comps, from: date)
        reminder.timeZone = TimeZone.current
    }
    if cmd.clearRecurrence == true {
        reminder.recurrenceRules = nil
    } else if let spec = cmd.recurrence {
        guard let rule = buildRecurrenceRule(spec) else { fail("invalid recurrence rule") }
        reminder.recurrenceRules = [rule]
    }
    if let alarmStr = cmd.alarm, !alarmStr.isEmpty {
        guard let alarmDate = parseLocalDate(alarmStr) else { fail("invalid alarm date: \(alarmStr)") }
        let kept = (reminder.alarms ?? []).filter(isLocationAlarm)
        reminder.alarms = kept + [EKAlarm(absoluteDate: alarmDate)]
    }
}

private let privateActions: Set<String> = [
    "recently_deleted",
    "restore_reminder",
    "assign_section",
    "set_urgent",
    "add_url_attachments",
    "add_subtasks",
]

@MainActor func runReminders() async {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard !input.isEmpty else { fail("reminders command requires JSON on stdin") }
    guard input.count <= 1_048_576 else { fail("reminders command input too large") }

    let cmd: ReminderCommand
    do {
        cmd = try JSONDecoder().decode(ReminderCommand.self, from: input)
    } catch {
        fail("invalid reminders JSON: \(error.localizedDescription)")
    }

    await remindersAccess()

    if privateActions.contains(cmd.action) {
        let out = LifeReminderKitRun(input)
        FileHandle.standardOutput.write(out)
        do {
            if let dict = try JSONSerialization.jsonObject(with: out) as? [String: Any],
                (dict["status"] as? String) == "error"
            {
                if let msg = dict["message"] as? String {
                    FileHandle.standardError.write(Data("\(msg)\n".utf8))
                }
                exit(1)
            }
        } catch {
            // Non-JSON or unreadable output from LifeReminderKit was already written to stdout.
        }
        return
    }

    switch cmd.action {
    case "create":
        guard let title = cmd.title, !title.isEmpty else { fail("title is required for create") }
        let reminder = EKReminder(eventStore: store)
        reminder.title = title
        if cmd.list == nil && cmd.listId == nil {
            reminder.calendar = findReminderCalendar()
        }
        applyFields(reminder, cmd)
        do {
            try store.save(reminder, commit: true)
            emit(["status": "ok", "id": reminder.calendarItemIdentifier, "title": reminder.title ?? ""])
        } catch {
            fail("create: \(error.localizedDescription)")
        }

    case "update":
        guard let id = cmd.id, !id.isEmpty else { fail("id is required for update") }
        let reminder = findReminder(id: id)
        applyFields(reminder, cmd)
        do {
            try store.save(reminder, commit: true)
            emit(["status": "ok", "id": reminder.calendarItemIdentifier])
        } catch {
            fail("update: \(error.localizedDescription)")
        }

    case "done":
        guard let id = cmd.id, !id.isEmpty else { fail("id is required for done") }
        let reminder = findReminder(id: id)
        reminder.isCompleted = true
        do {
            try store.save(reminder, commit: true)
            emit(["status": "ok", "id": id])
        } catch {
            fail("done: \(error.localizedDescription)")
        }

    case "undone":
        guard let id = cmd.id, !id.isEmpty else { fail("id is required for undone") }
        let reminder = findReminder(id: id)
        reminder.isCompleted = false
        reminder.completionDate = nil
        do {
            try store.save(reminder, commit: true)
            emit(["status": "ok", "id": id])
        } catch {
            fail("undone: \(error.localizedDescription)")
        }

    case "delete":
        guard let id = cmd.id, !id.isEmpty else { fail("id is required for delete") }
        let reminder = findReminder(id: id)
        do {
            try store.remove(reminder, commit: true)
            emit(["status": "ok", "id": id])
        } catch {
            fail("delete: \(error.localizedDescription)")
        }

    default:
        fail("unknown reminders action: \(cmd.action)")
    }
}
