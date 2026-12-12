@testable import LifeWire
import Foundation
import Testing

/// A reaction to a message that is a file alone (#807): the quote carries the file, the notification names it.
@Test func aReactionToAFileAloneNamesTheFile() throws {
    let reaction =
        #","draft":{"to":"Maya","channel":"whatsapp","reaction":"👍","quoted":{"sender":"Maya","text":"","file":{"kind":"photo","name":"boat.jpg"}}}"#
    let json = requestForOwnerJSON(pushId: "0123456789abcdef", extra: reaction)
    let note = try #require(
        OwnerRequestNotification.of(pushId: "0123456789abcdef", inbox: inbox([json])))
    #expect(note.body.contains("Maya: \"boat.jpg\""))
    let card = try #require(OwnerRequestNotification.card(in: ["decision": note.card]))
    #expect(card.draft?.quoted?.file?.name == "boat.jpg")
}
