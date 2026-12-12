@testable import LifeWire
import Foundation
import Testing

private let utc = TimeZone(identifier: "UTC")!
private let english = Locale(identifier: "en_GB")
/// Thursday 19 November 2026, 18:00 UTC.
private let thursday = Date(timeIntervalSince1970: 1_795_111_200)

private func decision(_ extra: String, group: String = "agent question") throws -> RequestForOwner {
    let json = """
        {"ref":"c1","cardVersion":"0000000000000000","group":"\(group)","title":"t","question":"q","asker":"Codex","openingPart":"now",
         "options":[{"id":"go","label":"Go"},{"id":"stop","label":"Stop"}],"clips":[],"likelyPeople":[],"links":[],
         "deadline":"2026-11-19T18:00:00Z"\(extra)}
        """
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(RequestForOwner.self, from: Data(json.utf8))
}

@Test func aDeadlineIsOneWordingEverywhere() {
    #expect(DeadlineWords.when(thursday, locale: english, timeZone: utc) == "Thu 18:00")
    #expect(DeadlineWords.by(thursday, locale: english, timeZone: utc) == "By Thu 18:00")
    #expect(DeadlineWords.spoken(thursday, locale: english, timeZone: utc) == "Answer by Thursday 18:00")
}

@Test func aRowSaysWhoTheChatThenAVoiceDayThenTheMatterItServes() throws {
    let chat = #","networkIdentity":{"shownName":"~ Idris B.","network":"WhatsApp"},"matter":{"id":"m","name":"Lease"}"#
    #expect(try decision(chat).rowWho() == "~ Idris B., WhatsApp")
    let voice = try decision(#","at":"2026-11-14T10:00:00Z""#, group: "voice")
    #expect(voice.rowWho(locale: english, timeZone: utc) == "A voice, Sat 14 Nov")
    #expect(try decision(#","onMatters":[{"id":"m","name":"Lease"}]"#).rowWho() == "Lease")
    // A your-move card's title is its matter: the row does not say it twice.
    #expect(try decision(#","matter":{"id":"m","name":"t"}"#, group: "your move").rowWho() == nil)
    #expect(try decision("").rowWho() == nil)
}

@Test func aRowsDayIsTodayTomorrowAWeekdayOrADate() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let day = { (hours: Double) in
        DeadlineWords.day(thursday.addingTimeInterval(hours * 3600), now: thursday, calendar: calendar, locale: english)
    }
    // Later this evening is "tonight"; an hour already gone is "today".
    #expect(day(2) == "tonight")
    #expect(day(-2) == "today")
    #expect(day(24) == "tomorrow")
    #expect(day(48) == "Sat")
    #expect(day(24 * 14) == "3 Dec")
    #expect(day(-24) == "18 Nov")
}

@Test func onlyHisOwnStepIsATaskAndAFixNamesItsNetwork() throws {
    #expect(try decision("", group: "your move").isTask)
    #expect(try !decision("").isTask)
    let fix = try JSONDecoder().decode(
        RequestForOwner.self,
        from: Data(
            #"{"ref":"fix:signed-out/line","cardVersion":"0000000000000000","group":"fix","title":"t","question":"q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}"#
                .utf8))
    #expect(fix.signInNetwork == "line")
    #expect(try decision("").signInNetwork == nil)
}

@Test func anAskSaysAnswerByOrWhatItGoesWithAfter() throws {
    #expect(try decision("").deadlineLine(locale: english, timeZone: utc) == "Answer by Thu 18:00")
    #expect(
        try decision(#","onSilence":"go""#).deadlineLine(locale: english, timeZone: utc)
            == "After Thu 18:00 it goes ahead")
    #expect(
        try decision(#","onSilence":"stop""#).deadlineLine(locale: english, timeZone: utc)
            == "After Thu 18:00 it goes with Stop")
    let draft = #","onSilence":"go","draft":{"to":"Hélène"}"#
    #expect(try decision(draft).deadlineLine(locale: english, timeZone: utc) == "Answer by Thu 18:00")
}
