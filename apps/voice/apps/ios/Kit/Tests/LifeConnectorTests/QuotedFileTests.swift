import Foundation
import Testing

@testable import LifeConnector

/// A reaction to a message that is a file alone (#807): the quote carries the file, the notification names it.
@Test func aReactionToAFileAloneNamesTheFile() throws {
    let reaction =
        #","draft":{"to":"Maya","channel":"whatsapp","reaction":"👍","quoted":{"sender":"Maya","text":"","file":{"kind":"photo","name":"boat.jpg"}}}"#
    let json = decisionJSON(pushId: "0123456789abcdef", extra: reaction)
    let note = try #require(
        DecisionNotification.of(pushId: "0123456789abcdef", inbox: inbox([json]), asksFaceID: false))
    #expect(note.body.contains("Maya: \"boat.jpg\""))
    let card = try #require(DecisionNotification.card(in: ["decision": note.card]))
    #expect(card.draft?.quoted?.file?.name == "boat.jpg")
}
