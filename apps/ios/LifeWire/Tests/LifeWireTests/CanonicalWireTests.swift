import Foundation
import Testing
import Wire
@testable import LifeWire

struct CanonicalWireTests {
    @Test func optionMeaningComesFromRoleAndNeverItsIdentifier() throws {
        for (role, putOff) in [
            ("later", true), ("put-off", true), ("not-yet", false), ("start", false), ("decline", false),
            ("organization", false), ("send", false), ("show-on-computer", false), ("take-over", false),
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

    @Test func closureAndReturnTimeDecodeAndBindToNotYetAnswer() throws {
        let json = """
            {
              "ref": "move:matter_1/entry_1",
              "cardVersion": "abcdef0123456789",
              "group": "your move",
              "title": "Pay Banque Nova arrears",
              "question": "Pay Banque Nova arrears",
              "asker": "Life",
              "askAgainAt": "2026-12-18T16:00:00Z",
              "options": [
                {
                  "id": "done",
                  "label": "Mark step done",
                  "ends": "step",
                  "closes": {
                    "action": "done",
                    "matter": { "id": "matter_1", "name": "Banque Nova arrears" },
                    "matterOutcome": "closes_matter",
                    "remainingSteps": 0,
                    "steps": [{ "kind": "todo_item", "ref": "entry_1", "text": "Pay Banque Nova arrears" }],
                    "todoItems": [{ "ref": "entry_1", "text": "Pay Banque Nova arrears" }]
                  }
                },
                {
                  "id": "not-yet",
                  "label": "Not yet",
                  "role": "not-yet",
                  "askAgainAt": "2026-12-18T16:00:00Z"
                }
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
            """
        let decoded = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
        #expect(decoded.askAgainAt != nil)
        let done = try #require(decoded.options.first { $0.id == "done" })
        #expect(done.closes?.action == .done)
        #expect(done.closes?.matterOutcome == .closesMatter)
        #expect(done.closes?.todoItems.count == 1)
        let notYet = try #require(decoded.options.first { $0.id == "not-yet" })
        #expect(notYet.role == .notYet)
        #expect(!notYet.isPutOff)
        let answer = try #require(decoded.answer(notYet))
        #expect(answer.cardVersion == "abcdef0123456789")
        #expect(answer.options == ["not-yet"])
        #expect(answer.until == nil)
    }

    @Test func draftTakeOverAndNoReplyNeededDecodeByRoleAndClosure() throws {
        let json = """
            {
              "ref": "dec_draft_1",
              "cardVersion": "0123456789abcdef",
              "group": "agent question",
              "title": "Reply to Nora",
              "question": "Send this reply to Nora?",
              "asker": "agent_1",
              "draft": { "to": "Nora", "channel": "whatsapp", "text": "See you at six" },
              "options": [
                { "id": "send", "label": "Send", "outgoing": true, "role": "send" },
                { "id": "opaque-take", "label": "Custom take label", "role": "take-over", "takesOver": true },
                {
                  "id": "no-reply-2",
                  "label": "Custom close label",
                  "icon": "drop",
                  "role": "no-reply",
                  "closes": {
                    "action": "drop",
                    "matter": { "id": "matter_1", "name": "Dinner with Nora" },
                    "matterOutcome": "closes_matter",
                    "remainingSteps": 0,
                    "steps": [{ "kind": "promise", "ref": "obs_1", "text": "Confirm dinner time" }],
                    "todoItems": []
                  }
                }
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
            """
        let decoded = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
        let takeOver = try #require(decoded.options.first { $0.role == .takeOver })
        #expect(takeOver.id == "opaque-take")
        #expect(takeOver.takesOver == true)
        #expect(takeOver.closes == nil)
        #expect(!takeOver.isPutOff)
        let takeAnswer = try #require(decoded.answer(takeOver))
        #expect(takeAnswer.cardVersion == "0123456789abcdef")
        #expect(takeAnswer.options == ["opaque-take"])

        let noReply = try #require(decoded.options.first { $0.role == .noReply })
        #expect(noReply.id == "no-reply-2")
        #expect(decoded.isNoReplyNeeded(noReply))
        #expect(!decoded.isDrop(noReply))
        #expect(noReply.plainNo == nil)
        #expect(noReply.closes?.action == .drop)
        #expect(noReply.closes?.matterOutcome == .closesMatter)
        let closeAnswer = try #require(decoded.answer(noReply))
        #expect(closeAnswer.cardVersion == "0123456789abcdef")
        #expect(closeAnswer.options == ["no-reply-2"])

        let takePayload =
            #"{"ref":"dec_draft_1","kind":"agent question","changed":{"state":"answered","outcome":"take_over"}}"#
        let takeResult = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(takePayload.utf8))
        #expect(takeResult.changed?.outcome == .takeOver)
        let closePayload =
            #"{"ref":"dec_draft_1","kind":"agent question","changed":{"state":"answered","outcome":"no_reply_needed"}}"#
        let closeResult = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(closePayload.utf8))
        #expect(closeResult.changed?.outcome == .noReplyNeeded)
    }

    @Test func computerHandoffDecodesOnCardAndAnswerResult() throws {
        let cardJson = """
            {
              "ref": "fix:signed-out/messenger",
              "cardVersion": "abcdef0123456789",
              "group": "fix",
              "title": "Sign Messenger back in",
              "question": "Sign Messenger back in?",
              "asker": "Life",
              "doneSeenBy": "access",
              "computerHandoff": {
                "id": "fix:signed-out/messenger",
                "title": "Sign Messenger back in",
                "state": "shown",
                "requestedAt": "2026-12-18T14:00:00.000Z",
                "acknowledgedAt": "2026-12-18T14:00:01.000Z"
              },
              "options": [
                { "id": "show-on-computer", "label": "Show on my computer", "looks": true, "role": "show-on-computer" },
                { "id": "later", "label": "Later", "role": "later" }
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
            """
        let card = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(cardJson.utf8))
        #expect(card.options.first?.role == .showOnComputer)
        #expect(card.computerHandoff?.state == .shown)
        #expect(card.computerHandoff?.acknowledgedAt != nil)
        #expect(card.phoneSignInNetwork == "messenger")

        let line = cardJson.replacingOccurrences(of: "messenger", with: "line")
        let shown = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(line.utf8))
        #expect(shown.phoneSignInNetwork == "line")
        let pin = line.replacingOccurrences(
            of: #""clips": []"#,
            with: #""needs": [{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}], "clips": []"#)
        let confirming = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(pin.utf8))
        #expect(confirming.phoneSignInNetwork == nil)

        let resultJson = """
            {
              "ref": "fix:signed-out/messenger",
              "kind": "fix",
              "changed": { "answer": "show-on-computer" },
              "computerHandoff": {
                "id": "fix:signed-out/messenger",
                "title": "Sign Messenger back in",
                "state": "shown",
                "requestedAt": "2026-12-18T14:00:00.000Z",
                "acknowledgedAt": "2026-12-18T14:00:01.000Z"
              },
              "doneSeen": { "state": "not_found", "line": "Shown in Life's menu bar on your computer" }
            }
            """
        let result = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(resultJson.utf8))
        #expect(result.computerHandoff?.state == .shown)
        #expect(result.leavesOpen)
    }
}
