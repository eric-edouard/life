@testable import LifeWire
import Foundation
import Testing
import Wire

/// An agent card to Mai Okafor: a chat draft unless `draft` says otherwise.
private func card(draft: String? = #"{"to":"Mai Okafor","text":"See you at 8"}"#) throws -> RequestForOwner {
    let options =
        #"[{"id":"send","label":"Send","outgoing":true},{"id":"dont","label":"Don't send"},"#
        + #"{"id":"later","label":"Later","role":"later"},{"id":"noted","label":"Noted"}]"#
    let json =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"Reply","question":"Send this?","asker":"desk","#
        + #""options":\#(options),"clips":[],"likelyPeople":[],"links":[]"#
        + (draft.map { #","draft":\#($0)"# } ?? "") + "}"
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

// Case offline-send-never-queued: a card with a chat draft is never queued; a mail draft's or a plain card's may be.
@Test func aChatDraftsAnswerIsNeverQueued() throws {
    #expect(SendTap.delivery(on: try card()) == .sendNow)
    let mail = #"{"to":"Mai Okafor","channel":"mail","from":"me@example.test","text":"Signed."}"#
    #expect(SendTap.delivery(on: try card(draft: mail)) == .queueIfOutOfReach)
    #expect(SendTap.delivery(on: try card(draft: nil)) == .queueIfOutOfReach)
    #expect(SendTap.delivery(on: nil) == .queueIfOutOfReach)
}
