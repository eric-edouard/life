import Foundation
import Wire

/// One named step of an action, as it passes (`report` on Life's side): its id, when it passed, and what it said.
public struct ActionStep: Sendable, Equatable, Identifiable {
    public var id: String
    /// The wire names this field `step`, not `kind`. Identity preserves that exact value.
    public var kind: ActionStepKind { ActionStepKind(rawValue: id) }
    public var passedAt: Date?
    public var detail: [String: String] = [:]

    public init(id: String, passedAt: Date? = nil, detail: [String: String] = [:]) {
        (self.id, self.passedAt, self.detail) = (id, passedAt, detail)
    }
}

public enum Retry: Sendable, Equatable {
    case allowed, no
}

/// What this device must have before it can tell it is him.
public enum DeviceProtection: Sendable, Equatable { case passcode, biometrics }

/// Why an action ended without its proof, and what the screen may offer.
public struct ActionFailure: Sendable, Equatable {
    /// The step it stopped at: the first of the plan that had not passed.
    public var step: String?
    public var reason: String
    public var retry: Retry
    /// The action may have gone through anyway (a send that may have gone, a start nobody confirmed): never run again blind.
    public var mayHaveHappened = false
    /// The connection failed, so the same tap is repeated with the same key; a result Life gave is a new tap next time.
    public var isSameTap = false
    /// What kind of error ended it (dropped, unreachable, failed, refused), for the phone's log: never Life's words.
    public var kind = "failed"
    /// A send Life refused because someone wrote in the chat since the ask: Life's own word for it, never decided here.
    public var wrote: Wrote?
    /// A send Google refused for this account, the draft's own sender: Life's own word for it, never read from `reason`.
    public var googleAddress: String?
    /// A send macOS refused because Life may not use this app: Life's own word for it, never read from `reason`.
    public var automationTarget: AnswerResult.AutomationTarget?
    /// A draft's messages that stopped partway (`AnswerResult.stopped`): some went; Try again answers its `remainder`.
    public var stopped: AnswerResult.Stopped?
    /// What this device lacked to check him: over once it has it.
    public var missing: DeviceProtection?

    public struct Wrote: Decodable, Sendable, Equatable {
        public let at: Date?
        public let by: String?
        public let text: String?
    }

    /// Whether the screen offers the same action again: Life allows it and nothing may have happened. The one rule, for
    /// the result screen and the create sheet alike.
    public var canTryAgain: Bool { retry == .allowed && !mayHaveHappened }

    /// No try of this tap reached Life: no connection was made, or the computer turned this phone away. One cut off
    /// among them ends as dropped (`LifeActions`), never as this.
    public var hasNeverLeft: Bool {
        isSameTap && [MCPError.unreachable.kind, MCPError.unknownPhone.kind].contains(kind)
    }

    public init(
        step: String? = nil, reason: String, retry: Retry, mayHaveHappened: Bool = false, isSameTap: Bool = false
    ) {
        (self.step, self.reason, self.retry) = (step, reason, retry)
        (self.mayHaveHappened, self.isSameTap) = (mayHaveHappened, isSameTap)
    }
}

/// Where one action stands, as every screen shows it. Only the server ends an action: past its limit it is `isLate`, still running.
public enum ActionState<Proof: Sendable & Equatable>: Sendable, Equatable {
    case idle
    /// Every step of the plan, passed or pending, and when the server's limit runs out.
    case running(steps: [ActionStep], limit: Date?)
    case succeeded(Proof, steps: [ActionStep])
    case failed(ActionFailure, steps: [ActionStep])

    public enum Event: Sendable {
        case started
        /// The plan of steps to come and the most seconds they may take (Life's first progress message).
        case planned([String], limitSeconds: Double?, at: Date)
        case passed(String, at: Date, detail: [String: String])
        case succeeded(Proof)
        case failed(ActionFailure)
    }

    /// When the server's limit runs out, while it runs.
    public var limit: Date? {
        if case .running(_, let limit) = self { return limit }
        return nil
    }

    public var isRunning: Bool {
        if case .running = self { return true }
        return false
    }

    public var steps: [ActionStep] {
        switch self {
        case .idle: []
        case .running(let steps, _), .succeeded(_, let steps), .failed(_, let steps): steps
        }
    }

    /// Past the server's limit and still running.
    public func isLate(at now: Date) -> Bool {
        guard case .running(_, let limit?) = self else { return false }
        return !(now < limit)
    }

