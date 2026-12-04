import Foundation
import Library

public enum MatterStatus: String, UnknownTolerant, Sendable {
    case done, dormant, moving, stuck
    case probablyDone = "probably_done"
    case waitingOnSomeone = "waiting_on_someone"
    case unknown
}

/// A project's status as stored in his directory; the app shows `active` and `waiting` as one, underway.
public enum ProjectStatus: String, UnknownTolerant, Sendable, Encodable {
    case active, waiting, parked, done, dropped
    case unknown

    /// Whether its matters are worked on: active or waiting (`isUnderway`, `records/truth.ts`).
    public var isUnderway: Bool { self == .active || self == .waiting }
}

/// A matter's project as the matters read gives it.
public struct MatterProject: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let status: ProjectStatus
}

public enum Author: String, UnknownTolerant, Sendable {
    case life, owner
    case unknown
}

/// A matter as the lists give it (`read_matters`): where it stands, its goal and next step, who is in it, and the
/// registered agent working on it. A field with nothing in it is absent.
public struct MatterRow: Decodable, Sendable, Equatable, Identifiable {
    public struct Goal: Decodable, Sendable, Equatable {
        public let by: Author
        public let text: String
    }

    public enum StepKind: String, UnknownTolerant, Sendable {
        case `do`
        case waitEvent = "wait_event"
        case waitOwner = "wait_owner"
        case waitDecision = "wait_decision"
        case unknown
    }

    public struct NextStep: Decodable, Sendable, Equatable {
        public let kind: StepKind
        public let text: String
        public let waitsOn: String?
        /// Why, in Markdown with `life:` links (`read_matter`), when his word or Life's draft gave one.
        public let context: String?
        public let by: Author?
    }

    /// Its icon: his pick (`owner`) or Life's (`life`); the key stays text (Life may add keys: `MatterIcons.symbol` is nil
    /// for one this app lacks).
    public struct Icon: Decodable, Sendable, Equatable {
        public let by: Author
        public let key: String
    }

    public struct People: Decodable, Sendable, Equatable {
        public let owedTo: [Party]?
        public let waitingOn: [Party]?
        public let with: [Party]?
        public let told: [Party]?
    }

    public let id: String
    public let name: String
    public let status: MatterStatus
    public let goal: Goal?
    /// Absent when neither he nor Life picked one: the phone shows the first area's icon, then the folder.
    public let icon: Icon?
    public let nextStep: NextStep?
    public let people: People?
    public let areas: [String]?
    public let lastStepAt: Date?
    /// The id of the registered agent working on it.
    public let agent: String?
    /// How many open checks about it block him (an agent's decision, a voice, a name); the others only improve the memory.
    public let blockingChecks: Int?
    /// Whether it needs him (Life decides: its next step is his, or a check about it blocks him): the row's dot and the filter.
    public let needsYou: Bool?
    /// His one mark on it, by his word; absent when not marked. Life lists the marked ones first.
    public let important: Bool?
    /// The project it shows under; Life lists a parked or done project's matters last.
    public let project: MatterProject?

    /// Whether its project is parked or done: the list draws it dimmed, under "Parked".
    public var isParked: Bool { project.map { !$0.status.isUnderway && $0.status != .unknown } ?? false }
}

/// `read_matters`: the running matters, most pressing first.
public struct MatterList: Decodable, Sendable, Equatable {
    public let matters: [MatterRow]
    public let version: String?
}

/// One step of a matter, in time order: an episode, an observation or a to-do item.
public struct MatterStep: Decodable, Sendable, Equatable, Identifiable {
    public enum Ended: String, UnknownTolerant, Sendable {
        case record, todoItem = "todo_item", link
        case unknown
    }

    public struct Ending: Decodable, Sendable, Equatable {
        public let at: Date
        public let by: Ended
        public let why: String?
        public let quote: String?
    }

    public var id: String { ref }
    public let ref: String
    public let at: Date
    public let day: String
    /// `episode`, `todo_item`, or an observation's type: Life adds kinds, so it stays text.
    public let kind: String
    public let text: String
    public let quote: String
    public let when: String?
    public let with: Party?
    public let ending: Ending?
}

/// One part of a situation (a person's, a matter's): Markdown written to him, and the refs it rests on.
public struct SituationPart: Decodable, Sendable, Equatable {
    public let markdown: String
    public let cites: [String]

    /// The parts as one Markdown text, for Ask Life's renderer (`AnswerPart.parts`).
    public static func markdown(of parts: [SituationPart]) -> String {
        parts.map(\.markdown).joined(separator: "\n\n")
    }
}

