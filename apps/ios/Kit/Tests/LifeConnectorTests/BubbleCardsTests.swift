@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

import Wire

// A card's draft in bubbles (chats-tab spec §5.2, PR D): shown whole, edited one message at a time, saved in one call. Made-up people.

private let at = Date(timeIntervalSince1970: 1_800_000_000)

private func pendingCard(_ ref: String) throws -> RequestForOwner {
    let open = try JSONDecoder.wire.decode(
        PendingOwnerRequests.self, from: Data(wireText("life/read_pending_owner_requests.json").utf8))
    return try #require(open.requestsForOwner.first { $0.ref == ref })
}

/// Case `bubbles-card-shown-whole`: the server's bubbles card decodes with every bubble and no `text`; its notification
/// is draft-ready and writes each bubble whole on its own line; an old card with `text` reads as one bubble.
@Test func bubblesCardShownWhole() throws {
    let card = try pendingCard("dec_000000000004")
    let draft = try #require(card.draft)
    #expect(draft.text == nil)
    #expect(draft.bubbleWords == ["Bien reçu", "Je signe ce soir"])
    #expect(draft.bubbleTranslations == ["Got it", "I'll sign tonight"])
    #expect(card.canHandEdit)
    let note = OwnerRequestNotification.of(card, card: "{}")
    #expect(note.title == DraftReadyNotification.title(to: "Kit"))
    #expect(note.body == "Bien reçu\nJe signe ce soir")

    let old = try pendingCard("dec_000000000001")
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
@MainActor @Test func savedWordsStandUntilTheirVersionIsRead() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"], bubble: 1))
    asks.setDraftEditWords("B!")
    _ = asks.commitDraftEdit()
    #expect(asks.editedWords(of: "dec_1", cardVersion: "v1")?.map(\.text) == ["A", "B!"])
    #expect(asks.isSavingEdit(of: "dec_1", cardVersion: "v1"))
    #expect(
        asks.editedWords(of: "dec_1", cardVersion: "v2") == nil && !asks.isSavingEdit(of: "dec_1", cardVersion: "v2"))

    asks.changeSettled("dec_1", isTaken: false)
    #expect(!asks.isSavingEdit(of: "dec_1", cardVersion: "v1"))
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
@MainActor @Test func askingLifeForAChangeSavesWhatHeWroteFirst() async throws {
    let asks = ThreadRequests(cache: nil)
    let ask = DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byWords, cardVersion: "v1")
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords(" ")
    #expect(asks.askForChange(ask) == nil && asks.draftEdit() == ask)

    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    let left = try #require(asks.askForChange(ask))
    #expect(left.words == ["A!", "B"] && asks.draftEdit()?.isByHand == true)
    let saved = await asks.waitForHandBackAndCommit(left)
    #expect(saved == .editing("dec_1", bubbles: [.init(i: 0, text: "A!")], cardVersion: "v1"))
    #expect(asks.draftEdit() == ask && asks.draftEditWords().isEmpty)
    asks.changeSettled("dec_1", isTaken: true, made: "v2")
    asks.setDraftEditWords("Warmer")
    #expect(asks.commitDraftEdit() == .revising("dec_1", "Warmer", cardVersion: "v2"))
}

/// Between the two he loses nothing: what he asked for is held while he writes himself, and his own words come back over
/// the ask when Life does not take them. ✕ leaves both.
@MainActor @Test func switchingBetweenHisWordsAndLifesLosesNothing() async throws {
    let asks = ThreadRequests(cache: nil)
    let ask = DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byWords, cardVersion: "v1")
    asks.beginDraftEdit(ask)
    asks.setDraftEditWords("Mention Friday")
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    #expect(asks.draftEditWords() == "A")
    asks.setDraftEditWords("A!")
    let left = try #require(asks.askForChange(ask))
    _ = await asks.waitForHandBackAndCommit(left)
    #expect(asks.draftEditWords() == "Mention Friday")
    asks.changeSettled("dec_1", isTaken: false)
    #expect(asks.draftEditWords() == "A!")
    asks.cancelDraftEdit()
    asks.beginDraftEdit(ask)
    #expect(asks.draftEditWords().isEmpty)
}

/// A save Life refuses once he writes in another message: both messages are his again, on the version he edited.
@MainActor @Test func aRefusedSaveJoinsWhatHeWritesNow() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    _ = asks.commitDraftEdit()
    asks.beginDraftEdit(byHand("dec_1", ["A!", "B"], bubble: 1))
    asks.setDraftEditWords("B!")
    asks.changeSettled("dec_1", isTaken: false)
    #expect(asks.draftEditWords() == "B!")
    #expect(
        asks.commitDraftEdit()
            == .editing(
                "dec_1", bubbles: [.init(i: 0, text: "A!"), .init(i: 1, text: "B!")], cardVersion: "v1"))
}

/// Another draft in the same field sets his words aside, saved or not: each is back when he writes in its draft again.
@MainActor @Test func anotherDraftInTheFieldKeepsTheFirstOnesWords() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    asks.beginDraftEdit(byHand("dec_2", ["C"]))
    #expect(asks.draftEditWords() == "C")
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    #expect(asks.draftEditWords() == "A!")

    // Refused while the field holds the other draft: that one stays, and the refused words wait.
    _ = asks.commitDraftEdit()
    asks.beginDraftEdit(byHand("dec_2", ["C"]))
    asks.changeSettled("dec_1", isTaken: false)
    #expect(asks.draftEdit()?.ref == "dec_2")
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    #expect(asks.draftEditWords() == "A!")

    // ✕ lets them go.
    asks.cancelDraftEdit()
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    #expect(asks.draftEditWords() == "A")
}

