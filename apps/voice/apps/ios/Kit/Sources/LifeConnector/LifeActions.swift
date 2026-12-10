import Foundation
import Wire

/// What an action proves when it succeeds.
public enum ActionProof: Sendable, Equatable {
    case answered(AnswerResult)
    /// A change recorded (an appointment removed or restored).
    case recorded
}

extension AnswerRequest {
    /// This answer tapped again after `state`: on a bubble run that stopped with its remainder, the remainder card (the
    /// unsent bubbles alone), never the card whose first bubbles went; any other answer as it is.
    public func retried(after state: ActionState<ActionProof>) -> Self {
        guard case .failed(let failure, _) = state, let remainder = failure.stopped?.remainder, !leavesOpen else {
            return self
        }
        var again = self
        again.ref = remainder
        again.cardVersion = failure.stopped?.remainderCardVersion
        return again
    }
}

/// His actions on Life, as one machine each: they run the calls, turn progress and results into `ActionState` events and
/// decide what may be tried again. No state of its own: the store owns each action's state and applies the events in order.
public struct LifeActions: Sendable {
    public typealias Emit = @Sendable (ActionState<ActionProof>.Event) -> Void

    /// A call dropped or unreachable is repeated (the same tap, the same key) up to this many tries, `pause` apart.
    static let tries = 3

    private let api: any LifeAPI
    private let now: @Sendable () -> Date
    private let pause: @Sendable (Duration) async -> Void

    public init(
        api: any LifeAPI, now: @escaping @Sendable () -> Date = { Date() },
        pause: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    ) {
        (self.api, self.now, self.pause) = (api, now, pause)
    }

    private func progress(_ emit: @escaping Emit) -> @Sendable (Data) -> Void {
        { data in
            if let message = ActionProgress(data) { emit(message.event(at: now())) }
        }
    }

    private func decode<V: Decodable>(_ type: V.Type, _ text: String) -> V? {
        try? JSONDecoder.wire.decode(type, from: Data(text.utf8))
    }

    // MARK: Answer

    /// His answer to a check. `key` is made once at his tap and given again to every repeat of it: Life then returns the
    /// first call's result and sends nothing twice. A connection that drops is repeated; a `not sent` is a new tap. Every
    /// try goes to `target`, the Life it was decided for, and only while `isPaired` says its pairing holds (a Life
    /// paired again at the same address has another bearer), or nowhere.
    public func answer(
        _ request: AnswerRequest, key: String, for target: PairedLife,
        whilePaired isPaired: @escaping @MainActor @Sendable () -> Bool = { true }, emit: @escaping Emit
    ) async {
        emit(.started)
        var dropped = ActionFailure(reason: "", retry: .allowed)
        for attempt in 0..<Self.tries {
            if attempt > 0 {
                // The same tap again, with the same key: the screen and the phone's log say it was repeated and why.
                let detail = ["of": "\(Self.tries)", "try": "\(attempt + 1)", "why": dropped.reason]
                emit(.passed("connection_retry", at: now(), detail: detail))
                await pause(.seconds(2))
            }
            guard await isPaired() else { return emit(.failed(ActionFailure(.notPaired))) }
            do {
                let text = try await api.answerDecision(
                    request, answerKey: key, for: target.target, onProgress: progress(emit))
                guard let result = decode(AnswerResult.self, text) else {
                    return emit(.failed(Self.unreadable))
                }
                return emit(Self.ending(of: result))
            } catch {
                let failure = MCPError.of(error)
                if failure.isTransient {
                    dropped = ActionFailure(failure)
                } else {
                    return emit(.failed(ActionFailure(failure)))
                }
            }
        }
        emit(.failed(dropped))
    }

    private static let unreadable = ActionFailure(
        reason: "Life answered, but this app couldn't read it.",
        retry: .no, mayHaveHappened: true)

    static func ending(of result: AnswerResult) -> ActionState<ActionProof>.Event {
        if let stopped = result.stopped { return .failed(stoppedFailure(stopped)) }
        guard let send = result.send else { return .succeeded(.answered(result)) }
        switch send.state {
        case .notSent:
            var failure = ActionFailure(reason: notSentLine(send.reason), retry: send.canRetry == true ? .allowed : .no)
            failure.wrote = send.wrote
            return .failed(failure)
        case .mayHaveGone:
            let reason = send.reason?.trimmingCharacters(in: .whitespacesAndNewlines)
            return .failed(
                ActionFailure(
                    reason: reason.flatMap { $0.isEmpty ? nil : $0 } ?? "Life isn't sure if this sent.", retry: .no,
                    mayHaveHappened: true))
        case .pending:
            return .failed(
                ActionFailure(
                    reason: "The send had not ended when Life answered. Check the chat before sending again.",
                    retry: .no, mayHaveHappened: true))
        case .sent: return .succeeded(.answered(result))
        case .unknown:
            return .failed(
                ActionFailure(
                    reason: "Life answered in a way this app does not read. It may have gone.",
                    retry: .no, mayHaveHappened: true))
        }
    }

    /// A bubble run stopped after `sent` of `of`: with a `remainder`, the rest surely did not go and Try again answers
    /// it; without, the next may have gone, so nothing is offered again (he reads the chat first).
    static func stoppedFailure(_ stopped: AnswerResult.Stopped) -> ActionFailure {
        let went = "\(stopped.sent) of \(stopped.of) sent."
        let isSure = stopped.remainder != nil
        var failure = ActionFailure(
            reason: isSure ? "\(went) Not sent: \(stopped.why)" : "\(went) The next may have gone (\(stopped.why)).",
            retry: isSure ? .allowed : .no, mayHaveHappened: !isSure)
        failure.stopped = stopped
        return failure
    }

    /// Life's `not sent:` reason (`host/answer-result.ts`) as the card says it: its detail, else that nothing went.
    static func notSentLine(_ reason: String?) -> String {
        let detail = (reason ?? "").replacing(/^\s*not sent\s*:?\.?/.ignoresCase(), with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return detail.isEmpty ? "It did not go. Nothing was sent." : "Not sent: \(detail)"
    }

    /// One recorded change: no plan of the phone's, only the 10 seconds Life is first assumed to need.
    public func record(
        emit: @escaping Emit, _ change: @Sendable (@escaping @Sendable (Data) -> Void) async throws -> String
    ) async {
        emit(.started)
        emit(.planned([], limitSeconds: 10, at: now()))
        do {
            _ = try await change(progress(emit))
            emit(.passed("recorded", at: now(), detail: [:]))
            emit(.succeeded(.recorded))
        } catch {
            emit(.failed(ActionFailure(MCPError.of(error), step: "recorded")))
        }
    }
}
