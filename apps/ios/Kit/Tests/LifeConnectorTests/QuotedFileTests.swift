@testable import LifeWire
import Foundation
import Testing

/// A reaction to a message that is a file alone (#807): the quote carries the file, the notification names it.
@Test func aReactionToAFileAloneNamesTheFile() throws {
    let reaction =
        #","draft":{"to":"Maya","channel":"whatsapp","reaction":"👍","quoted":{"sender":"Maya","text":"","file":{"kind":"photo","name":"boat.jpg"}}}"#
    let json = requestForOwnerJSON(pushId: "0123456789abcdef", extra: reaction)
    let note = try #require(
        OwnerRequestNotification.of(pushId: "0123456789abcdef", in: pendingRequests([json])))
    #expect(note.body.contains("Maya: \"boat.jpg\""))
    let card = try #require(OwnerRequestNotification.card(in: ["requestForOwner": note.card]))
    #expect(card.draft?.quoted?.file?.name == "boat.jpg")
}

@Test("notification-draft-release-compiler: full draft details stay in display order")
internal func draftNotificationPreservesEveryLine() throws {
    let draft: String = #"""
        ,"draft":{
          "to":"Team","bubbles":["First","Second"],"files":[{"name":"notes.pdf","size":2048}],
          "quoted":{"sender":"Editor","text":"Ready?"},"mentions":[{"name":"Author"},{"name":"Editor"}],
          "from":"Publisher","cc":"Review","subject":"Proof"
        }
        """#
    let pushId: String = "0123456789abcdef"
    let json: String = requestForOwnerJSON(pushId: pushId, extra: draft)
    let note: OwnerRequestNotification = try #require(
        OwnerRequestNotification.of(pushId: pushId, in: pendingRequests([json])))
    let size: String = 2048.formatted(.byteCount(style: .file))
    #expect(
        note.body == """
            To Team: "First"
            "Second"
            File notes.pdf (\(size))
            Reply to Editor: "Ready?"
            Mentions Author, Editor
            From Publisher
            Cc Review
            Subject Proof
            """)
}
