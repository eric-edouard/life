@testable import LifeActions
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

private final class Clock: Sendable {
    private let time = Mutex(Date(timeIntervalSince1970: 0))
    var now: Date { time.withLock { $0 } }
    func pass(_ seconds: TimeInterval) { time.withLock { $0 += seconds } }
}

@MainActor private final class Traces {
    var ended: [(key: String, tap: String?, state: ActionState<ActionProof>)] = []
}

@MainActor private func runs(_ clock: Clock, _ traces: Traces) -> ActionRuns<String> {
    ActionRuns(
        now: { clock.now }, trace: { key, tap, state, _, _, _ in traces.ended.append((key, tap, state)) },
        beat: { try await Task.sleep(for: .milliseconds(5)) })
}

/// An action's events apply in order, its success runs `succeeded` in the step that applies it, a second tap while it
/// runs is ignored, and its end is traced once.
@MainActor @Test func anActionAppliesItsEventsInOrderAndIsTracedOnce() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    var succeeded = 0
    let run = await book.perform("matter:m1", succeeded: { succeeded += 1 }) { emit in
        emit(.started)
        let again = await book.perform("matter:m1") { _ in Issue.record("a second tap ran") }
        #expect(!again.isSilenced)
        emit(.succeeded(.recorded))
    }
    #expect(!run.isSilenced && run.outcome == .succeeded(.recorded, steps: []) && succeeded == 1)
    #expect(book["matter:m1"] == .succeeded(.recorded, steps: []))
    #expect(traces.ended.map(\.key) == ["matter:m1"])
}

/// An answer with no plan ends not done after `MacSilence.noAnswerAfter`: while its call stays open it still holds the
/// card and applies a late result; if the call closes without one it ends as `noAnswer`. An action with no tap never
/// ends on silence.
@MainActor @Test func anAnswerEndsOnTheMacsSilenceWhenNoPlanArrives() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let silenced = await book.perform("answer:obs_1", tap: "tap-1") { emit in
        emit(.started)
        clock.pass(MacSilence.noAnswerAfter + 1)
        while await MainActor.run(body: { book["answer:obs_1"]?.isRunning == true }) {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }
    #expect(silenced.isSilenced)
    guard case .failed(let failure, _)? = book["answer:obs_1"] else {
        Issue.record("not ended on silence")
        return
    }
    #expect(failure.reason == MacSilence.noAnswer)
    #expect(silenced.outcome == book["answer:obs_1"])
    #expect(traces.ended.map(\.tap) == ["tap-1"])

    let quiet = await book.perform("matter:m1") { emit in
        emit(.started)
        clock.pass(MacSilence.noAnswerAfter + 1)
        try? await Task.sleep(for: .milliseconds(50))
        emit(.succeeded(.recorded))
    }
    #expect(!quiet.isSilenced && quiet.outcome == .succeeded(.recorded, steps: []))
    #expect(book["matter:m1"] == .succeeded(.recorded, steps: []))
}

/// The answer running on a card is known while it runs, and only then; another pairing forgets it, and the old run's
/// late events land on nothing.
@MainActor @Test func theRunningAnswerIsKnownWhileItRunsWithinItsPairing() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_1", options: ["send"])
    await book.performAnswer(send, under: "answer:obs_1", tap: "tap-1") { emit in
        emit(.started)
        await MainActor.run { #expect(book.runningAnswer(on: "obs_1") == send) }
        emit(.succeeded(.recorded))
    }
    #expect(book.runningAnswer(on: "obs_1") == nil)

    await book.performAnswer(send, under: "answer:obs_1", tap: "tap-2") { emit in
        emit(.started)
        await MainActor.run { book.startOver(pairing: 1) }
        emit(.succeeded(.recorded))
    }
    #expect(book.pairing == 1 && book["answer:obs_1"] == nil && book.runningAnswer(on: "obs_1") == nil)
    // The run begun under the earlier pairing traces nothing at its end.
    #expect(traces.ended.map(\.tap) == ["tap-1"])
}