/// `read_matter`: a matter in full.
public struct Matter: Decodable, Sendable, Equatable {
    public let row: MatterRow
    /// Life's reading of what it is and where it stands; empty until the night writes it.
    public let situation: [SituationPart]
    public let steps: [MatterStep]
    public let agents: [RegisteredAgent]
    /// Every open check about it, of every kind (`checksOnMatterOf`, `memory/checks.ts`).
    public let checks: [Check]
    /// What its agents' turns spent of his plans; nil when the desk can't be read.
    public let spending: TokenSpending?
    /// The agent of its open assignment (none: no agent holds it, or an older Life), where it can move, or why not now,
    /// and its newest move (decision 78).
    public let holder: MatterHolder?
    public let moveTo: String?
    public let moveBlocked: MoveBlocked?
    public let move: AgentMove?
    /// Since when he holds it (his "I'm handling it", his own send, his hand edit): Life moves next when nil.
    public let ownerHoldsSince: Date?
    /// His words in its conversation, oldest first, as its worker was handed them.
    public let told: [Told]
    /// What this matter is waiting for (and whether matching it closes the matter).
    public let wait: Wait?
    /// When Life next checks this matter.
    public let nextCheck: Date?
    /// Hard deadline on the matter, if known.
    public let deadline: Date?
    /// Cited evidence sources anchored to this matter (exact quotes, channels, timestamps).
    public let sources: [EvidenceSource]
    /// Open premises or unresolved questions on this matter.
    public let unknowns: [String]

    /// One of his messages on it: `redraft` is a change he asked of its draft.
    public struct Told: Decodable, Sendable, Equatable {
        public let at: Date
        public let words: String
        public let kind: String

        public init(at: Date, words: String, kind: String) {
            (self.at, self.words, self.kind) = (at, words, kind)
        }
    }

    /// What a matter waits for (`StoredMatterWait`, `records/attention.ts`).
    public struct Wait: Decodable, Sendable, Equatable {
        public let expects: String
        public let ends: Bool
        public let since: Date
    }

    /// One piece of cited evidence anchored to a source (`AttentionSource`, `records/attention.ts`).
    public struct EvidenceSource: Decodable, Sendable, Equatable {
        public let at: Date
        public let channel: String?
        public let quote: String?
        public let sourceRef: String

        public init(at: Date, channel: String? = nil, quote: String? = nil, sourceRef: String) {
            (self.at, self.channel, self.quote, self.sourceRef) = (at, channel, quote, sourceRef)
        }
    }

    /// Who moves next on this matter: Life, the owner (holding it), waiting on someone else, or closed.
    public enum NextMover: Equatable, Sendable {
        case life
        case owner
        case waitingOnSomeone(String?)
        case closed

        public var label: String {
            switch self {
            case .life: "Life moves next"
            case .owner: "You're handling it"
            case .waitingOnSomeone(let who): who.map { "Waiting on \($0)" } ?? "Waiting on someone"
            case .closed: "Closed"
            }
        }
    }

    /// Whether this matter is still open and can switch control between Life and the owner.
    public var isOpen: Bool { row.status != .done }

    /// Who moves next right now on this matter.
    public var whoMovesNext: NextMover {
        if row.status == .done || row.status == .probablyDone { return .closed }
        if ownerHoldsSince != nil { return .owner }
        if row.status == .waitingOnSomeone || wait != nil || row.nextStep?.kind == .waitEvent {
            let who = row.nextStep?.waitsOn ?? row.people?.waitingOn?.first?.name
            return .waitingOnSomeone(who)
        }
        return .life
    }

    /// The primary active (or most recent) coding/worker agent on this matter, if any.
    public var primaryAgent: RegisteredAgent? {
        if let holderId = holder?.agent.id, let match = agents.first(where: { $0.id == holderId }) {
            return match
        }
        if let running = agents.first(where: { !$0.isOver }) { return running }
        return agents.first { $0.runtimeName == .pi || $0.sessionOpenIn != nil || $0.link != nil }
    }

    private enum Key: String, CodingKey {
        case situation, steps, agents, checks, spending, holder, moveTo, moveBlocked, move, ownerHoldsSince, told
        case wait, nextCheck, deadline, sources, unknowns
    }

    public init(from decoder: any Decoder) throws {
        row = try MatterRow(from: decoder)
        let container = try decoder.container(keyedBy: Key.self)
        situation = try container.decodeIfPresent([SituationPart].self, forKey: .situation) ?? []
        steps = try container.decode([MatterStep].self, forKey: .steps)
        agents = try container.decode([RegisteredAgent].self, forKey: .agents)
        checks = try container.decode([Check].self, forKey: .checks)
        spending = try container.decodeIfPresent(TokenSpending.self, forKey: .spending)
        holder = try container.decodeIfPresent(MatterHolder.self, forKey: .holder)
        moveTo = try container.decodeIfPresent(String.self, forKey: .moveTo)
        moveBlocked = try container.decodeIfPresent(MoveBlocked.self, forKey: .moveBlocked)
        move = try container.decodeIfPresent(AgentMove.self, forKey: .move)
        ownerHoldsSince = try container.decodeIfPresent(Date.self, forKey: .ownerHoldsSince)
        told = try container.decodeIfPresent([Told].self, forKey: .told) ?? []
        wait = try container.decodeIfPresent(Wait.self, forKey: .wait)
        nextCheck = try container.decodeIfPresent(Date.self, forKey: .nextCheck)
        deadline = try container.decodeIfPresent(Date.self, forKey: .deadline)
        sources = try container.decodeIfPresent([EvidenceSource].self, forKey: .sources) ?? []
        unknowns = try container.decodeIfPresent([String].self, forKey: .unknowns) ?? []
    }
}
