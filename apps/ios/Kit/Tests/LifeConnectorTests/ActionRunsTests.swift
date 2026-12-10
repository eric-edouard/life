@testable import LifeActions
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing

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
    let silenced = await book.perform("matter:m1", succeeded: { succeeded += 1 }) { emit in
        emit(.started)
        let again = await book.perform("matter:m1") { _ in Issue.record("a second tap ran") }
        #expect(!again)
        emit(.succeeded(.recorded))
    }
    #expect(!silenced && succeeded == 1)
    #expect(book["matter:m1"] == .succeeded(.recorded, steps: []))
    #expect(traces.ended.map(\.key) == ["matter:m1"])
}

/// An answer the Mac says nothing about ends not done after `MacSilence.noAnswerAfter`: traced once, and its late
/// success applies nothing. An action with no tap never ends on silence.
@MainActor @Test func anAnswerEndsOnTheMacsSilenceAndItsLateEventsApplyNothing() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let silenced = await book.perform("answer:obs_1", tap: "tap-1") { emit in
        emit(.started)
        clock.pass(MacSilence.noAnswerAfter + 1)
        while await MainActor.run(body: { book["answer:obs_1"]?.isRunning == true }) {
            try? await Task.sleep(for: .milliseconds(5))
        }
        emit(.succeeded(.recorded))
    }
    #expect(silenced)
    guard case .failed(let failure, _)? = book["answer:obs_1"] else {
        Issue.record("not ended on silence")
        return
    }
    #expect(failure.reason == MacSilence.noAnswer)
    #expect(traces.ended.map(\.tap) == ["tap-1"])

    let quiet = await book.perform("matter:m1") { emit in
        emit(.started)
        clock.pass(MacSilence.noAnswerAfter + 1)
        try? await Task.sleep(for: .milliseconds(50))
        emit(.succeeded(.recorded))
    }
    #expect(!quiet && book["matter:m1"] == .succeeded(.recorded, steps: []))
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
        #expect(!again)
        await MainActor.run { #expect(book.runningAnswer(on: "obs_1") == send) }
        emit(.succeeded(.recorded))
    }
    #expect(book.runningAnswer(on: "obs_1") == nil)
}

/// An answer silenced by the Mac that ends late leaves a newer answer on the same card running.
@MainActor @Test func aSilencedAnswersLateEndLeavesANewerAnswerRunning() async {
    let (clock, traces) = (Clock(), Traces())
    let book = runs(clock, traces)
    let send = AnswerRequest(ref: "obs_1", options: ["send"])
    let later = AnswerRequest(ref: "obs_1", options: ["later"])
    let (firstEnds, endFirst) = AsyncStream.makeStream(of: Void.self)
    let (secondEnds, endSecond) = AsyncStream.makeStream(of: Void.self)
    let first = Task {
        await book.performAnswer(send, under: "answer:obs_1", tap: "tap-1") { emit in
            emit(.started)
            for await _ in firstEnds {}
        }
    }
    while book["answer:obs_1"]?.isRunning != true { try? await Task.sleep(for: .milliseconds(5)) }
    clock.pass(MacSilence.noAnswerAfter + 1)
    while book["answer:obs_1"]?.isRunning == true { try? await Task.sleep(for: .milliseconds(5)) }

    let second = Task {
        await book.performAnswer(later, under: "answer:obs_1", tap: "tap-2") { emit in
            emit(.started)
            for await _ in secondEnds {}
            emit(.succeeded(.recorded))
        }
    }
    while book.runningAnswer(on: "obs_1") != later { try? await Task.sleep(for: .milliseconds(5)) }
    endFirst.finish()
    #expect(await first.value)
    #expect(book.runningAnswer(on: "obs_1") == later)

    endSecond.finish()
    #expect(await !second.value)
    #expect(book.runningAnswer(on: "obs_1") == nil)
}