/// A second answer on a card while one runs under its key is ignored, and the running one stays the card's answer.
@MainActor @Test func aSecondAnswerOnARunningCardIsIgnored() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_1", options: ["send"])
    let later = AnswerRequest(ref: "obs_1", options: ["later"])
    await book.performAnswer(send, under: "answer:obs_1", tap: "tap-1") { emit in
        emit(.started)
        let again = await book.performAnswer(later, under: "answer:obs_1", tap: "tap-2") { _ in
            Issue.record("a second answer ran")
        }
        #expect(!again.isSilenced && again.outcome.isRunning)
        await MainActor.run { #expect(book.runningAnswer(on: "obs_1") == send) }
        emit(.succeeded(.recorded))
    }
    #expect(book.runningAnswer(on: "obs_1") == nil)
}

/// An answer silenced while its call is still open holds the card until the call closes, then a newer answer can run.
@MainActor @Test func aSilencedAnswerHoldsCardUntilItsCallClosesThenAllowsNewerAnswer() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_1", options: ["send"])
    let later = AnswerRequest(ref: "obs_1", options: ["later"])
    let (firstEnds, endFirst) = AsyncStream.makeStream(of: Void.self)
    let first = Task {
        await book.performAnswer(send, under: "answer:obs_1", tap: "tap-1") { emit in
            emit(.started)
            for await _ in firstEnds {}
        }
    }
    while book["answer:obs_1"]?.isRunning != true { try? await Task.sleep(for: .milliseconds(5)) }
    clock.pass(MacSilence.noAnswerAfter + 1)
    while book["answer:obs_1"]?.isRunning == true { try? await Task.sleep(for: .milliseconds(5)) }

    // While the first call is still open, a second answer is refused.
    let refused = await book.performAnswer(later, under: "answer:obs_1", tap: "tap-2") { _ in
        Issue.record("a second answer ran while first call was still open")
    }
    #expect(refused.outcome == .failed(.noAnswer, steps: []))
    #expect(book.runningAnswer(on: "obs_1") == send)

    endFirst.finish()
    let firstResult = await first.value
    #expect(firstResult.isSilenced)
    #expect(firstResult.outcome == .failed(.noAnswer, steps: []))
    #expect(book.runningAnswer(on: "obs_1") == nil)

    // Once the first call closed, a newer answer runs cleanly.
    let secondResult = await book.performAnswer(later, under: "answer:obs_1", tap: "tap-2") { emit in
        emit(.started)
        emit(.succeeded(.recorded))
    }
    #expect(!secondResult.isSilenced)
    #expect(secondResult.outcome == .succeeded(.recorded, steps: []))
    #expect(book.runningAnswer(on: "obs_1") == nil)
}

/// A1: A calendar add silent for 25 s with heartbeats (plan arrived), then success: "Still working", then confirmed.
@MainActor @Test func calendarAddSilentTwentyFiveSecondsThenSuccess() async throws {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let add = AnswerRequest(ref: "obs_cal", options: ["add"])
    let addedResult: AnswerResult = try JSONDecoder.wire.decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"obs_cal","kind":"agent question","changed":{"answer":"add","added":{"eventId":"ev_1"}}}"#.utf8))
    let run = await book.performAnswer(add, under: "answer:obs_cal", tap: "tap-cal") { emit in
        emit(.started)
        emit(.planned(["recorded", "added"], limitSeconds: 60, at: clock.now))
        while await MainActor.run(body: { book["answer:obs_cal"]?.limit == nil }) {
            try? await Task.sleep(for: .milliseconds(5))
        }
        clock.pass(25)
        try? await Task.sleep(for: .milliseconds(30))
        let stillWorking = await MainActor.run { book.isStillWorking("answer:obs_cal") }
        let stillRunning = await MainActor.run { book["answer:obs_cal"]?.isRunning == true }
        #expect(stillWorking && stillRunning)
        emit(.succeeded(.answered(addedResult)))
    }
    #expect(!run.isSilenced)
    #expect(run.outcome.isConfirmed(isSend: false))
}

