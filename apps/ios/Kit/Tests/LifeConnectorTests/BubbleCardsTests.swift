@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

import Wire

// A card's draft in bubbles (chats-tab spec §5.2, PR D): shown whole, edited one message at a time, saved in one call. Made-up people.

private let at = Date(timeIntervalSince1970: 1_800_000_000)

private func inboxCard(_ ref: String) throws -> RequestForOwner {
    let inbox = try JSONDecoder.wire.decode(
        Inbox.self, from: Data(wireText("life/read_pending_owner_requests.json").utf8))
    return try #require(inbox.requestsForOwner.first { $0.ref == ref })
}

/// Case `bubbles-card-shown-whole`: the server's bubbles card decodes with every bubble and no `text`; its notification
/// is draft-ready and writes each bubble whole on its own line; an old card with `text` reads as one bubble.
@Test func bubblesCardShownWhole() throws {
    let card = try inboxCard("dec_000000000004")
    let draft = try #require(card.draft)
    #expect(draft.text == nil)
    #expect(draft.bubbleWords == ["Bien reçu", "Je signe ce soir"])
    #expect(draft.bubbleTranslations == ["Got it", "I'll sign tonight"])
    #expect(card.canHandEdit)
    let note = OwnerRequestNotification.of(card, card: "{}")
    #expect(note.title == DraftReadyNotification.title(to: "Kit"))
    #expect(note.body == "Bien reçu\nJe signe ce soir")

    let old = try inboxCard("dec_000000000001")
    #expect(old.draft?.bubbleWords == ["Here is the signed quote."])
    #expect(old.draft?.textRuns.map(\.text).joined() == "Here is the signed quote.")
    // A file and a reply are kept by a hand edit; a reaction has no words to edit.
    #expect(old.draft?.files?.isEmpty == false && old.canHandEdit)
}

private func byHand(_ ref: String, _ original: [String], bubble: Int = 0) -> DraftEdit {
    .init(ref: ref, title: "Reply", matter: nil, kind: .byHand(original: original), cardVersion: "v1", bubble: bubble)
}

/// Case `edit-one-message-at-a-time`: the field holds one message; moving to another keeps what he wrote; Done saves all
/// he changed in one answer, an unchanged one is not sent; "Change something…" stays one field of his words.
@MainActor @Test func editingMovesBetweenMessagesAndSavesThemInOneCall() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["Hi Mai", "On my way", "5 min"]))
    #expect(asks.draftEditWords() == "Hi Mai")
    asks.setDraftEditWords("Hi Mai!")
    asks.editDraftBubble(2)
    #expect(asks.draftEditWords() == "5 min" && asks.draftEdit()?.bubble == 2)
    asks.setDraftEditWords("10 min ")
    #expect(asks.editedWords(of: "dec_1", cardVersion: "v1")?.map(\.text) == ["Hi Mai!", "On my way", "10 min "])
    #expect(
        asks.commitDraftEdit()
            == .editing(
                "dec_1", bubbles: [.init(i: 0, text: "Hi Mai!"), .init(i: 2, text: "10 min")], cardVersion: "v1"))

    asks.beginDraftEdit(.init(ref: "dec_4", title: "Reply", matter: nil, kind: .byWords))
    #expect(asks.commitDraftEdit("Warmer, and in French") == .revising("dec_4", "Warmer, and in French"))
}

/// An emptied message is never saved: Done waits, and leaving it for another brings it back.
@MainActor @Test func anEmptiedMessageHoldsDoneAndComesBackWhenLeft() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("  ")
    #expect(asks.captureDraftEditSubmission()?.isComplete == false && asks.commitDraftEdit() == nil)
    asks.editDraftBubble(1)
    #expect(asks.captureDraftEditSubmission()?.words == ["A", "B"])
}

/// ✕ takes back only the message in the field; the others he changed stay for the caller to save.
@MainActor @Test func cancelTakesBackOnlyTheMessageInTheField() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    asks.undoDraftBubble()
    #expect(asks.draftEdit() == nil && asks.editedWords(of: "dec_1", cardVersion: "v1") == nil)

    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    asks.editDraftBubble(1)
    asks.setDraftEditWords("B!")
    asks.undoDraftBubble()
    #expect(asks.captureDraftEditSubmission()?.words == ["A!", "B"])
    #expect(asks.captureDraftEditSubmission()?.changed == [0])
}

/// Saved, his words stand on the draft until the version they made is read, its Send held meanwhile; not taken, the
/// draft is as read and his edit opens again with his words.
@MainActor @Test func savedWordsStandUntilTheirVersionIsRead() throws {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"], bubble: 1))
    asks.setDraftEditWords("B!")
    let submission = try #require(asks.captureDraftEditSubmission())
    _ = asks.commitDraftEdit()
    #expect(asks.editedWords(of: "dec_1", cardVersion: "v1")?.map(\.text) == ["A", "B!"])
    #expect(asks.isSavingEdit(of: "dec_1", cardVersion: "v1"))
    #expect(
        asks.editedWords(of: "dec_1", cardVersion: "v2") == nil && !asks.isSavingEdit(of: "dec_1", cardVersion: "v2"))

    asks.changeSettled("dec_1", isTaken: false)
    #expect(asks.editedWords(of: "dec_1", cardVersion: "v1") == nil)
    asks.reopenDraftEdit(submission)
    #expect(asks.draftEditWords() == "B!" && asks.draftEdit()?.bubble == 1)
}

