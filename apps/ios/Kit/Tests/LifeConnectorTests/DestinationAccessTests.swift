import Foundation
import LifeSettingsMeta
import LifeWire
import Testing

/// Regression case `destination-access-typed`: the page follows the computer's typed answer, never its caption, and offers
/// a step only for what that step repairs (Android's `DestinationAccessTest`).
private let google = SettingValue.record(["backend": .string("google"), "account": .string("nora@home.example")])

private func line(_ state: DestinationAccess.State, step: String? = nil, value: SettingValue = google)
    -> DestinationAccessLine?
{
    DestinationAccessLine(key: "todoList", value: value, access: DestinationAccess(state, openStep: step))
}

private func access(_ json: String) throws -> DestinationAccess? {
    let row = """
        {"key":"todoList","label":"To-do list","section":"todosAndCalendar","isChanged":true,
        "caption":"Access denied. No list. Calendar allows edits."\(json)}
        """
    return try JSONDecoder().decode(Setting.self, from: Data(row.utf8)).destinationAccess
}

@Test func destinationAccessDecodes() throws {
    let denied = #","destinationAccess":{"state":"reminders_denied","openStep":"permission:reminders"}"#
    #expect(try access(denied) == DestinationAccess(.remindersDenied, openStep: "permission:reminders"))
    #expect(try access(#","destinationAccess":{"state":"a_newer_one"}"#)?.state == .unknown)
    // An older computer sends its caption alone: nothing is read from its words.
    #expect(try access("") == nil)
}

@Test func onlyGooglesOwnStatesOfferItsSignIn() {
    for state in DestinationAccess.State.allCases {
        let fix = line(state, step: "permission:reminders")?.fix
        switch state {
        case .googleSignIn, .googleScope: #expect(fix == .signIn("nora@home.example"))
        case .fullDiskAccess, .remindersMissing, .remindersDenied:
            #expect(fix == .atComputer("permission:reminders"))
            #expect(line(state)?.fix == nil)
        default: #expect(fix == nil)
        }
    }
    // No address to sign in to: none is guessed.
    #expect(line(.googleSignIn, value: .record(["backend": .string("google")]))?.fix == nil)
}

@Test func readingNeverProvesAdding() {
    #expect(DestinationAccess.State.allCases.filter { line($0)?.isWritable == true } == [.calendarEditor])
    #expect(line(.unknown)?.isFlagged == false && line(.readable)?.isFlagged == false)
}

@Test func nothingChosenHasNoAccessToShow() {
    #expect(line(.off) == nil && line(.readable, value: .null) == nil)
    #expect(DestinationAccessLine(key: "todoList", value: google, access: nil)?.detail == "Checking")
}

/// Regression case `destination-access-one-answer`: "Access unverified" stood above what the computer had checked.
@Test func aChosenDestinationSaysItsAccessOnce() throws {
    func lead(_ key: String, _ value: String) throws -> String? {
        let row = """
            {"key":"\(key)","label":"One","section":"todosAndCalendar","isChanged":true,
            "caption":"Access unverified.","value":\(value)}
            """
        return DestinationAccessLine.lead(try JSONDecoder().decode(Setting.self, from: Data(row.utf8)))
    }
    let chosen = #"{"account":"nora@home.example"}"#
    for key in ["todoList", "appointmentsCalendar"] {
        #expect(try lead(key, chosen) == nil)
        #expect(try lead(key, "null") == "Access unverified.")
    }
    #expect(try lead("pastCalendar", chosen) == "Access unverified.")
}
