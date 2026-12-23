@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing

@Test func composingStartsOnFocusedTextOrDictation() {
    #expect(!Composer.isComposing(isDictating: false, isFocused: true, text: ""))
    #expect(!Composer.isComposing(isDictating: false, isFocused: false, text: "Draft"))
    #expect(Composer.isComposing(isDictating: false, isFocused: true, text: "H"))
    #expect(Composer.isComposing(isDictating: true, isFocused: false, text: ""))
}

/// Stop while Life answers with nothing written or attached; anything in the field makes it Send, which steers.
@Test func theComposersKeysAreStopOnlyWhileLifeAnswersAndTheFieldIsEmpty() {
    func keys(working: Bool = true, draft: Bool = false, _ text: String = "", files: [Bool] = [], takes: Bool = true)
        -> Composer.Keys
    {
        Composer.keys(isWorking: working, isEditingDraft: draft, text: text, filesUp: files, takesFiles: takes)
    }
    #expect(keys() == .stop)
    #expect(keys("Skip Friday") == .send(isLit: true))
    #expect(keys("  ") == .send(isLit: false))
    #expect(keys(working: false) == .send(isLit: false))
    #expect(keys(draft: true) == .send(isLit: false))
    // Files: lit once every one is up, words or not.
    #expect(keys(files: [true, false]) == .send(isLit: false))
    #expect(keys(files: [true, true]) == .send(isLit: true))
    #expect(keys("Look", files: [false]) == .send(isLit: false))
    // A send that takes no files (a matter's conversation) is lit by its words alone.
    #expect(keys("Look", files: [false], takes: false) == .send(isLit: true))
    // An unresolved or offline overlay keeps Send unlit even with typed text or uploaded files, unless editing a draft.
    #expect(
        Composer.keys(
            isWorking: false, isEditingDraft: false, text: "Look", filesUp: [true], takesFiles: true, canSend: false)
            == .send(isLit: false))
    #expect(
        Composer.keys(
            isWorking: false, isEditingDraft: true, text: "Look", filesUp: [], takesFiles: false, canSend: false)
            == .send(isLit: true))
}

@Test func theWordsTakeTheirOwnRowOnceHeIsInTheFieldHoldsWordsOrDictatesWithLivePreview() {
    #expect(!Composer.isStacked(showsDictationPreview: false, isFocused: false, text: ""))
    #expect(Composer.isStacked(showsDictationPreview: false, isFocused: true, text: ""))
    #expect(Composer.isStacked(showsDictationPreview: false, isFocused: false, text: "Hi"))
    #expect(Composer.isStacked(showsDictationPreview: true, isFocused: false, text: ""))
}

@Test func promptSuggestionOffersWhenEmptyAndAcceptsOnLeadingSpace() throws {
    #expect(
        Composer.offeredPromptSuggestion("  Book the morning one  ", text: "", canOffer: true) == "Book the morning one"
    )
    #expect(Composer.offeredPromptSuggestion("Book the morning one", text: "H", canOffer: true) == nil)
    #expect(Composer.offeredPromptSuggestion("Book the morning one", text: "", canOffer: false) == nil)
    #expect(Composer.offeredPromptSuggestion("   ", text: "", canOffer: true) == nil)

    #expect(
        Composer.acceptingPromptSuggestion(
            old: "", new: " ", suggestion: "  Book the morning one  ", isDictating: false
        ) == "Book the morning one"
    )
    // Non-space input, non-empty prior text, or active dictation never triggers accept.
    #expect(Composer.acceptingPromptSuggestion(old: "", new: "B", suggestion: "Book", isDictating: false) == nil)
    #expect(Composer.acceptingPromptSuggestion(old: "B", new: "B ", suggestion: "Book", isDictating: false) == nil)
    #expect(Composer.acceptingPromptSuggestion(old: "", new: " ", suggestion: "Book", isDictating: true) == nil)
    #expect(Composer.acceptingPromptSuggestion(old: "", new: " ", suggestion: nil, isDictating: false) == nil)

    // ThreadRead decodes optional promptSuggestion.
    let raw = #"{"items":[],"version":"v1","promptSuggestion":{"entry":42,"text":"Send the PDF"}}"#
    let read = try ThreadRead.parsed(raw)
    #expect(read.promptSuggestion == ThreadRead.PromptSuggestion(entry: 42, text: "Send the PDF"))
}

/// Regression case `people-walk-keeps-its-place`: going through guessed people, the card shown can be replaced by a
/// newer one that is not in the list he opened; the walk's place and its "2 of 4" stay, and the next one still comes.
@Test func goingThroughPeopleKeepsItsPlaceWhenTheCardShownIsReplaced() throws {
    let refs = ["dec_a", "dec_b", "dec_c", "dec_d"]
    var open: Set = ["dec_b", "dec_d"]
    var walk = try #require(CardWalk(refs, isOpen: open.contains))
    #expect(walk.ref == "dec_b" && walk.counter == "2 of 4")
    // He answers; Life replaces dec_b by dec_b2, which the list never held.
    open = ["dec_b2", "dec_d"]
    #expect(walk.counter == "2 of 4")
    walk = try #require(walk.next(isOpen: open.contains))
    #expect(walk.ref == "dec_d" && walk.counter == "4 of 4")
    #expect(walk.next(isOpen: open.contains) == nil)
    let noOpenRequests: CardWalk? = CardWalk(refs) { _ in false }
    #expect(noOpenRequests == nil)
}

