@testable import LifeActions
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing

/// His Done on a row, Life recorded it but did not end its step. Its end says so in Life's words,
/// and the answer stands, never offered again (#753).
@MainActor @Test func aReleasedDoneThatLifeCouldNotEndSaysLifesReason() async throws {
    let life = FakeLife()
    life.answers = [
        { _ in
            #"{"ref":"dec_000000000002","kind":"agent question","send":null,"start":null,"changed":"#
                + #"{"requestForOwner":"dec_000000000002","options":["done"],"state":"answered","ended":"#
                + #"{"at":"2026-11-18T10:00:01.000Z","error":"Reminders did not take the change."}}}"#
        }
    ]
    let pause: @Sendable (Duration) async -> Void = { _ in }
    let actions = LifeActions(api: life, pause: pause)
    let state = Mutex(ActionState<ActionProof>.idle)
    await actions.answer(
        AnswerRequest(ref: "dec_000000000002", options: ["done"]), key: "tap-1",
        for: PairedLife(origin: lifeA, generation: 0)
    ) { event in
        state.withLock { $0.apply(event) }
    }
    let ended = state.withLock { $0 }
    let said = try #require(ended.heldAnswerWords(as: "Done"))
    #expect(said.words == "Your answer was recorded. Reminders did not take the change." && !said.isDone)
    guard case .succeeded = ended else {
        Issue.record("expected it answered, got \(ended)")
        return
    }
    #expect(life.keys.withLock { $0 } == ["tap-1"])
    #expect(ActionState<ActionProof>.succeeded(.recorded, steps: []).heldAnswerWords(as: "Done")?.words == "Done")
    let failure = ActionFailure(reason: "Life is out of reach.", retry: .no)
    #expect(ActionState<ActionProof>.failed(failure, steps: []).heldAnswerWords(as: "Done")?.isDone == false)
}

