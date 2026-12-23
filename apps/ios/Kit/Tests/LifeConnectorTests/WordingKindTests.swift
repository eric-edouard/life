import Foundation
import LifeNavigation
import LifeWire
import Testing
import Wire

private func kinds() throws -> [WordingKind] {
    let words =
        #"{"kind":"object","fields":[{"key":"title","label":"Title","required":false,"editor":{"kind":"text"}},{"key":"body","label":"Text","required":false,"editor":{"kind":"text"}}]}"#
    let title =
        #"{"kind":"object","fields":[{"key":"title","label":"Title","required":false,"editor":{"kind":"text"}}]}"#
    let fields = [
        ("calendar", words), ("draftReady", title), ("newer", words), ("answer", words), ("failure", words),
        ("heard", words),
    ].map {
        #"{"key":"\#($0.0)","label":"Newer kind","required":false,"editor":\#($0.1)}"#
    }.joined(separator: ",")
    let view = try SettingsView.parsed(
        """
        {"sections":[],"settings":[{"key":"phone.notificationWording","label":"Notification wording",
        "section":"notifications","control":{"kind":"page","editor":{"kind":"object","fields":[\(fields)]}},
        "default":{},"value":{},"isChanged":false}]}
        """)
    return WordingKind.all(in: view.setting("phone.notificationWording"))
}

/// Every kind Life takes shows, one this app doesn't know under Life's name; a draft's has a title alone.
@Test internal func wordingKindsFollowTheSetting() throws {
    let all = try kinds()
    #expect(all.map(\.id) == ["calendar", "draftReady", "newer", "answer", "failure", "heard"])
    #expect(all.prefix(3).map(\.name) == ["Appointment", "Draft ready", "Newer kind"])
    #expect(all.prefix(3).map(\.hasText) == [true, false, true])
    #expect(all[1].shown(.text, in: nil) == nil)
    #expect(all[2].shown(.title, in: nil) == nil)
}

/// `{original}` shows the usual words, blank words too; his own are kept trimmed, and only the parts he wrote.
@Test internal func wordingShowsAndKeepsHisWords() throws {
    let calendar = try #require(try kinds().first)
    let value = SettingValue.record(["calendar": .record(["body": .string("Heads up: {original}")])])
    #expect(calendar.shown(.text, in: value) == "Heads up: Dentist, Fri 15:00")
    #expect(calendar.shown(.title, in: value) == "Added to your calendar")
    #expect(calendar.hasOwn(in: value) && !calendar.hasOwn(in: .record([:])))
    #expect(calendar.value(title: " Next ", text: "\n") == .record(["title": .string("Next")]))
    #expect(calendar.value(title: "", text: " ") == nil)
}

// Regression case: usual-words-typed-dropped
/// Nothing he typed goes without a word, the example's own words included.
@Test internal func usualWordsTypedOutAreKept() throws {
    let calendar = try #require(try kinds().first)
    #expect(
        calendar.value(title: "Added to your calendar", text: "Dentist, Fri 15:00")
            == .record(["title": .string("Added to your calendar"), "body": .string("Dentist, Fri 15:00")]))
    #expect(calendar.value(title: "{original}", text: "{original}") == nil)
}

/// A draft's title as it is sent: who it is for first, unless his words start with the usual ones.
@Test internal func draftTitleKeepsItsRecipient() throws {
    let draft = try #require(try kinds().first { $0.id == "draftReady" })
    func shown(_ title: String) -> String? {
        draft.shown(.title, in: .record(["draftReady": .record(["title": .string(title)])]))
    }
    #expect(draft.shown(.title, in: nil) == "Draft for Camille is ready")
    #expect(shown("Reply ready") == "Camille · Reply ready")
    #expect(shown("{original} now") == "Draft for Camille is ready now")
}

// Regression case: made-up-notification-words
/// The words shown are the ones the phone writes over the push (`ThreadNotification`, `Appointment`).
@Test internal func usualWordsAreTheOnesSent() throws {
    let all = try kinds()
    func expectSent(_ id: String, _ kind: String, answer: String = "null") throws {
        let read = try ThreadRead.parsed(
            """
            {"matchedEntryId":50,"items":[{"kind":"entry","id":50,"askKey":null,"at":"2026-12-16T10:00:00Z",
            "words":null,"answer":\(answer),"answeredAt":null,"error":null,"follows":null,"handed":[],
            "progress":null,"reactions":[],"refs":[]}]}
            """)
        let sent = try #require(ThreadNotification.of(kind: kind, read: read))
        let shown = try #require(all.first { $0.id == id })
        #expect(shown.usualTitle == sent.title && shown.usualText == sent.body)
    }
    try expectSent("answer", "thread.answered", answer: #""Your train leaves at 14:10""#)
    try expectSent("failure", "thread.failed")
    try expectSent("heard", "thread.heard")
    let dentist = try JSONDecoder.wire.decode(
        Appointment.self,
        from: Data(
            """
            {"appointment":"apt_1","pushId":"0123456789abcdef","title":"Dentist","startsAt":"2026-11-20T15:00:00.000Z",
            "endsAt":"2026-11-20T16:00:00.000Z","allDay":false,"where":null,"link":null,"matterId":null,
            "addedAt":null,"removedAt":null,"from":null}
            """.utf8))
    #expect(all.first?.usualText == dentist.line(in: .gmt))
}

@Test internal func wordingStopsAtLifesLimit() {
    #expect(!WordingKind.isTooLong(String(repeating: "a", count: 240) + "  "))
    #expect(WordingKind.isTooLong(String(repeating: "a", count: 241)))
    #expect(WordingKind.isTooLong(String(repeating: "👋", count: 121)))
}
