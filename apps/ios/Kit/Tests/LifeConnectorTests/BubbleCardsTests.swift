@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

import Wire

// A card's draft in bubbles (chats-tab spec §5.2, PR D): shown whole, edited per bubble in one call. Made-up people.

private let at = Date(timeIntervalSince1970: 1_800_000_000)

private func inboxCard(_ ref: String) throws -> RequestForOwner {
    let inbox = try JSONDecoder.wire.decode(
        Inbox.self, from: Data(wireText("life/read_pending_owner_requests.json").utf8))
    return try #require(inbox.decisions.first { $0.ref == ref })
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

/// Case `edit-as-is-answers-returned-ref`: three changed bubbles are one `edit {bubbles}`; an unchanged one is not sent;
/// a one-text draft's edit is bubble 0; "Change something…" stays one field of his words.
@MainActor @Test func editAsIsChangesBubblesInOneCall() {
    let asks = ThreadRequests(cache: nil)
    asks.beginDraftEdit(
        .init(
            ref: "dec_1", title: "Reply", matter: nil, kind: .byHand(original: ["Hi Mai", "On my way", "5 min", "ok"])))
    #expect(asks.draftEditRows() == ["Hi Mai", "On my way", "5 min"])
    #expect(asks.draftEditWords() == "ok")
    asks.setDraftEditRow(0, "Hi Mai!")
    asks.setDraftEditRow(2, "10 min")
    asks.setDraftEditWords("ok!")
    #expect(
        asks.commitDraftEdit()
            == .editing(
                "dec_1", bubbles: [.init(i: 0, text: "Hi Mai!"), .init(i: 2, text: "10 min"), .init(i: 3, text: "ok!")]
            ))

    // An emptied bubble is never sent: Send waits.
    asks.beginDraftEdit(.init(ref: "dec_2", title: "Reply", matter: nil, kind: .byHand(original: ["A", "B"])))
    asks.setDraftEditRow(0, "  ")
    #expect(asks.captureDraftEditSubmission()?.isComplete == false)
    #expect(asks.commitDraftEdit() == nil)
    asks.cancelDraftEdit()

    asks.beginDraftEdit(.init(ref: "dec_3", title: "Reply", matter: nil, kind: .byHand(original: ["See you at 8"])))
    #expect(asks.draftEditRows().isEmpty)
    #expect(asks.commitDraftEdit("See you at 9") == .editing("dec_3", bubbles: [.init(i: 0, text: "See you at 9")]))

    asks.beginDraftEdit(.init(ref: "dec_4", title: "Reply", matter: nil, kind: .byWords))
    #expect(asks.draftEditRows().isEmpty)
    #expect(asks.commitDraftEdit("Warmer, and in French") == .revising("dec_4", "Warmer, and in French"))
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
