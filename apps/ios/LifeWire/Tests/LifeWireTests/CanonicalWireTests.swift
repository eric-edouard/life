import Foundation
import Testing
import Wire
@testable import LifeWire

struct CanonicalWireTests {
    @Test func optionMeaningComesFromRoleAndNeverItsIdentifier() throws {
        for (role, putOff) in [
            ("later", true), ("put-off", true), ("not-yet", false), ("start", false), ("decline", false),
            ("organization", false), ("send", false), ("show-on-computer", false), ("discard", false),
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

    @Test func draftDiscardAndNoReplyNeededDecodeByRoleAndClosure() throws {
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
                { "id": "opaque-discard", "label": "Custom discard label", "role": "discard", "discards": true },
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
        let discard = try #require(decoded.options.first { $0.role == .discard })
        #expect(discard.id == "opaque-discard")
        #expect(discard.discards == true)
        #expect(discard.closes == nil)
        #expect(!discard.isPutOff)
        let discardAnswer = try #require(decoded.answer(discard))
        #expect(discardAnswer.cardVersion == "0123456789abcdef")
        #expect(discardAnswer.options == ["opaque-discard"])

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

        let discardPayload =
            #"{"ref":"dec_draft_1","kind":"agent question","changed":{"state":"answered","outcome":"discarded"}}"#
        let discardResult = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(discardPayload.utf8))
        #expect(discardResult.changed?.outcome == .discarded)
        let closePayload =
            #"{"ref":"dec_draft_1","kind":"agent question","changed":{"state":"answered","outcome":"no_reply_needed"}}"#
        let closeResult = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(closePayload.utf8))
        #expect(closeResult.changed?.outcome == .noReplyNeeded)
    }

    @Test func computerHandoffDecodesOnCardAndAnswerResult() throws {
        let cardJson = """
            {
              "ref": "fix:messages-automation/test",
              "cardVersion": "abcdef0123456789",
              "group": "fix",
              "title": "Check Messages",
              "question": "Check Messages?",
              "asker": "Life",
              "doneSeenBy": "access",
              "computerHandoff": {
                "id": "fix:messages-automation/test",
                "title": "Check Messages",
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
        #expect(card.phoneSignInNetwork == nil)

        let resultJson = """
            {
              "ref": "fix:messages-automation/test",
              "kind": "fix",
              "changed": { "answer": "show-on-computer" },
              "computerHandoff": {
                "id": "fix:messages-automation/test",
                "title": "Check Messages",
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

    @Test func heyLifeReadinessAndRefusedSpokenTurnDecodeCleanly() throws {
        let readinessJson = """
            {
              "observedAt": "2026-12-21T14:00:00.000Z",
              "missedWakeTurns": [
                { "jobId": "job-1", "turnIndex": 2, "at": "2026-12-20T10:15:00.000Z" }
              ],
              "wakes": { "verified": 18, "refusedForVoice": 1, "windowDays": 7 },
              "provider": {
                "lastAnswerAt": "2026-12-21T13:56:00.000Z",
                "lastFailureAt": null
              },
              "voiceServerReachable": true
            }
            """
        let readiness = try JSONDecoder.wire.decode(HeyLifeReadiness.self, from: Data(readinessJson.utf8))
        #expect(readiness.wakes == .init(verified: 18, refusedForVoice: 1, windowDays: 7))
        #expect(readiness.voiceServerReachable == true)
        #expect(readiness.provider.lastAnswerAt != nil)
        #expect(readiness.provider.lastFailureAt == nil)
        #expect(readiness.missedWakeTurns.count == 1)
        #expect(readiness.missedWakeTurns[0].jobId == "job-1")
        #expect(readiness.missedWakeTurns[0].turnIndex == 2)

        let entryJson = """
            {
              "id": 42,
              "at": "2026-12-21T13:00:00.000Z",
              "words": "",
              "answer": null,
              "answeredAt": "2026-12-21T13:00:45.000Z",
              "error": "Life couldn't verify your voice.",
              "follows": null,
              "handed": [],
              "reactions": [],
              "refs": [],
              "spoken": { "turn": { "jobId": "job-refused", "turnIndex": 3 } }
            }
            """
        let entry = try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(entryJson.utf8))
        #expect(entry.spoken?.opening == nil)
        #expect(entry.spoken?.turn == .init(jobId: "job-refused", turnIndex: 3))
    }

    @Test func integrationAppearanceDecodesSolidPairAndAbsent() throws {
        func decodeIntegration(_ appearanceField: String) throws -> Integration {
            let json = """
                {
                  "id": "source:obsidian",
                  "name": "Obsidian",
                  "icon": "book",
                  "privacy": "Stays on this Mac.",
                  "group": "sources",
                  "state": "working",
                  "requirements": []\(appearanceField)
                }
                """
            return try JSONDecoder.wire.decode(Integration.self, from: Data(json.utf8))
        }

        let absent = try decodeIntegration("")
        #expect(absent.appearance == nil)

        let solid = try decodeIntegration(##","appearance":{"accent":"#7c3aed","symbol":"note.text"}"##)
        #expect(solid.appearance == IntegrationAppearance(accent: .solid("#7c3aed"), symbol: "note.text"))

        let pair = try decodeIntegration(
            ##","appearance":{"accent":{"light":"#112233","dark":"#aabbcc"},"symbol":"sparkles"}"##)
        #expect(
            pair.appearance
                == IntegrationAppearance(
                    accent: .pair(light: "#112233", dark: "#aabbcc"), symbol: "sparkles"))

        let encoded = try JSONEncoder().encode(pair.appearance)
        let roundTripped = try JSONDecoder().decode(IntegrationAppearance.self, from: encoded)
        #expect(roundTripped == pair.appearance)
    }
}