/// "One by one" over the voices: a voice that comes during the walk joins its end, once, and the counter counts it.
@Test func aWalkAddsCardsThatCameSinceAtItsEnd() throws {
    var walk = try #require(CardWalk(["v1", "v2"], isOpen: { _ in true }))
    walk = walk.adding(["v2", "v3", "v3", "v1"])
    #expect(walk.refs == ["v1", "v2", "v3"] && walk.counter == "1 of 3")
    walk = try #require(walk.next { $0 != "v2" })
    #expect(walk.ref == "v3" && walk.counter == "3 of 3")
}

private func ask(_ state: String, card: String = "{}", at: String? = nil, later: String? = nil) throws
    -> RequestThreadItem
{
    var fields: [String: Any] = [
        "ref": "dec_a", "state": state, "isOpen": false,
        "requestForOwner": try JSONSerialization.jsonObject(with: Data(card.utf8)),
    ]
    fields["at"] = at
    fields["later"] = later
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return try decoder.decode(RequestThreadItem.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// Where an ask stands is said from Life's state for it, never decided on the phone.
@Test func theAskScreenSaysWhereTheAskStandsFromLifesState() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let line = { (a: RequestThreadItem) in a.standingLine(now: now, recipient: "Kit", waitingOn: nil) }
    #expect(line(try ask("needs_you")) == nil)
    #expect(line(try ask("settled")) == "Done")
    #expect(line(try ask("settled", card: #"{"sent":{}}"#)) == "Sent to Kit")
    #expect(try ask("settled", card: #"{"sent":{}}"#).standingLine(now: now, recipient: nil, waitingOn: nil) == "Sent")
    #expect(line(try ask("outdated")) == "Out of date")
    #expect(line(try ask("outdated", card: #"{"withdrawn":{"why":"Kit already replied"}}"#)) == "Kit already replied")
    #expect(line(try ask("under_way")) == "Under way")
    #expect(line(try ask("later")) == "Later")
    #expect(line(try ask("later", later: "2027-01-20T09:00:00Z"))?.hasPrefix("Back ") == true)
    #expect(line(try ask("waiting_on_someone")) == "Waiting for a reply")
    let waiting = try ask("waiting_on_someone", at: "2027-01-15T08:00:00Z")
    #expect(waiting.standingLine(now: now, recipient: nil, waitingOn: "Kit")?.hasPrefix("Waiting on Kit · ") == true)
}

/// A step he ended reads what he picked and when, until Life's read has it: Drop is never "Done".
@Test func aStepHeEndedSaysWhatHePickedAndWhen() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let open = try decoder.decode(
        PendingOwnerRequests.self, from: Data(wireText("life/read_pending_owner_requests.json").utf8))
    let step = RequestThreadItem(requestForOwner: try #require(open.requestsForOwner.first { $0.group == .yourMove }))
    let line = { (pick: String) in
        step.answered(AnswerRequest(ref: step.ref, options: [pick]), at: now.addingTimeInterval(-60))
            .standingLine(now: now, recipient: nil, waitingOn: nil) ?? ""
    }
    #expect(line("drop").hasPrefix("Dropped · "))
    #expect(line("done").hasPrefix("Done · "))
    #expect(step.answered(AnswerRequest(ref: step.ref, options: ["drop"]), at: now).ended(now: now)?.isDropped == true)
    #expect(
        step.answered(AnswerRequest(ref: step.ref, options: ["drop"]), at: now).requestForOwner == step.requestForOwner)
    // Life's closed copy alone, once the card is gone: its options and his answer still say Dropped.
    let closed = try ask(
        "settled",
        card:
            #"{"options":[{"id":"done","label":"Mark step done"},{"id":"drop","label":"Drop","icon":"drop"}],"answer":{"options":["drop"]},"undo":{"line":null}}"#
    )
    #expect(closed.ended(now: now)?.label == "Dropped" && closed.undoLine == "")
    // What raised it comes with Life's closed copy, so a page opened later still says why.
    let withWhy = try ask(
        "settled",
        card:
            #"{"title":"Call the bank","question":"Confirm your new card","context":"Call the bank\n\n> Can you call before Friday?\n\n*Ben, 17 Nov*","answer":{"options":["done"]}}"#
    )
    #expect(
        RequestForOwner.context(withWhy.closed?.context, beyond: [withWhy.title, withWhy.question])
            == "> Can you call before Friday?\n\n*Ben, 17 Nov*")
    #expect(
        step.answered(AnswerRequest(ref: step.ref, options: ["done"]), at: now).closed?.context
            == step.requestForOwner?.context)
}

@Test func aCardsContextLeavesOutWhatTheScreenAlreadySays() throws {
    func ownerRequest(context: String) throws -> RequestForOwner {
        let fields: [String: Any] = [
            "ref": "dec_1", "cardVersion": "0000000000000000", "group": "agent question", "title": "Book the movers",
            "question": "Book them?",
            "asker": "a",
            "options": [], "clips": [], "likelyPeople": [], "links": [], "context": context,
        ]
        return try JSONDecoder().decode(RequestForOwner.self, from: JSONSerialization.data(withJSONObject: fields))
    }
    let shown = ["Book the movers", "Book them?"]
    let context = try ownerRequest(context: "\n Book the movers \n\nThey quoted 300.\n\nbook them?")
    #expect(context.contextBeyond(shown) == "They quoted 300.")
    #expect(try ownerRequest(context: "Book them?").contextBeyond(shown) == nil)
    #expect(try ownerRequest(context: "  ").contextBeyond(shown) == nil)
}
