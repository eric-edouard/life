import Foundation

/// The newest ask he typed in the app, as the thread knows it (`LifeThread.onAskedChange`).
public struct AskedAsk: Equatable, Sendable {
    /// What stands between this phone and Life.
    public enum Reach: Codable, Hashable, Sendable {
        case here, offline, computerNotAnswering, unknownPhone

        public var isOutOfReach: Bool { self != .here }
    }

    public enum Standing: Equatable, Sendable {
        case sending
        case waiting(count: Int, reach: Reach)
        /// Life has it, as this entry of the thread.
        case taken(entry: Int)
        /// It never reached Life, and why.
        case notSent(line: String)
        /// Answered, ended or stopped, as the thread shows it. `isWorkRunning`: an agent still works on what it handed over.
        case settled(isWorkRunning: Bool)
    }

    public let id: UUID
    public let words: String
    public let standing: Standing

    public init(id: UUID, words: String, standing: Standing) {
        (self.id, self.words, self.standing) = (id, words, standing)
    }
}

/// What the phone does outside Life for an ask typed in the app, as commands `AskedLiveActivity` carries out: pure, so
/// every rule is a test. His computer says every state once it has the ask; the phone starts the activity, says what
/// only it can know (on its way, waiting, never sent) and puts it away when he reads the answer here.
public struct AskedOutside: Equatable, Sendable {
    public enum Command: Equatable, Sendable {
        case start(UUID, AskedState)
        case update(UUID, AskedState)
        /// With this last state kept `stays` on the Lock Screen (nil: as it is, gone now).
        case end(UUID, AskedState?, stays: TimeInterval?)
    }

    private var followed: UUID?
    private var isShowing = false
    /// His computer wrote the state that shows: the phone changes no word of it.
    private var isComputers = false

    public init() {
        // Nothing followed yet.
    }

    /// The newest typed ask moved (nil: the thread started over). `isInFront`: he looks at Life now.
    public mutating func follow(_ ask: AskedAsk?, isInFront: Bool) -> [Command] {
        guard let ask else {
            defer { (followed, isShowing) = (nil, false) }
            return isShowing ? followed.map { [.end($0, nil, stays: nil)] } ?? [] : []
        }
        let state = Self.state(of: ask)
        if ask.id != followed {
            // iOS lets only an app in front start one; an ask already past its sending has nothing to start.
            (followed, isComputers) = (ask.id, false)
            isShowing = isInFront && state != nil
            return isShowing ? state.map { [.start(ask.id, $0)] } ?? [] : []
        }
        guard isShowing else { return [] }
        switch ask.standing {
        case .sending, .waiting, .taken:
            return isComputers ? [] : state.map { [.update(ask.id, $0)] } ?? []
        case .notSent:
            isShowing = false
            return [
                isInFront ? .end(ask.id, nil, stays: nil) : .end(ask.id, state, stays: HeyLifeActivityStep.endStays)
            ]
        case .settled(let isWorkRunning):
            // Read here, it needs no Lock Screen; work still running, or him away, leaves the end to his computer.
            guard isInFront, !isWorkRunning else { return [] }
            isShowing = false
            return [.end(ask.id, nil, stays: nil)]
        }
    }

    /// His computer's own state shows for this ask.
    public mutating func heardFromComputer(_ id: UUID) {
        if id == followed { isComputers = true }
    }

    /// The activity for this ask is gone: iOS refused it, he put it away, it ended, or a newer ask took its place. It
    /// never comes back.
    public mutating func gone(_ id: UUID) {
        if id == followed { isShowing = false }
    }

    private static func state(of ask: AskedAsk) -> AskedState? {
        let phase: AskedState.Phase? =
            switch ask.standing {
            case .sending: .sending
            case .waiting(let count, let reach): .waiting(count: count, reach: reach)
            case .taken(let entry): .answering(entry: entry, step: nil)
            case .notSent(let line): .entryEnded(entry: nil, line: line, canContinue: false)
            case .settled: nil
            }
        // The first words are enough on a Lock Screen, and ActivityKit holds 4 KB.
        return phase.map { AskedState(asked: ask.words.isEmpty ? nil : String(ask.words.prefix(300)), phase: $0) }
    }
}
