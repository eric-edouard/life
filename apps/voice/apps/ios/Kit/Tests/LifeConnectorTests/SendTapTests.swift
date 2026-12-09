import Foundation
import Testing
import Wire

@testable import LifeConnector

/// An agent card to Mai Okafor: a chat draft unless `draft` says otherwise.
private func card(draft: String? = #"{"to":"Mai Okafor","text":"See you at 8"}"#) throws -> Decision {
    let options =
        #"[{"id":"send","label":"Send","outgoing":true},{"id":"dont","label":"Don't send"},"#
        + #"{"id":"later","label":"Later"},{"id":"noted","label":"Noted"}]"#
    let json =
        #"{"ref":"dec_1","group":"agent question","title":"Reply","question":"Send this?","asker":"desk","#
        + #""options":\#(options),"clips":[],"likelyPeople":[],"links":[]"#
        + (draft.map { #","draft":\#($0)"# } ?? "") + "}"
    return try JSONDecoder.wire.decode(Decision.self, from: Data(json.utf8))
}

// Case face-id-before-typed-ask (SendTap half): an outgoing option from the inbox or the ask page asks under on only.
@Test func faceIDIsAskedOnlyForAnOutgoingOptionUnderHisSwitch() throws {
    let card = try card()
    let send = AnswerRequest(ref: "dec_1", options: ["send"])
    #expect(SendTap.of(send, on: card, asksFaceID: true).asksFaceID)
    #expect(!SendTap.of(send, on: card, asksFaceID: false).asksFaceID)
    for request in [
        AnswerRequest.later("dec_1"), AnswerRequest(ref: "dec_1", options: ["dont"]),
        AnswerRequest(ref: "dec_1", options: ["noted"]), .rating("dec_1", .good), .undoing("dec_1"),
        .revising("dec_1", "Make it warmer"), .editing("dec_1", to: "See you at 9"),
    ] {
        #expect(!SendTap.of(request, on: card, asksFaceID: true).asksFaceID)
    }
}

// Case offline-send-never-queued: a card with a chat draft is never queued; a mail draft's or a plain card's may be.
@Test func aChatDraftsAnswerIsNeverQueued() throws {
    let send = AnswerRequest(ref: "dec_1", options: ["send"])
    #expect(!SendTap.of(send, on: try card(), asksFaceID: false).mayQueue)
    #expect(!SendTap.of(.later("dec_1"), on: try card(), asksFaceID: false).mayQueue)
    let mail = #"{"to":"Mai Okafor","channel":"mail","from":"me@example.test","text":"Signed."}"#
    #expect(SendTap.of(send, on: try card(draft: mail), asksFaceID: false).mayQueue)
    #expect(SendTap.of(send, on: try card(draft: nil), asksFaceID: false).mayQueue)
    #expect(SendTap.of(send, on: nil, asksFaceID: false).mayQueue)
}
