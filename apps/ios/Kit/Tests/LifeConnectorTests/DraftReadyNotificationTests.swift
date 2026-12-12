@testable import LifeWire
import Foundation
import Testing

// Case `draft-ready-opens-chat` (the Kit half): the notification's words, and what it keeps.

@Test func aDraftReadyNotificationShowsEveryBubbleWhole() {
    let bubbles = [
        "On my way, Mai", String(repeating: "a long bubble that is never clipped ", count: 8), "See you soon",
    ]
    #expect(DraftReadyNotification.title(to: "Mai") == "Draft for Mai is ready")
    #expect(DraftReadyNotification.body(bubbles) == bubbles.joined(separator: "\n"))
    #expect(!DraftReadyNotification.body(bubbles).contains("+2"))
}

@Test func itKeepsOnlyTheSuggestionAndTheDigest() throws {
    let kept = DraftReadyNotification.Kept(suggestion: "sug_1", digest: DraftReadyNotification.digest(of: ["Hi Mai"]))
    let keys = try #require(
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(kept)) as? [String: Any]
    ).keys
    #expect(Set(keys) == ["suggestion", "digest"])
    #expect(try JSONDecoder().decode(DraftReadyNotification.Kept.self, from: JSONEncoder().encode(kept)) == kept)
    let card = DraftReadyNotification.Kept(digest: kept.digest)
    #expect(
        Set(try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(card)) as? [String: Any]).keys)
            == ["digest"])
}

@Test func anyChangeToTheBubblesChangesTheDigest() {
    let digest = DraftReadyNotification.digest
    let shown = ["On my way", "Ten minutes"]
    let kept = DraftReadyNotification.Kept(digest: digest(shown))
    #expect(DraftReadyNotification.isUnchanged(shown, kept: kept))
    #expect(!DraftReadyNotification.isUnchanged(["On my way", "Twenty minutes"], kept: kept))
    #expect(!DraftReadyNotification.isUnchanged(["Ten minutes", "On my way"], kept: kept))
    // An unambiguous join: splitting a bubble differently is another draft.
    #expect(digest(["ab", "c"]) != digest(["a", "bc"]))
    #expect(digest(["a\nb"]) != digest(["a", "b"]))
    #expect(digest(shown).count == 64)
}

/// Regression case `draft-ready-multi-bubble-keeps-ids`: a chat draft of several bubbles is draft-ready (its title,
/// every bubble) and its notification keeps ids alone on disk, never the card (recipient, network identity, recent
/// messages; SECURITY.md S1).
@Test func aMultiBubbleDraftKeepsNoCardOnDisk() throws {
    let card = requestForOwnerJSON(
        pushId: "0123456789abcdef",
        extra: #","draft":{"to":"Mai","channel":"whatsapp","bubbles":["On my way","Ten minutes"]},"#
            + #""networkIdentity":{"network":"WhatsApp","handle":"+66000000000"}"#)
    let note = try #require(OwnerRequestNotification.of(pushId: "0123456789abcdef", inbox: inbox([card])))
    #expect(note.title == DraftReadyNotification.title(to: "Mai"))
    #expect(note.body == "On my way\nTen minutes")
    #expect(Set(note.kept.keys) == [DraftReadyNotification.keptKey])
    #expect(!note.kept.values.joined().contains("+66000000000"))
}
