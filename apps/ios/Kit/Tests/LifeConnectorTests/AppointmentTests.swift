@testable import LifeNotifications
@testable import LifeWire
import Foundation
import LifeNavigation
import Testing
import UserNotifications
import Wire

private func decoded<V: Decodable>(_ type: V.Type, _ text: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(text.utf8))
}

/// An appointment as the wire carries it: the made-up dinner, a field of it replaced by `swap` (its old text, its new).
private func dinner(swapping swap: (String, String)? = nil) throws -> Appointment {
    var text =
        #"{"appointment":"apt_000000000001","pushId":"0123456789abcdef","title":"Dinner with Camille","#
        + #""startsAt":"2026-11-20T19:00:00.000Z","endsAt":"2026-11-20T21:00:00.000Z","allDay":false,"#
        + #""where":"Chez Lou","link":null,"matterId":"matter_mum60","addedAt":"2026-11-18T10:00:00.000Z","#
        + #""removedAt":null,"from":{"at":"2026-11-18T09:58:00.000Z","chat":"!room:life.test","#
        + #""message":"msg:whatsapp|m1","text":"Friday 8pm at Chez Lou?","#
        + #""sender":{"kind":"person","name":"Camille Test","ref":"person:test-camille"}}}"#
    if let swap { text = text.replacingOccurrences(of: swap.0, with: swap.1) }
    return try decoded(Appointment.self, text)
}

@Test func theEventSheetsReadDecodesAsLifeWroteIt() throws {
    let added = try decoded(Appointment.self, wireText("life/read_life_calendar_appointment.json"))
    #expect(added.title == "Coffee with Kit" && added.link == "https://meet.example.com/kit-lou")
    #expect(!added.isRemoved && added.from == nil && added.start != nil)
    let removed = try decoded(Appointment.self, wireText("life/read_life_calendar_appointment_removed.json"))
    #expect(removed.isRemoved && removed.appointment == added.appointment)
    #expect(
        try decoded(AppointmentChange.self, wireText("life/remove_or_restore_life_appointment_removed.json")).result
            == .removed)
    let failed = try decoded(AppointmentChange.self, wireText("life/remove_or_restore_life_appointment_failed.json"))
    #expect(failed.result == .failed && failed.reason != nil)
    // The message it came from, with its sender as a party.
    let quoted = try dinner().from
    #expect(quoted?.sender?.name == "Camille Test" && quoted?.message == "msg:whatsapp|m1")
}

@Test func itsWordsAreItsDayAndTimeWhereThePhoneIs() throws {
    let paris = try #require(TimeZone(identifier: "Europe/Paris"))
    #expect(try dinner().line(in: paris) == "Dinner with Camille, Fri 20:00")
    #expect(try dinner().when(in: paris) == "Fri 20 Nov, 20:00")
    // An all-day one is its own day, wherever the phone is.
    let trip = try dinner(
        swapping: (
            #""startsAt":"2026-11-20T19:00:00.000Z","endsAt":"2026-11-20T21:00:00.000Z","allDay":false"#,
            #""startsAt":"2026-11-20","endsAt":"2026-11-23","allDay":true"#
        ))
    let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
    #expect(trip.line(in: tokyo) == "Dinner with Camille, Fri" && trip.when(in: tokyo) == "All day, Fri 20 Nov")
    #expect(try dinner().calendarURL()?.scheme == "calshow")
}

@Test func anAllDayOneOpensCalendarOnItsOwnDayWherePhoneIsAndAnOffsetIsRead() throws {
    let trip = try dinner(
        swapping: (
            #""startsAt":"2026-11-20T19:00:00.000Z","endsAt":"2026-11-20T21:00:00.000Z","allDay":false"#,
            #""startsAt":"2026-11-20","endsAt":"2026-11-23","allDay":true"#
        ))
    let la = try #require(TimeZone(identifier: "America/Los_Angeles"))
    // Midnight of 20 Nov in Los Angeles (UTC-8) is 08:00 UTC; UTC's midnight would open the 19th there.
    let midnight = Date(timeIntervalSince1970: 1_795_132_800 + 8 * 3600)
    #expect(trip.calendarURL(in: la)?.absoluteString == "calshow:\(Int(midnight.timeIntervalSinceReferenceDate))")
    let offset = try dinner(swapping: ("2026-11-20T19:00:00.000Z", "2026-11-20T20:00:00.000+01:00"))
    #expect(offset.start == (try dinner()).start)
}

@Test func removeFromItsNotificationSaysHowItWent() throws {
    let line = try dinner().line(in: .gmt)
    let removed = try wireText("life/remove_or_restore_life_appointment_removed.json")
    #expect(throws: Never.self) { try AppointmentChange.checked(removed, isOn: false) }
    #expect(CalendarNotification.afterRemove(isRemoved: true, line: line) == ("Removed from your calendar", line))
    // Life's refusal, or an answer that is not his act's: failed, with Life's reason; nothing changed.
    #expect(throws: MCPError.failed("gog calendar delete: offline")) {
        try AppointmentChange.checked(try wireText("life/remove_or_restore_life_appointment_failed.json"), isOn: false)
    }
    #expect(throws: MCPError.self) { try AppointmentChange.checked(removed, isOn: true) }
    #expect(
        CalendarNotification.afterRemove(isRemoved: false, line: line)
            == ("Not removed", "Your computer did not answer. Open Life to try again."))
    #expect(CalendarNotification.actions.map(\.identifier) == ["remove", "openInCalendar"])
}

@Test internal func openInCalendarFallsBackWithReasonWhenAppointmentReadFails() throws {
    let ok: Appointment = try dinner()
    let paris: TimeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    #expect(AppointmentOpenResult.of(.success(ok), zone: paris) == .open(try #require(ok.calendarURL(in: paris))))

    let fallbackDate = Date(timeIntervalSince1970: 1_795_132_800)
    let failed = AppointmentOpenResult.of(.failure(.unreachable), fallbackDate: fallbackDate)
    guard case let .fallback(title, message, url) = failed else {
        Issue.record("expected fallback when appointment read fails")
        return
    }
    #expect(title == "Couldn’t open appointment")
    #expect(!message.isEmpty)
    #expect(url?.absoluteString == "calshow:\(Int(fallbackDate.timeIntervalSinceReferenceDate))")

    let unparseable: Appointment = try dinner(swapping: ("2026-11-20T19:00:00.000Z", "not-a-date"))
    guard case let .fallback(_, why, defaultURL) = AppointmentOpenResult.of(.success(unparseable)) else {
        Issue.record("expected fallback when appointment has no valid start time")
        return
    }
    #expect(why == "This appointment has no valid start time.")
    #expect(defaultURL?.scheme == "calshow")
}
