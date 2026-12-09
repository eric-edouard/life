import Foundation
import Testing

@testable import LifeConnector

// Case `draft-ready-opens-chat` (the Kit half): the notification's words, and what it keeps.

@Test func aDraftReadyNotificationShowsEveryBubbleWhole() {
    let bubbles = ["On my way, Mai", String(repeating: "a long bubble that is never clipped ", count: 8), "See you soon"]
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
    #expect(Set(try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(card)) as? [String: Any]).keys) == ["digest"])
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