/// In a chat written in another language, Done saves what goes with his words as its gloss, and waits for the
/// translation; a message he left alone is never translated.
@MainActor @Test func aTranslatedEditSavesWhatGoesWithHisWords() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["Bien reçu", "Je signe ce soir"], bubble: 1))
    asks.setDraftEditTranslated(true)
    asks.setDraftEditWords("I'll sign tomorrow")
    #expect(asks.captureDraftEditSubmission()?.isComplete == false)
    asks.setDraftEditBubble(
        1, .init(words: "I'll sign tomorrow", translated: "Je signe demain", translatedFrom: "I'll sign tomorrow"))
    #expect(
        asks.commitDraftEdit()
            == .editing(
                "dec_1", bubbles: [.init(i: 1, text: "Je signe demain", translation: "I'll sign tomorrow")],
                cardVersion: "v1"))
}

/// From his own writing to Life's: what he changed is saved first and the ask opens with it, on the version it makes; a
/// message he had emptied is back. Unchanged, the ask opens at once.
@MainActor @Test func askingLifeForAChangeSavesWhatHeWroteFirst() throws {
    let asks = ThreadRequests(cache: nil)
    let ask = DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byWords, cardVersion: "v1")
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords(" ")
    #expect(asks.askForChange(ask) == nil && asks.draftEdit() == ask)

    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    let left = try #require(asks.askForChange(ask))
    #expect(left.words == ["A!", "B"] && asks.draftEdit()?.isByHand == true)
    #expect(asks.commitDraftEdit() == .editing("dec_1", bubbles: [.init(i: 0, text: "A!")], cardVersion: "v1"))
    #expect(asks.draftEdit() == ask && asks.draftEditWords().isEmpty)
    asks.changeSettled("dec_1", isTaken: true, made: "v2")
    asks.setDraftEditWords("Warmer")
    #expect(asks.commitDraftEdit() == .revising("dec_1", "Warmer", cardVersion: "v2"))
}

/// Between the two he loses nothing: what he asked for is held while he writes himself, and his own words come back over
/// the ask when Life does not take them. ✕ leaves both.
@MainActor @Test func switchingBetweenHisWordsAndLifesLosesNothing() throws {
    let asks = ThreadRequests(cache: nil)
    let ask = DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byWords, cardVersion: "v1")
    asks.beginDraftEdit(ask)
    asks.setDraftEditWords("Mention Friday")
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    #expect(asks.draftEditWords() == "A")
    asks.setDraftEditWords("A!")
    let left = try #require(asks.askForChange(ask))
    _ = asks.commitDraftEdit()
    #expect(asks.draftEditWords() == "Mention Friday")
    asks.changeSettled("dec_1", isTaken: false)
    asks.reopenDraftEdit(left)
    #expect(asks.draftEditWords() == "A!")
    asks.cancelDraftEdit()
    asks.beginDraftEdit(ask)
    #expect(asks.draftEditWords().isEmpty)
}

/// The edit's answer names the new card, the one Send answers next.
@Test func anEditedAnswerNamesItsNewCard() throws {
    let result = try JSONDecoder.wire.decode(
        AnswerResult.self, from: Data(wireText("life/answer_request_for_owner_edited.json").utf8))
    #expect(result.editedRef == result.ref && result.kind == "edited")
}

/// Case `offline-send-never-queued` (its `queued_answers` bullet): an answer kept by an older build in a shape this one no
/// longer sends (a string `edit`) is dropped alone, the good ones kept.
@MainActor @Test func aQueuedAnswerThatNoLongerDecodesIsDroppedAlone() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "asks-\(UUID())"))
    var good = QueuedAnswers()
    good.add(AnswerRequest(ref: "a", options: ["send"]), key: "k1", origin: lifeA, clientID: "c", at: at)
    good.add(AnswerRequest(ref: "b", options: ["done"]), key: "k2", origin: lifeA, clientID: "c", at: at)
    var object = try #require(
        JSONSerialization.jsonObject(with: JSONEncoder().encode(good)) as? [String: Any])
    var entries = try #require(object["entries"] as? [[String: Any]])
    var old = entries[0]
    old["request"] = ["ref": "z", "options": [String](), "edit": "See you at 9"]
    entries.insert(old, at: 1)
    object["entries"] = entries
    cache.store(
        String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self), key: "queued_answers")
    #expect(ThreadRequests(cache: cache).queued.entries.map(\.request.ref) == ["a", "b"])
}