    /// One reducer. A step the plan did not name is appended (a newer server never breaks an older app); a plan after a
    /// plan adds its new steps and keeps the passed ones (a repeated call, or the phone's own step before Life's).
    public mutating func apply(_ event: Event) {
        switch event {
        case .started: self = .running(steps: [], limit: nil)
        case .planned(let ids, let seconds, let at):
            guard case .running(var steps, var limit) = self else { return }
            steps += ids.filter { id in !steps.contains { $0.id == id } }.map { ActionStep(id: $0) }
            if let seconds { limit = at.addingTimeInterval(seconds) }
            self = .running(steps: steps, limit: limit)
        case .passed(let id, let at, let detail):
            switch self {
            case .running(var steps, let limit):
                if let index = steps.firstIndex(where: { $0.id == id }) {
                    steps[index].passedAt = at
                    steps[index].detail = detail
                } else {
                    steps.append(ActionStep(id: id, passedAt: at, detail: detail))
                }
                self = .running(steps: steps, limit: limit)
            case .failed(let failure, var steps):
                if let index = steps.firstIndex(where: { $0.id == id }) {
                    steps[index].passedAt = at
                    steps[index].detail = detail
                } else {
                    steps.append(ActionStep(id: id, passedAt: at, detail: detail))
                }
                self = .failed(failure, steps: steps)
            case .idle, .succeeded:
                return
            }
        case .succeeded(let proof): self = .succeeded(proof, steps: steps)
        case .failed(var failure):
            failure.step = failure.step ?? steps.first { $0.passedAt == nil }?.id
            self = .failed(failure, steps: steps)
        }
    }
}

/// How long an action may go with no word from the Mac: its button shows "Still working" after `stillWorkingAfter`,
/// and an answer with no plan ends after `noAnswerAfter`. Once a plan arrived, silence alone only shows "Still working"
/// until the server's own limit passes or the stream drops.
public enum MacSilence {
    public static let stillWorkingAfter: TimeInterval = 5
    public static let noAnswerAfter: TimeInterval = 20
    public static let noAnswer = "No answer from your computer"
}

extension ActionState.Event {
    /// A word from the Mac (Life's plan, a step it passed, its result), not the phone's own start, first plan or retry.
    public var isFromLife: Bool {
        switch self {
        case .started: false
        case .planned(let ids, _, _): !ids.isEmpty
        case .passed(let id, _, _): id != "connection_retry"
        case .succeeded, .failed: true
        }
    }
}

extension ActionFailure {
    /// The Mac said nothing for `MacSilence.noAnswerAfter`: the same tap may be tried again, with the same key.
    public static let noAnswer: ActionFailure = {
        var failure = ActionFailure(reason: MacSilence.noAnswer, retry: .allowed, isSameTap: true)
        failure.kind = "silent"
        return failure
    }()

    /// Life refused a tap that named an older version of the card, until its read says what changed (`DraftChanged`).
    public static let draftChanged = "This draft changed. Look at it again."

    /// The line a failed answer shows under its card, as is: who wrote since, else Life's reason, then, on an answer
    /// that `sends`, where to look before sending again when it may have gone (the draft's chat, else "the chat"). An
    /// answer that sends nothing never asks him to check a chat.
    public func line(sends: Bool, checking channel: String? = nil) -> String {
        if let by = wrote?.by { return "\(by) wrote since." }
        guard sends, mayHaveHappened, !reason.localizedCaseInsensitiveContains("check ") else { return reason }
        let chat = channel.flatMap { $0.isEmpty ? nil : $0 } ?? "the chat"
        return "\(reason) Check \(chat) before sending again."
    }

    /// A call that did not give its answer, as the action it was part of ends. A broken connection leaves the call
    /// possibly run, so it is repeated as the same tap; what Life refused is final.
    public init(_ error: MCPError, step: String? = nil) {
        switch error {
        case .refused(let why) where why.contains("this card changed since you saw it"):
            self.init(step: step, reason: Self.draftChanged, retry: .no)
        case .refused, .invalidArguments, .alreadyRemoved, .notPaired, .wrongCode:
            self.init(step: step, reason: error.reason, retry: .no)
        case .timedOut:
            // The tap's key stays (`isSameTap`); no button repeats it.
            self.init(step: step, reason: error.reason, retry: .no, mayHaveHappened: true, isSameTap: true)
        default: self.init(step: step, reason: error.reason, retry: .allowed, isSameTap: true)
        }
        kind = error.kind
    }
}

/// One progress message of Life's: the plan (always first), or a step passed.
public enum ActionProgress: Sendable, Equatable {
    case plan([String], limitSeconds: Double?)
    case step(String, at: Date?, detail: [String: String])

    public init?(_ message: Data) {
        guard let object = (try? JSONSerialization.jsonObject(with: message)) as? [String: Any] else { return nil }
        if let plan = object["plan"] as? [String] {
            self = .plan(plan, limitSeconds: (object["limitSeconds"] as? NSNumber)?.doubleValue)
        } else if let id = object["step"] as? String {
            let at = (object["at"] as? String).flatMap { Date(wire: $0) }
            let detail = object.filter { $0.key != "step" && $0.key != "at" }.mapValues { "\($0)" }
            self = .step(id, at: at, detail: detail)
        } else {
            return nil
        }
    }

    /// The event for the reducer; `now` stands in for a step with no instant.
    public func event<Proof>(at now: Date) -> ActionState<Proof>.Event {
        switch self {
        case .plan(let ids, let seconds): .planned(ids, limitSeconds: seconds, at: now)
        case .step(let id, let at, let detail): .passed(id, at: at ?? now, detail: detail)
        }
    }
}