/// Outgoing sends answered from a notification follow `DraftDelivery`: an uncertain send (`may_have_gone` / `pending`)
/// says "May have gone." and a lost final response after the `confirmed` step says "Sent.", never "Not done".
@Test func notificationOutcomeMatchesDraftDeliveryForUncertainAndConfirmedSends() throws {
    let raw = """
        {"ref":"dec_send","cardVersion":"0000000000000000","pushId":"0123456789abcdef","group":"agent question","title":"Reply to Maya",\
        "question":"Send this?","asker":"life","clips":[],"likelyPeople":[],"links":[],\
        "draft":{"to":"Maya","channel":"WhatsApp","text":"Thursday works"},\
        "options":[{"id":"send","label":"Send","outgoing":true}]}
        """
    let ownerRequest = try #require(OwnerRequestNotification.decodeRequestForOwner(raw))
    let request = AnswerRequest(ref: ownerRequest.ref, options: ["send"], cardVersion: ownerRequest.cardVersion)

    // Uncertain send (`may_have_gone` / `pending`): `.failed` with `mayHaveHappened: true`.
    let uncertain = ActionState<ActionProof>.failed(
        ActionFailure(reason: "Life isn't sure if this sent.", retry: .no, mayHaveHappened: true), steps: [])
    let uncertainResult = uncertain.notificationOutcome(for: ownerRequest, request: request)
    #expect(uncertainResult.word == "May have gone.")
    #expect(uncertainResult.line.contains("WhatsApp"))

    // Lost final response AFTER `confirmed` step passed: `DraftDelivery` is `.sent`.
    var confirmedStep = ActionStep(id: "confirmed")
    confirmedStep.passedAt = .now
    let lostAfterConfirm = ActionState<ActionProof>.failed(
        ActionFailure(reason: "Connection lost.", retry: .allowed, isSameTap: true), steps: [confirmedStep])
    let confirmedResult = lostAfterConfirm.notificationOutcome(for: ownerRequest, request: request)
    #expect(confirmedResult.word == "Sent.")
    #expect(confirmedResult.line == "Sent to Maya.")

    // Re-paired before any outcome landed (`.idle`): never tells him to retry blindly.
    let unknownResult = ActionState<ActionProof>.idle.notificationOutcome(for: ownerRequest, request: request)
    #expect(unknownResult.word == "Not sure.")
    #expect(unknownResult.line.contains("before trying again"))

    // Second Send tap while the first send is still running (awaiting handoff, or handed and awaiting confirmation):
    // never reports "Not sent.".
    let awaitingHandoff = ActionState<ActionProof>.running(steps: [], limit: nil)
        .notificationOutcome(for: ownerRequest, request: request)
    #expect(awaitingHandoff.word == "Sending…")

    var handedStep = ActionStep(id: "handed")
    handedStep.passedAt = .now
    let awaitingConfirm = ActionState<ActionProof>.running(steps: [handedStep], limit: nil)
        .notificationOutcome(for: ownerRequest, request: request)
    #expect(awaitingConfirm.word == "Sending…")

    // Later already in flight when the owner taps Send: returns `anotherAnswerRunning` -> "Not sent.", never "Sending…".
    let conflict = ActionState<ActionProof>.anotherAnswerRunning.notificationOutcome(
        for: ownerRequest, request: request)
    #expect(conflict.word == "Not sent.")
    #expect(conflict.line.contains("Another answer is still running"))

    // A calendar addition (`changed.added.error`) that failed after Life recorded the answer
    // must report "Not done" with Life's reason, never "Done".
    let addRequest = try #require(
        OwnerRequestNotification.decodeRequestForOwner(
            """
            {"ref":"dec_cal","cardVersion":"0000000000000000","pushId":"0123456789abcdef","group":"agent question","title":"Dentist",\
            "question":"Add to calendar?","asker":"life","clips":[],"likelyPeople":[],"links":[],\
            "options":[{"id":"add","label":"Add","adds":true}]}
            """))
    let addedError = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            (#"{"ref":"dec_cal","kind":"agent question","send":null,"start":null,"changed":"#
                + #"{"requestForOwner":"dec_cal","options":["add"],"state":"answered","added":{"error":"Calendar denied."}}}"#)
                .utf8))
    let calOutcome = ActionState<ActionProof>.succeeded(.answered(addedError), steps: [])
        .notificationOutcome(for: addRequest, request: AnswerRequest(ref: "dec_cal", options: ["add"]))
    #expect(calOutcome.word == "Not done")
    #expect(calOutcome.line == "Your answer was recorded. Calendar denied.")

    // "I'm at my Mac" on an access card when permission is still missing (`doneSeen.state = "not_found"`): uses
    // `AnswerOutcome.of` so the notification shows "Asked on your Mac" instead of "Done".
    let accessRequest = try #require(
        OwnerRequestNotification.decodeRequestForOwner(
            """
            {"ref":"dec_access","cardVersion":"0000000000000000","pushId":"0123456789abcdef","group":"fix","title":"Give Life Contacts access",\
            "question":"At your Mac?","asker":"life","doneSeenBy":"access","clips":[],"likelyPeople":[],"links":[],\
            "options":[{"id":"at-mac","label":"I'm at my Mac","looks":true}]}
            """))
    let accessPending = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"dec_access","kind":"agent question","send":null,"start":null,"doneSeen":{"state":"not_found","line":"Asked on your Mac"}}"#
                .utf8))
    let accessOutcome = ActionState<ActionProof>.succeeded(.answered(accessPending), steps: [])
        .notificationOutcome(for: accessRequest, request: AnswerRequest(ref: "dec_access", options: ["at-mac"]))
    #expect(accessOutcome.word == "Still open")
    #expect(accessOutcome.line == "Asked on your Mac")

    // Running "I'm at my Mac" access check produces no header outcome (button spins in place).
    let runningAccess = AnswerOutcome.of(
        .running(steps: [], limit: nil), option: accessRequest.options.first, needs: accessRequest.needs,
        doneSeenBy: accessRequest.doneSeenBy)
    #expect(runningAccess == nil)
}