/// Nothing comes back from a save that fails after a new pairing or after he discarded the draft, nor from a Done he
/// left with ✕ while it waited.
@MainActor @Test func aFailedSaveNeverRevivesWhatHeLeft() async throws {
    let leaves: [@MainActor (ThreadRequests) -> Void] = [{ $0.startOver() }, { $0.forgetDraftEdit("dec_1") }]
    for leave in leaves {
        let asks = ThreadRequests(cache: nil)
        asks.beginDraftEdit(byHand("dec_1", ["A"]))
        asks.setDraftEditWords("A!")
        _ = asks.commitDraftEdit()
        leave(asks)
        asks.changeSettled("dec_1", isTaken: false)
        #expect(asks.draftEdit() == nil)
        asks.beginDraftEdit(byHand("dec_1", ["A"]))
        #expect(asks.draftEditWords() == "A")
    }
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    asks.setDraftEditWords("A!")
    let waiting = try #require(asks.captureDraftEditSubmission())
    asks.cancelDraftEdit()
    #expect(await asks.waitForHandBackAndCommit(waiting) == nil)
    asks.changeSettled("dec_1", isTaken: false)
    #expect(asks.draftEdit() == nil)
}

/// The trash closes the field; its Undo brings the draft back with the words he had begun, and only its end lets them go.
@MainActor @Test func anUndoneDiscardKeepsHisWords() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    asks.setDraftEditWords("A!")
    asks.setAsideDraftEdit("dec_1")
    #expect(asks.draftEdit() == nil)
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    #expect(asks.draftEditWords() == "A!")
    asks.setAsideDraftEdit("dec_1")
    asks.forgetDraftEdit("dec_1")
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    #expect(asks.draftEditWords() == "A")
}

/// The sparkle tapped while an answer runs saves nothing, and a later Done never opens it.
@MainActor @Test func theSparkleOnABusyCardLeavesNothingBehind() async throws {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    asks.setDraftEditWords("A!")
    let left = try #require(
        asks.askForChange(.init(ref: "dec_1", title: "Reply", matter: nil, kind: .byWords, cardVersion: "v1")))
    #expect(await asks.waitForHandBackAndCommit(left, isCardBusy: { true }) == nil)
    #expect(asks.draftEditWords() == "A!")
    let done = try #require(asks.captureDraftEditSubmission())
    #expect(await asks.waitForHandBackAndCommit(done) != nil)
    #expect(asks.draftEdit() == nil)
}

/// Life's field translates nothing: an edit begun in a translated chat goes on there as the words that go, and Done works.
@MainActor @Test func aTranslatedEditMovedToLifesFieldCanBeSaved() throws {
    let asks = ThreadRequests(cache: nil)
    let chat = ChatPageTarget.chat(.init(source: "whatsapp", key: "mira"))
    asks.beginDraftEdit(byHand("dec_1", ["Bien reçu", "Je signe"]), in: chat)
    asks.setDraftEditTranslated(true, in: chat)
    asks.setDraftEditBubble(
        0, .init(words: "Got it, thanks", translated: "Bien reçu, merci", translatedFrom: "Got it, thanks"), in: chat)
    asks.beginDraftEdit(byHand("dec_1", ["Bien reçu", "Je signe"]))
    #expect(asks.draftEditWords() == "Bien reçu, merci")
    asks.setDraftEditWords("Bien reçu, merci !")
    #expect(asks.captureDraftEditSubmission()?.isComplete == true)
    #expect(asks.captureDraftEditSubmission()?.changed == [0])
}

/// The draft moved under his edit in Life's field: his words stand over the new ones, and Done names the new version.
@MainActor @Test func aRefusedEditInLifesFieldFollowsTheNewVersion() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A", "B"]))
    asks.setDraftEditWords("A!")
    _ = asks.commitDraftEdit()
    asks.changeSettled("dec_1", isTaken: false)
    asks.draftShown("dec_1", words: ["A", "C"], cardVersion: "v2", isInLifesField: true)
    #expect(asks.captureDraftEditSubmission()?.words == ["A!", "C"])
    #expect(asks.commitDraftEdit() == .editing("dec_1", bubbles: [.init(i: 0, text: "A!")], cardVersion: "v2"))
}

/// Once the version his edit made is read, the edit is forgotten: a draft back at its old version shows that one's words.
@MainActor @Test func aSavedEditIsForgottenOnceItsVersionIsRead() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(byHand("dec_1", ["A"]))
    asks.setDraftEditWords("A!")
    _ = asks.commitDraftEdit()
    asks.changeSettled("dec_1", isTaken: true, made: "v2")
    #expect(asks.isSavingEdit(of: "dec_1", cardVersion: "v1"))
    asks.draftShown("dec_1", words: ["A!"], cardVersion: "v2", isInLifesField: false)
    #expect(!asks.isSavingEdit(of: "dec_1", cardVersion: "v1"))
    #expect(asks.editedWords(of: "dec_1", cardVersion: "v1") == nil)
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
