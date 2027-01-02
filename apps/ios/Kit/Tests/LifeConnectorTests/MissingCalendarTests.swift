@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

// An event card with no calendar to go in: its button chooses one, and only a new tap on the card read again adds it.

private func eventCard(
    missing: String = "", kind: String = "event", version: String = "v1", line: String = "Rowing class · Busy Tue 10:00"
) throws -> RequestForOwner {
    let json =
        #"{"ref":"dec_row","cardVersion":"\#(version)","group":"agent question","title":"Rowing class","question":"Add it?","asker":"agent_service","#
        + #""options":[{"id":"add","label":"Add to calendar","adds":true},{"id":"no","label":"No"}],"clips":[],"likelyPeople":[],"links":[],"#
        + #""needs":[{"kind":"\#(kind)","line":"\#(line)"\#(missing)}]}"#
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

private func option(_ id: String, of card: RequestForOwner) throws -> RequestForOwner.Option {
    try #require(card.options.first { $0.id == id })
}

@Test func anEventWithNoCalendarIsNeverAddedByItsButtonOrItsNotification() throws {
    let card = try eventCard(missing: #","missingCalendar":true"#)
    let (add, no) = (try option("add", of: card), try option("no", of: card))
    #expect(card.needsCalendar(add) && card.answer(add) == nil)
    #expect(!OwnerRequestNotification.isOneTap(add, of: card))
    #expect(!card.options.contains { $0.id == AppPillID.chooseCalendar })

    // His no and his own words still answer.
    #expect(!card.needsCalendar(no) && card.answer(no)?.options == ["no"])
    #expect(OwnerRequestNotification.isOneTap(no, of: card))
    #expect(card.answer(words: "Ask the coach first")?.note == "Ask the coach first")
}

/// Only Life's typed word counts: an older Life sends none, and its line's words decide nothing.
@Test(arguments: ["", #","missingCalendar":false"#, #","missingCalendar":null"#, #","missingCalendar":"true""#])
func withoutLifesTypedWordAddStaysAdd(missing: String) throws {
    let card = try eventCard(missing: missing, line: "Rowing class · Busy Tue 10:00 · No calendar chosen")
    let add = try option("add", of: card)
    #expect(!card.needsCalendar(add))
    #expect(card.answer(add)?.options == ["add"] && OwnerRequestNotification.isOneTap(add, of: card))
}

@Test func onlyAnEventCanMissItsCalendar() throws {
    let card = try eventCard(missing: #","missingCalendar":true"#, kind: "text")
    #expect(!card.needsCalendar(try option("add", of: card)))
}

@Test func theCardReadAgainNamesItsOwnVersionInANewAnswer() throws {
    let after = try eventCard(version: "v2", line: "Rowing class · Busy Tue 10:00 · Calendar: Family")
    #expect(after.answer(try option("add", of: after))?.cardVersion == "v2")
}

@Test func aPlaceNamedLikeItsCalendarIsStillShown() {
    func lines(_ texts: String...) -> [String] {
        NeedRow.eventLines(texts.map { NeedRow(glyph: .note, text: $0) }).map(\.text)
    }
    let event = "Dinner · Busy Fri 19:00 · Calendar: Family"
    #expect(lines(event, "Family", "Reminders: 1 h before") == [event, "Family"])
    // A place the title says is not said twice.
    #expect(lines("Dinner at Main Hall · Busy Fri 19:00", "Main Hall") == ["Dinner at Main Hall · Busy Fri 19:00"])
    #expect(lines("Parents' meeting, 2026-11-19 18:00, Main Hall", "Main Hall").count == 1)
}

@MainActor @Test func hisWordsFollowTheCardThroughTheCalendarChoice() {
    func edit(_ option: String?, _ version: String) -> DraftEdit {
        DraftEdit(
            ref: "dec_row", title: "Rowing class", matter: nil,
            kind: .answeringCard(option: option, label: "Something else"), cardVersion: version)
    }
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit("ask", "v1"))
    cards.setDraftEditWords("Is it indoors?")
    cards.beginDraftEdit(edit(nil, "v1"))
    cards.setDraftEditWords("Ask the coach first")
    cards.choosesCalendar("dec_row", cardVersion: "v1")

    // Read again with no change, they stay where they are.
    cards.cardVersionChanged("dec_row", cardVersion: "v1")
    #expect(cards.draftEditWords() == "Ask the coach first")

    cards.cardVersionChanged("dec_row", cardVersion: "version-2", hasCalendar: true)
    #expect(cards.draftEdit() == nil)
    cards.beginDraftEdit(edit(nil, "version-2"))
    #expect(cards.draftEditWords() == "Ask the coach first")
    cards.beginDraftEdit(edit("ask", "version-2"))
    #expect(cards.draftEditWords() == "Is it indoors?")

    // A later change is not the calendar's: words written for another version stay with it.
    cards.cardVersionChanged("dec_row", cardVersion: "v3", hasCalendar: true)
    cards.beginDraftEdit(edit("ask", "v3"))
    #expect(cards.draftEditWords().isEmpty)
}

@Test func aPickSavedAfterBackStillReadsTheCardAgain() {
    let choosing = CalendarRecheck(isInFront: false, calendar: .null)
    let back = CalendarRecheck(isInFront: true, calendar: .null)
    let saved = CalendarRecheck(isInFront: true, calendar: .string("Family"))
    #expect(back.isDue(after: choosing) && saved.isDue(after: back))
    // Saved while the setting still covers the card: read once, when he is back.
    let savedFirst = CalendarRecheck(isInFront: false, calendar: .string("Family"))
    #expect(!savedFirst.isDue(after: choosing) && saved.isDue(after: savedFirst))
}

@MainActor @Test func wordsLeftWithoutChoosingACalendarNeverFollowAnotherChange() throws {
    let other = try eventCard(
        missing: #","missingCalendar":true"#, version: "v2", line: "Rowing class · Busy Wed 10:00")
    let chosen = try eventCard(version: "v3", line: "Rowing class · Busy Wed 10:00 · Calendar: Family")
    let noEvent = try eventCard(kind: "text")
    #expect(!other.hasCalendar && chosen.hasCalendar && !noEvent.hasCalendar)

    func edit(_ version: String) -> DraftEdit {
        DraftEdit(
            ref: "dec_row", title: "Rowing class", matter: nil,
            kind: .answeringCard(option: nil, label: "Something else"), cardVersion: version)
    }
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit("v1"))
    cards.setDraftEditWords("Ask the coach first")
    cards.choosesCalendar("dec_row", cardVersion: "v1")
    for card in [other, chosen] {
        let version = try #require(card.cardVersion)
        cards.cardVersionChanged("dec_row", cardVersion: version, hasCalendar: card.hasCalendar)
        cards.beginDraftEdit(edit(version))
        #expect(cards.draftEditWords().isEmpty)
    }
}

/// He dictates "Something else", then taps Choose calendar before the words are written (Android's `HiddenAnswerDictationTest`).
@MainActor @Test(arguments: [true, false])
func wordsStillBeingWrittenFollowTheCalendarChoice(landFirst: Bool) {
    func edit(_ version: String) -> DraftEdit {
        DraftEdit(
            ref: "dec_row", title: "Rowing class", matter: nil,
            kind: .answeringCard(option: nil, label: "Something else"), cardVersion: version)
    }
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit("v1"))
    cards.setDraftEditWords("Not yet.")
    cards.choosesCalendar("dec_row", cardVersion: "v1")
    cards.cancelDraftEdit()

    if landFirst { cards.holdTranscript("Ask the coach first", for: edit("v1").composerKey) }
    cards.cardVersionChanged("dec_row", cardVersion: "version-2", hasCalendar: true)
    if !landFirst { cards.holdTranscript("Ask the coach first", for: edit("v1").composerKey) }
    #expect(cards.draftEdit() == nil)
    cards.beginDraftEdit(edit("version-2"))
    #expect(cards.draftEditWords() == "Not yet. Ask the coach first")
}

@MainActor @Test func lateWordsReachOnlyTheVersionTheCalendarMade() {
    func edit(_ version: String) -> DraftEdit {
        DraftEdit(
            ref: "dec_row", title: "Rowing class", matter: nil,
            kind: .answeringCard(option: nil, label: "Something else"), cardVersion: version)
    }
    func chosen() -> ThreadRequests {
        let cards = ThreadRequests(cache: nil)
        cards.choosesCalendar("dec_row", cardVersion: "v1")
        cards.cardVersionChanged("dec_row", cardVersion: "version-2", hasCalendar: true)
        return cards
    }
    // He opened the answer again first: they join what it holds.
    let open = chosen()
    open.beginDraftEdit(edit("version-2"))
    open.setDraftEditWords("Not yet.")
    open.holdTranscript("Ask the coach first", for: edit("v1").composerKey)
    #expect(open.draftEditWords() == "Not yet. Ask the coach first")

    // Another change, a discard or a new pairing ends it.
    let ends: [(ThreadRequests) -> Void] = [
        { $0.cardVersionChanged("dec_row", cardVersion: "v3", hasCalendar: true) },
        { $0.forgetDraftEdit("dec_row") },
        { $0.startOver() },
    ]
    for end in ends {
        let cards = chosen()
        end(cards)
        cards.holdTranscript("Ask the coach first", for: edit("v1").composerKey)
        for version in ["version-2", "v3"] {
            cards.beginDraftEdit(edit(version))
            #expect(cards.draftEditWords().isEmpty)
        }
    }
}

/// His Undo opens the same version again: only what he left there before answering is still in it.
@MainActor @Test func wordsLandingOnceAnsweredAreNotThereAfterUndo() throws {
    func edit(_ version: String, _ option: String? = nil) -> DraftEdit {
        DraftEdit(
            ref: "dec_row", title: "Rowing class", matter: nil,
            kind: .answeringCard(option: option, label: "Something else"), cardVersion: version)
    }
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit("v1"))
    cards.setDraftEditWords("Not yet.")
    cards.choosesCalendar("dec_row", cardVersion: "v1")
    cards.cardVersionChanged("dec_row", cardVersion: "version-2", hasCalendar: true)

    // Until then, a recording that failed is found under the version it was said for, for that answer alone.
    #expect(cards.earlierAnswerKey(edit("version-2").composerKey) == edit("v1").composerKey)
    #expect(cards.earlierAnswerKey(edit("version-2", "ask").composerKey) == edit("v1", "ask").composerKey)
    #expect(cards.earlierAnswerKey(edit("v3").composerKey) == nil)
    // No longer answerable is not answered yet: his answer may be on its way, then refused.
    cards.cardVersionChanged("dec_row", cardVersion: nil)
    #expect(cards.earlierAnswerKey(edit("version-2").composerKey) != nil)

    let shown = RequestThreadItem(requestForOwner: try eventCard(version: "version-2"))
    let no = AnswerRequest(ref: "dec_row", options: ["no"], cardVersion: "version-2")
    cards.keepAnswered(shown, by: no, at: .now, pairing: cards.pairing)
    cards.holdTranscript("Ask the coach first", for: edit("v1").composerKey)
    cards.unsettle("dec_row")
    #expect(cards.earlierAnswerKey(edit("version-2").composerKey) == nil)
    cards.beginDraftEdit(edit("version-2"))
    #expect(cards.draftEditWords() == "Not yet.")
}
