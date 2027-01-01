import Foundation

/// What the Live Activity shows: a brief overview of what Life is doing about the newest thing he asked, exactly as
/// ActivityKit keeps and decodes it. Life on his computer composes it (`agent-service/main-session/live-activities.ts`)
/// and pushes it; the phone fills in only what the computer can't say (his voice being heard, words on their way, a
/// send). `LifeActivityPresentation` is the only thing that draws it. The wire is `LifeActivityState` in
/// `apps/push-relay/push.ts`: keep them alike.
public struct LifeActivityState: Codable, Hashable, Sendable, Identifiable {
    /// What it is about: the ask or the send that leads it.
    public enum Lead: Codable, Hashable, Sendable {
        /// An ask by voice.
        case heyLife(state: SpokenAskState)
        /// An ask typed in the app.
        case asked(state: AskedState)
        /// An answer of his that sends something, still going. The phone's alone: never pushed.
        case send(state: SendState)
        /// A dictation for Life's chat, going on with the app away. The phone's alone: never pushed.
        case dictating(state: DictatingState)
    }

    /// What Life can't go on without.
    public enum Need: String, Codable, Hashable, Sendable { case face = "faceID" }

    /// One agent at work, as the agents' pill shows it.
    public struct Agent: Codable, Hashable, Sendable {
        public var provider: String?
        public var doing: String?
        public var title: String?
        public var done: Int?
        public var total: Int?
        public var isSilent: Bool

        public init(
            provider: String? = nil, doing: String? = nil, title: String? = nil, done: Int? = nil, total: Int? = nil,
            isSilent: Bool = false
        ) {
            (self.provider, self.doing, self.title) = (provider, doing, title)
            (self.done, self.total, self.isSilent) = (done, total, isSilent)
        }

        /// How far along it is, 0 to 1; nil when it gave no steps.
        public var progress: Double? {
            guard let done, let total, total > 0 else { return nil }
            return min(1, Double(done) / Double(total))
        }

        /// The step it is on, of how many, as the session pill counts it.
        var step: (at: Int, of: Int)? {
            guard let done, let total, total > 0 else { return nil }
            return (min(done + 1, total), total)
        }

        /// What it does now, in the pill's words.
        var line: String { doing ?? title ?? "1 agent working" }
    }

    public let id: UUID
    /// When his computer wrote it; nil until it wrote one.
    public var at: Date?
    public var needs: Need?
    public var lead: Lead
    /// The first few agents at work; `agentCount` counts them all.
    public var agents: [Agent]
    public var agentCount: Int
    /// The answer has been up a while and work it handed over still runs: the agents are the news.
    public var agentsLead: Bool

    public init(
        id: UUID, at: Date? = nil, needs: Need? = nil, lead: Lead, agents: [Agent] = [], agentCount: Int? = nil,
        agentsLead: Bool = false
    ) {
        (self.id, self.at, self.needs, self.lead) = (id, at, needs, lead)
        (self.agents, self.agentCount, self.agentsLead) = (agents, agentCount ?? agents.count, agentsLead)
    }

    /// It leads with a dictation, recording or stopped: only the run of the app that recorded it can move it on.
    public var isDictation: Bool {
        if case .dictating = lead { true } else { false }
    }

    /// How long a state only the phone knows holds with the app asleep.
    public static let phoneStaleAfter: TimeInterval = 2 * 60
    /// How long his computer's word holds: it says something every five minutes while an activity lives
    /// (`ACTIVITY_STALE_AFTER_MS`, `apps/push-relay/apns-request.ts`).
    public static let heardStaleAfter: TimeInterval = 11 * 60

    /// When ActivityKit marks it stale (`staleDate`), set `now`: a sleeping phone has no other way to notice that his
    /// computer went quiet. Nil for an outcome nothing may still change.
    public func staleAt(now: Date) -> Date? {
        let heard = at.map { $0.addingTimeInterval(Self.heardStaleAfter) }
        switch lead {
        case .send(.sending): return now.addingTimeInterval(Self.phoneStaleAfter)
        case .send: return nil
        case .dictating(.recording): return now.addingTimeInterval(Self.phoneStaleAfter)
        case .dictating(.stopped): return nil
        case .asked(let ask):
            switch ask.phase {
            case .sending, .waiting: return now.addingTimeInterval(Self.phoneStaleAfter)
            case .answering: return heard ?? now.addingTimeInterval(Self.heardStaleAfter)
            case .answered, .entryEnded: return agentCount > 0 ? heard : nil
            }
        case .heyLife(let ask):
            switch ask.phase {
            case .listening, .transcribing, .ended: return ask.staleAt(now: now)
            case .answering: return heard ?? ask.staleAt(now: now)
            case .answered, .entryEnded: return agentCount > 0 ? heard : nil
            }
        }
    }
}

/// An ask typed in the app, as the Live Activity follows it.
public struct AskedState: Codable, Hashable, Sendable {
    public enum Phase: Codable, Hashable, Sendable {
        /// On its way to his computer. The phone's alone.
        case sending
        /// His computer, or this phone, is out of reach: this ask and the others go once it is back. The phone's alone.
        case waiting(count: Int, reach: AskedAsk.Reach)
        case answering(entry: Int?, step: String?)
        case answered(entry: Int?, firstLine: String?)
        /// It ended without an answer, in the thread's own words.
        case entryEnded(entry: Int?, line: String, canContinue: Bool)
    }

    public var asked: String?
    public var phase: Phase

    public init(asked: String? = nil, phase: Phase) { (self.asked, self.phase) = (asked, phase) }
}

/// An answer of his that sends something, slow enough to be worth following outside Life.
public enum SendState: Codable, Hashable, Sendable {
    case sending
    case sent
    case failed(line: String)

    /// How long a send runs before it shows outside Life.
    public static let slowAfter: TimeInterval = 3
    /// How long "Sent" stays on the Lock Screen: it confirms, then goes.
    public static let sentStays: TimeInterval = 60
}

/// A dictation begun in Life's chat, as the Live Activity follows it while he is out of the app.
public enum DictatingState: Codable, Hashable, Sendable {
    case recording(since: Date)
    /// It ended with him away (a call): its words wait in Life's chat.
    case stopped

    /// How often a running one says it still records: well inside `LifeActivityState.phoneStaleAfter`, so an app that
    /// died stops claiming it.
    public static let renewsEvery: TimeInterval = 60
}
