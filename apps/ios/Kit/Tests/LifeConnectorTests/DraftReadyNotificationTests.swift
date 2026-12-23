@testable import LifeWire
import Foundation
import Testing

// Case `draft-ready-opens-chat` (the Kit half): the notification's words, and what it keeps.

@Test internal func aDraftReadyNotificationShowsEveryBubbleWhole() {
    let bubbles: [String] = [
        "On my way, Mai", String(repeating: "a long bubble that is never clipped ", count: 8), "See you soon",
    ]
    #expect(DraftReadyNotification.title(to: "Mai") == "Draft for Mai is ready")
    #expect(DraftReadyNotification.body(bubbles) == bubbles.joined(separator: "\n"))
    #expect(!DraftReadyNotification.body(bubbles).contains("+2"))
}

@Test internal func aTitleSaysWhoItsDraftIsFor() {
    for name in ["Mai", "Mai Tran", "The band is ready", "Draft for Mai"] {
        #expect(DraftReadyNotification.name(inTitle: DraftReadyNotification.title(to: name)) == name)
    }
    for other in ["", "Reply to Mai", "Draft for  is ready".replacing("  ", with: " "), "Draft for Mai is ready soon"] {
        #expect(DraftReadyNotification.name(inTitle: other) == nil)
    }
}

@Test internal func itKeepsOnlyTheDigest() throws {
    let card: DraftReadyNotification.Kept = .init(
        digest: DraftReadyNotification.digest(of: ["Hi Mai"]), isSendable: true)
    let encoded: Data = try JSONEncoder().encode(card)
    let keys: Dictionary<String, Any>.Keys = try #require(
        try JSONSerialization.jsonObject(with: encoded) as? [String: Any]
    ).keys
    #expect(Set(keys) == ["digest", "isSendable"])
    #expect(try JSONDecoder().decode(DraftReadyNotification.Kept.self, from: encoded) == card)
}

@Test internal func anyChangeToTheBubblesChangesTheDigest() {
    let digest: ([String]) -> String = DraftReadyNotification.digest
    let shown: [String] = ["On my way", "Ten minutes"]
    let kept: DraftReadyNotification.Kept = .init(digest: digest(shown), isSendable: true)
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
@Test internal func aMultiBubbleDraftKeepsNoCardOnDisk() throws {
    let card: String = requestForOwnerJSON(
        pushId: "0123456789abcdef",
        extra: #","draft":{"to":"Mai","channel":"whatsapp","bubbles":["On my way","Ten minutes"]},"#
            + #""networkIdentity":{"network":"WhatsApp","handle":"+66000000000"}"#)
    let note: OwnerRequestNotification = try #require(
        OwnerRequestNotification.of(pushId: "0123456789abcdef", in: pendingRequests([card])))
    #expect(note.title == DraftReadyNotification.title(to: "Mai"))
    // Its network's name, and no more of where it goes.
    #expect(note.subtitle == "WhatsApp")
    let suite: String = "draft-wording-\(UUID())"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let origin: URL = try #require(URL(string: "https://example.test"))
    NotificationWording.save(
        .record(["draftReady": .record(["title": .string("Reply ready")])]),
        origin: origin, client: "a", defaults: defaults)
    let wording: NotificationWording? = NotificationWording.read(
        kind: "requestForOwner.new", origin: origin, client: "a", defaults: defaults, isDraftReady: true)
    #expect(note.displayTitle(using: wording) == "Mai · Reply ready")
    #expect(note.displayTitle(using: nil) == note.title)
    #expect(
        NotificationWording.read(kind: "requestForOwner.new", origin: origin, client: "a", defaults: defaults) == nil)
    #expect(note.body == "On my way\nTen minutes")
    #expect(
        Set(note.kept.keys)
            == [
                DraftReadyNotification.keptKey, OwnerRequestNotification.refKey,
                OwnerRequestNotification.cardVersionKey,
            ])
    #expect(!note.kept.values.joined().contains("+66000000000"))
}
