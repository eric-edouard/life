import Foundation
import LifeWire
import Wire

/// One shared transport model and pure state machine for every moment the owner acts directly in a browser of Life's on
/// his computer (`POST /browser-turn`): sign-in CAPTCHAs, public page CAPTCHAs, and future handed-over browser pages.
public enum BrowserTurn {
    /// One action the owner sends in the picture's own points. An action on a superseded `generation` does nothing.
    public enum Action: Encodable, Sendable, Equatable {
        case press(generation: String, x: Double, y: Double)
        case drag(generation: String, fromX: Double, fromY: Double, toX: Double, toY: Double)

        public var generation: String {
            switch self {
            case .press(let generation, _, _): generation
            case .drag(let generation, _, _, _, _): generation
            }
        }

        private enum CodingKeys: String, CodingKey {
            case kind, generation, x, y, fromX, fromY, toX, toY
        }

        public func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .press(let generation, let x, let y):
                try container.encode("press", forKey: .kind)
                try container.encode(generation, forKey: .generation)
                try container.encode(x, forKey: .x)
                try container.encode(y, forKey: .y)
            case .drag(let generation, let fromX, let fromY, let toX, let toY):
                try container.encode("drag", forKey: .kind)
                try container.encode(generation, forKey: .generation)
                try container.encode(fromX, forKey: .fromX)
                try container.encode(fromY, forKey: .fromY)
                try container.encode(toX, forKey: .toX)
                try container.encode(toY, forKey: .toY)
            }
        }
    }

    /// One poll or action sent to `POST /browser-turn`.
    public struct LookRequest: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let action: Action?

        public init(ref: String, cardVersion: String, action: Action? = nil) {
            (self.ref, self.cardVersion, self.action) = (ref, cardVersion, action)
        }
    }

    /// The current browser picture as his computer shows it: JPEG bytes and its size in points. In memory alone.
    public struct View: Decodable, Sendable, Equatable {
        public let generation: String
        public let width: Double
        public let height: Double
        public let picture: Data

        public init(generation: String, width: Double, height: Double, picture: Data) {
            (self.generation, self.width, self.height, self.picture) = (generation, width, height, picture)
        }
    }

    /// What the turn came to on `POST /browser-turn`.
    public enum Outcome: String, UnknownTolerant, Sendable {
        case waiting, solved, signedIn, codeNeeded, approvalNeeded, failed
        case unknown
    }

    /// The host's reply to a `LookRequest`: outcome, plain reason, and the latest view while waiting.
    public struct Answer: Decodable, Sendable, Equatable {
        public let outcome: Outcome
        public let why: String
        public let view: View?
        public let approval: SiteSignIn.Approval?
        public let onePasswordOtp: SiteSignIn.OnePasswordOtp?

        public init(
            outcome: Outcome, why: String, view: View? = nil, approval: SiteSignIn.Approval? = nil,
            onePasswordOtp: SiteSignIn.OnePasswordOtp? = nil
        ) {
            self.approval = approval
            self.onePasswordOtp = onePasswordOtp
            (self.outcome, self.why, self.view) = (outcome, why, view)
        }
    }

    /// Whether a failed look means the host no longer holds the turn: a dropped connection says nothing of it.
    public static func endsTurn(_ error: MCPError) -> Bool {
        switch error {
        case .unreachable, .offline, .timedOut, .streamDropped, .cancelled: false
        default: true
        }
    }

    /// Pure interaction state for one active browser turn, shared by inline CAPTCHAs (sign-in or public) and testable
    /// directly without SwiftUI.
    public struct Flow: Equatable, Sendable {
        public var isActive: Bool = true
        public var isDone: Bool = false
        public var said: String?
        public private(set) var view: View?
        /// Queued presses/drags not yet answered by the host, sent strictly in order.
        public private(set) var actions: [Action] = []
        /// Terminal outcome returned when the turn moves on (`signedIn`, `codeNeeded`, `solved`, `failed`, `unknown`).
        public private(set) var endedOutcome: Outcome?
        public private(set) var challenge: Answer?

        public init() {}

        /// Queues a press on the current picture at `(x, y)` in the picture's own points.
        public mutating func press(x: Double, y: Double) {
            guard isActive, !isDone, let view else { return }
            actions.append(.press(generation: view.generation, x: x, y: y))
        }

        /// Queues a drag on the current picture from `(fromX, fromY)` to `(toX, toY)` in the picture's own points.
        public mutating func drag(fromX: Double, fromY: Double, toX: Double, toY: Double) {
            guard isActive, !isDone, let view else { return }
            actions.append(.drag(generation: view.generation, fromX: fromX, fromY: fromY, toX: toX, toY: toY))
        }

        /// Applies a host reply, after `sent` if the look carried an action. Ignores late replies once inactive.
        public mutating func finishLook(answer: Answer, after sent: Action?) {
            guard isActive, !isDone else { return }
            if sent != nil, !actions.isEmpty { actions.removeFirst() }
            said = nil
            switch answer.outcome {
            case .waiting:
                view = answer.view ?? view
                actions.removeAll { $0.generation != view?.generation }
            case .solved, .signedIn:
                isDone = true
                isActive = false
                endedOutcome = answer.outcome
                (view, actions) = (nil, [])
            case .codeNeeded, .approvalNeeded:
                isActive = false
                challenge = answer
                endedOutcome = answer.outcome
                (view, actions) = (nil, [])
            case .failed, .unknown:
                isActive = false
                endedOutcome = answer.outcome
                said = answer.why.isEmpty ? nil : answer.why
                (view, actions) = (nil, [])
            }
        }

        /// Applies a transport or server refusal. Transient disconnects keep the picture and drop only the sent action.
        public mutating func failLook(_ error: MCPError, after sent: Action?) {
            guard isActive, !isDone else { return }
            if sent != nil, !actions.isEmpty { actions.removeFirst() }
            said = error.reason
            guard BrowserTurn.endsTurn(error) else { return }
            isActive = false
            endedOutcome = .failed
            (view, actions) = (nil, [])
        }

        /// Stops accepting late replies and clears local picture/actions (e.g. Start over).
        public mutating func stop() {
            isActive = false
            (view, actions, said) = (nil, [], nil)
        }
    }
}