/// A1: Forgetting an old success (e.g. Undo) at the moment of a new tap prevents a premature green check while Face ID runs.
@MainActor @Test func oldSuccessForgottenBeforeNewTapPreventsPrematureCheck() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    _ = await book.perform("answer:obs_face", tap: "undo-1") { emit in
        emit(.started)
        emit(.succeeded(.recorded))
    }
    #expect(book["answer:obs_face"]?.isConfirmed(isSend: false) == true)
    // Tapping a new option forgets the old Undo success immediately (before Face ID completes).
    book.forget("answer:obs_face")
    #expect((book["answer:obs_face"] ?? .idle).isConfirmed(isSend: false) == false)
}

/// A1/A2: Over 20 s of silence after a plan arrived stays running, then `confirmed` turns solid and green.
@MainActor @Test func silenceOverTwentySecondsAfterPlanAppliesConfirmed() async throws {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_slow", options: ["send"])
    let sentProof = ActionProof.answered(
        try JSONDecoder.wire.decode(
            AnswerResult.self, from: Data(#"{"ref":"obs_slow","kind":"agent question","send":{"state":"sent"}}"#.utf8)))
    let run = await book.performAnswer(send, under: "answer:obs_slow", tap: "tap-slow") { emit in
        emit(.started)
        emit(.planned(["handed", "confirmed"], limitSeconds: 120, at: clock.now))
        while await MainActor.run(body: { book["answer:obs_slow"]?.limit == nil }) {
            try? await Task.sleep(for: .milliseconds(5))
        }
        clock.pass(25)
        try? await Task.sleep(for: .milliseconds(30))
        let stillRunning = await MainActor.run { book["answer:obs_slow"]?.isRunning == true }
        #expect(stillRunning)
        emit(.passed("confirmed", at: clock.now, detail: ["part": "1", "of": "1"]))
        emit(.succeeded(sentProof))
    }
    #expect(!run.isSilenced)
    #expect(DraftDelivery(book["answer:obs_slow"] ?? .idle) == .sent)
}

/// A1/A2: Past the server limit, the open call still holds the card (refusing a second answer), and a late `confirmed`
/// from that call is applied.
@MainActor @Test func pastServerLimitHoldsCardAndAppliesLateConfirmed() async throws {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_late", options: ["send"])
    let later = AnswerRequest(ref: "obs_late", options: ["later"])
    let sentProof = ActionProof.answered(
        try JSONDecoder.wire.decode(
            AnswerResult.self, from: Data(#"{"ref":"obs_late","kind":"agent question","send":{"state":"sent"}}"#.utf8)))
    let (release, finish) = AsyncStream.makeStream(of: Void.self)
    let first = Task {
        await book.performAnswer(send, under: "answer:obs_late", tap: "tap-late") { emit in
            emit(.started)
            emit(.planned(["handed", "confirmed"], limitSeconds: 30, at: clock.now))
            for await _ in release {}
            emit(.passed("confirmed", at: clock.now, detail: ["part": "1", "of": "1"]))
            emit(.succeeded(sentProof))
        }
    }
    while book["answer:obs_late"]?.limit == nil { try? await Task.sleep(for: .milliseconds(5)) }
    clock.pass(31)
    while book["answer:obs_late"]?.isRunning == true { try? await Task.sleep(for: .milliseconds(5)) }

    // While the call is still open, a second answer is refused.
    let second = await book.performAnswer(later, under: "answer:obs_late", tap: "tap-second") { _ in
        Issue.record("a second answer must not start while the first call is still open")
    }
    #expect(book.runningAnswer(on: "obs_late") == send)
    _ = second

    // Late `confirmed` and result from the still-open call are applied.
    finish.finish()
    let run = await first.value
    #expect(DraftDelivery(run.outcome) == .sent)
    #expect(DraftDelivery(book["answer:obs_late"] ?? .idle) == .sent)
}

/// Reopened page keeps the last answer fact after `mayHaveGone` or `succeeded` until `forgetAnswer` or `startOver`,
/// and `trackRemainder` preserves cumulative `priorConfirmed` across a second stop inside the remainder.
@MainActor @Test func cardAnswerPersistsAfterCompletionAndTracksRemainderOffset() async throws {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_reopen", options: ["send"])
    let sentProof = ActionProof.answered(
        try JSONDecoder.wire.decode(
            AnswerResult.self, from: Data(#"{"ref":"obs_reopen","kind":"agent question","send":{"state":"sent"}}"#.utf8)
        ))

    // After mayHaveGone, cardAnswer stays so a reopened page sees MayHaveGone (never re-enabling Send).
    _ = await book.performAnswer(send, under: "answer:obs_reopen", tap: "tap-1") { emit in
        emit(.started)
        emit(.failed(ActionFailure(reason: "Lost", retry: .no, mayHaveHappened: true)))
    }
    #expect(book.runningAnswer(on: "obs_reopen") == nil)
    #expect(book.cardAnswer(on: "obs_reopen")?.request == send)
    let reopenedBar = DraftBarState.of(
        action: book["answer:obs_reopen"] ?? .idle,
        tapped: book.cardAnswer(on: "obs_reopen")?.request.options.first,
        send: "send", isRedrafting: false)
    #expect(reopenedBar == .mayHaveGone)

    // Forget clears it; a fresh success also persists until startOver.
    book.forget("answer:obs_reopen")
    book.forgetAnswer(on: "obs_reopen")
    #expect(book.cardAnswer(on: "obs_reopen") == nil)

    _ = await book.performAnswer(send, under: "answer:obs_reopen", tap: "tap-2") { emit in
        emit(.started)
        emit(.succeeded(sentProof))
    }
    #expect(book.cardAnswer(on: "obs_reopen")?.request == send)
    #expect(book["answer:obs_reopen"]?.isConfirmed(isSend: true) == true)

    // Remainder send preserves priorConfirmed = 2, then second stop accumulates to 3.
    let rem1 = AnswerRequest(ref: "obs_rem1", options: ["send"], cardVersion: "v2")
    book.trackRemainder(rootRef: "obs_reopen", request: rem1, priorConfirmed: 2)
    _ = await book.performAnswer(rem1, under: "answer:obs_rem1", tap: "tap-3") { emit in
        emit(.started)
        emit(.passed("confirmed", at: clock.now, detail: ["part": "1", "of": "2"]))
        var fail = ActionFailure(reason: "1 of 2 sent. Offline.", retry: .allowed)
        fail.stopped = AnswerResult.Stopped(
            sent: 1, of: 2, remainder: "obs_rem2", remainderCardVersion: "v3", why: "Offline")
        emit(.failed(fail))
    }
    let afterRem1 = book.cardAnswer(on: "obs_reopen")
    #expect(afterRem1?.activeRef == "obs_rem1")
    #expect(afterRem1?.priorConfirmed == 2)
    let delivery1 = DraftDelivery(book["answer:obs_rem1"] ?? .idle).offset(by: afterRem1?.priorConfirmed ?? 0)
    #expect(delivery1 == .partlySent(sent: 3, of: 4))
    #expect(!delivery1.isDrafted(bubble: 0) && !delivery1.isDrafted(bubble: 1) && !delivery1.isDrafted(bubble: 2))
    #expect(delivery1.isDrafted(bubble: 3))

    book.startOver(pairing: 1)
    #expect(book.cardAnswer(on: "obs_reopen") == nil)
}

/// Finding 2: `cardAnswers` belongs to `(ref, version)` and a fresh open read begun AFTER the answer finished drops
/// finished answers (Later returned, undo elsewhere, new version) while never dropping a running answer, a read begun
/// before the answer finished, or "may have gone" for the SAME version.
@MainActor @Test func cardAnswerVersionScopingAndFreshReadReconciliation() async throws {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)

    // 1. v1 partly sent -> v2 opens clean with Send.
    let sendV1 = AnswerRequest(ref: "obs_v", options: ["send"], cardVersion: "v1")
    _ = await book.performAnswer(sendV1, under: "answer:obs_v", tap: "t1") { emit in
        emit(.started)
        var fail = ActionFailure(reason: "2 of 4 sent. Lena wrote since.", retry: .allowed)
        fail.stopped = AnswerResult.Stopped(
            sent: 2, of: 4, remainder: "obs_v_rem", remainderCardVersion: "v1r", why: "Lena wrote since")
        emit(.failed(fail))
    }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") != nil)
    #expect(book.cardAnswer(on: "obs_v", version: "v2") == nil)

    // Read begun BEFORE finish does NOT clear; read begun AFTER finish clears when v2 is open.
    let beforeFinish = clock.now
    clock.advance(by: 2)
    book.reconcileOpenCards([("obs_v", "v2")], readStarted: beforeFinish) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") != nil)
    book.reconcileOpenCards([("obs_v", "v2")], readStarted: clock.now) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") == nil)

    // 2. v1 may-have-gone -> v1 stays blocked even after a fresh read, while v2 can send cleanly.
    _ = await book.performAnswer(sendV1, under: "answer:obs_v", tap: "t2") { emit in
        emit(.started)
        emit(.failed(ActionFailure(reason: "Lost", retry: .no, mayHaveHappened: true)))
    }
    let readBeforeMayHaveGone = clock.now
    clock.advance(by: 2)
    book.reconcileOpenCards([("obs_v", "v1")], readStarted: clock.now) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") != nil)
    #expect(book.cardAnswer(on: "obs_v", version: "v2") == nil)
    // Read begun BEFORE answer finished never drops even for v2.
    book.reconcileOpenCards([("obs_v", "v2")], readStarted: readBeforeMayHaveGone) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") != nil)
    // Fresh read of v2 drops v1's may-have-gone so v2 starts clean.
    book.reconcileOpenCards([("obs_v", "v2")], readStarted: clock.now) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_v", version: "v1") == nil)

    // 3. Later returns with its buttons; undo elsewhere reopens cleanly and does not auto-close.
    let later = AnswerRequest(ref: "obs_later", options: ["later"], cardVersion: nil)
    _ = await book.performAnswer(later, under: "answer:obs_later", tap: "t3") { emit in
        emit(.started)
        emit(.succeeded(.recorded))
    }
    #expect(book.cardAnswer(on: "obs_later", version: "v1") != nil)
    let readBeforeLater = clock.now
    clock.advance(by: 2)
    book.reconcileOpenCards([("obs_later", "v1")], readStarted: readBeforeLater) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_later", version: "v1") != nil)
    book.reconcileOpenCards([("obs_later", "v1")], readStarted: clock.now) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_later", version: "v1") == nil)
    #expect(book["answer:obs_later"] == nil)

    // 4. Undo elsewhere on a succeeded answer clears both book and cardAnswers so reopened card does not auto-close.
    let done = AnswerRequest(ref: "obs_undo", options: ["confirm"], cardVersion: "v1")
    _ = await book.performAnswer(done, under: "answer:obs_undo", tap: "t4") { emit in
        emit(.started)
        emit(.succeeded(.recorded))
    }
    clock.advance(by: 2)
    book.reconcileOpenCards([("obs_undo", "v1")], readStarted: clock.now) { "answer:\($0)" }
    #expect(book.cardAnswer(on: "obs_undo", version: "v1") == nil)
    #expect(book["answer:obs_undo"] == nil)
}
