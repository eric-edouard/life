import Foundation
import Testing
import Wire
@testable import LifeWire

struct CanonicalWireTests {
    @Test func optionMeaningComesFromRoleAndNeverItsIdentifier() throws {
        for (role, putOff) in [
            ("later", true), ("put-off", true), ("start", false), ("decline", false), ("organization", false),
            ("send", false),
        ] {
            let text = #"{"id":"unrelated-id","label":"An unrelated label","role":"\#(role)"}"#
            let option = try JSONDecoder.wire.decode(RequestForOwner.Option.self, from: Data(text.utf8))
            #expect(option.role?.rawValue == role)
            #expect(option.isPutOff == putOff)
        }
        let option = try JSONDecoder.wire.decode(
            RequestForOwner.Option.self, from: Data(#"{"id":"later","label":"Later"}"#.utf8))
        #expect(!option.isPutOff)
    }

    @Test func streamedStepsKeepTheExactStepMeaningIncludingFutureKinds() {
        for step in [
            "plan", "recorded", "queued", "waiting", "asked", "looking", "done_seen", "chat_checked", "handed",
            "confirmed", "todo_items_ticked", "todo_items_removed", "todo_items_reopened", "appointments", "watch",
            "future-step",
        ] {
            let message = Data(#"{"step":"\#(step)","at":"2026-12-10T10:00:00Z"}"#.utf8)
            guard case .step(let id, _, _) = ActionProgress(message) else {
                Issue.record("step wire field was not decoded"); continue
            }
            #expect(ActionStep(id: id).kind.rawValue == step)
        }
    }
}

extension CanonicalWireTests {
    @Test func opaqueOptionIdentifiersKeepCanonicalGoalAndOrganizationMeaning() throws {
        func card(_ group: String, goal: String = "", options: String) throws -> RequestForOwner {
            try JSONDecoder.wire.decode(
                RequestForOwner.self,
                from: Data(
                    #"{"ref":"dec_test","cardVersion":"0000000000000000","group":"\#(group)","title":"T","question":"Q","asker":"Life","goal":"\#(goal)","options":\#(options),"clips":[],"likelyPeople":[],"links":[]}"#
                        .utf8))
        }
        let move = try card(
            "your move", goal: "Arrange the repair",
            options: #"[{"id":"opaque-action-7","label":"Hand over","role":"start"}]"#)
        #expect(move.answer(move.options[0])?.note == "Arrange the repair")
        #expect(move.answer(move.options[0])?.options == ["opaque-action-7"])
        let naming = try card(
            "name", options: #"[{"id":"opaque-create-9","label":"Organization","role":"organization"}]"#)
        #expect(naming.organizationOption?.id == "opaque-create-9")
        let ordinary = try card("agent question", options: #"[{"id":"organization","label":"An ordinary choice"}]"#)
        #expect(ordinary.organizationOption == nil)
    }
}
