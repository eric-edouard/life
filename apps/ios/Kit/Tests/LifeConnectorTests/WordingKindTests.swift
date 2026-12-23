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
    let fields = [("calendar", words), ("draftReady", title), ("newer", words)].map {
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
    #expect(all.map(\.id) == ["calendar", "draftReady", "newer"])
    #expect(all.map(\.name) == ["Appointment", "Draft ready", "Newer kind"])
    #expect(all.map(\.hasText) == [true, false, true])
    #expect(all[1].shown(.text, in: nil) == nil)
    #expect(all[2].shown(.title, in: nil) == nil)
}

/// `{original}` shows the usual words, blank words too; his own are kept trimmed, and only the parts he wrote.
@Test internal func wordingShowsAndKeepsHisWords() throws {
    let calendar = try #require(try kinds().first)
    let value = SettingValue.record(["calendar": .record(["body": .string("Heads up: {original}")])])
    #expect(calendar.shown(.text, in: value) == "Heads up: Dentist at 15:00")
    #expect(calendar.shown(.title, in: value) == "Soon")
    #expect(calendar.hasOwn(in: value) && !calendar.hasOwn(in: .record([:])))
    #expect(calendar.value(title: " Next ", text: "\n") == .record(["title": .string("Next")]))
    #expect(calendar.value(title: "", text: " ") == nil)
}

/// The example's own words are never kept as his: every appointment would say the example's.
@Test internal func usualWordsTypedOutStayUsual() throws {
    let calendar = try #require(try kinds().first)
    #expect(calendar.value(title: "Soon", text: "Dentist at 15:00") == nil)
    #expect(calendar.value(title: "{original}", text: "{original}") == nil)
}

@Test internal func wordingStopsAtLifesLimit() {
    #expect(!WordingKind.isTooLong(String(repeating: "a", count: 240) + "  "))
    #expect(WordingKind.isTooLong(String(repeating: "a", count: 241)))
    #expect(WordingKind.isTooLong(String(repeating: "👋", count: 121)))
}
