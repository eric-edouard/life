import Foundation
import Wire

public enum MatterStatus: String, UnknownTolerant, Sendable {
    case closing, done, dormant, moving, stuck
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

    /// Its icon: his pick (`owner`) or Life's (`life`); the key stays text (Life may add keys: `LifeIcon.has` is false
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
    /// Whether it needs him (Life decides: its next step is his, or a check about it blocks him): the row's dot and the filter.
    public let needsYou: Bool?
    /// His one mark on it, by his word; absent when not marked. Life lists the marked ones first.
    public let important: Bool?
    /// The project it shows under; Life lists a parked or done project's matters last.
    public let project: MatterProject?
    /// Who holds it (`life` or `owner`), and since when when he holds it.
    public let control: Matter.Control?
    public let heldSince: Date?

    /// Whether its project is parked or done: the list draws it dimmed, under "Parked".
    public var isParked: Bool { project.map { !$0.status.isUnderway && $0.status != .unknown } ?? false }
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
    /// Every open check about it, of every kind (`checksOnMatterOf`, `memory/decisions/decisions.ts`).
    public let decisions: [Decision]
    /// What its agents' turns spent of his plans; nil when the desk can't be read.
    public let spending: TokenSpending?
    /// His words in its conversation, oldest first, as its worker was handed them.
    public let told: [Told]
    /// Where it stands (`closing`: Life read it as done, until his word), and how it ended once closed.
    public let lifecycle: Lifecycle
    public let closed: Closed?
    /// Who moves it next, and what Life may do on it unasked.
    public let control: Control
    public let mode: Mode
    /// What it waits for, from whom, until when; nil when it waits for nothing.
    public let watch: Watch?
    /// Its worker as the desk leases it.
    public let work: Work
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

    /// `MatterLifecycle` (`records/matter-event.ts`).
    public enum Lifecycle: String, UnknownTolerant, Sendable {
        case open, closing, closed
        case unknown
    }

    /// `MatterControlAxis`: Life moves it next, or he holds it.
    public enum Control: String, UnknownTolerant, Sendable {
        case life, owner
        case unknown
    }

    /// `MatterMode`: what Life may do on it unasked.
    public enum Mode: String, UnknownTolerant, Sendable {
        case out, tell, prepare, handle
        case unknown

        /// The line under who moves next, while Life does.
        public var line: String? {
            switch self {
            case .handle: "Life acts on it for you"
            case .prepare: "Life prepares, you decide"
            case .tell: "Life only tells you"
            case .out: "Life stays out of it"
            case .unknown: nil
            }
        }
    }

    /// How it ended, who proved it (`MatterClosureProof`), and the raw records it rests on.
    public struct Closed: Decodable, Sendable, Equatable {
        public enum Ending: String, UnknownTolerant, Sendable {
            case done, dropped
            case unknown
        }

        public enum Proof: String, UnknownTolerant, Sendable {
            case code, model, owner, legacy
            case unknown
        }

        public struct Ref: Decodable, Sendable, Equatable {
            public let at: Date
            public let ref: String
        }

        public let at: Date
        public let ending: Ending
        public let proof: Proof
        public let refs: [Ref]

    }

    /// A matter's one watch: the fact it expects, who can supply it, until when silence is fine.
    public struct Watch: Decodable, Sendable, Equatable {
        public let expects: String
        public let who: String?
        public let until: Date?
    }

    /// Its worker as the desk leases it (`MatterWorkLease`, `desk-store/move-read.ts`); no `agent`: none holds it.
    public struct Work: Decodable, Sendable, Equatable {
        public enum Lease: String, UnknownTolerant, Sendable {
            case running, parked, idle
            case unknown
        }

        public let agent: String?
        public let lease: Lease
        public let lastResult: String?

        public init(agent: String?, lease: Lease, lastResult: String?) {
            (self.agent, self.lease, self.lastResult) = (agent, lease, lastResult)
        }
    }

    /// One piece of cited evidence anchored to a source (`RawRef`, `records/matter-event.ts`).
    public struct EvidenceSource: Decodable, Sendable, Equatable {
        public let at: Date
        public let channel: String?
        public let quote: String?
        public let ref: String

        public init(at: Date, channel: String? = nil, quote: String? = nil, ref: String) {
            (self.at, self.channel, self.quote, self.ref) = (at, channel, quote, ref)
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

    /// Whether it is still open, so control can switch between Life and him.
    public var isOpen: Bool { lifecycle != .closed }

    /// Who moves next right now on this matter.
    public var whoMovesNext: NextMover {
        if lifecycle == .closed { return .closed }
        if control == .owner { return .owner }
        if let watch { return .waitingOnSomeone(watch.who) }
        return .life
    }

    /// The registered agent its worker lease names, if any.
    public var worker: RegisteredAgent? { work.agent.flatMap { id in agents.first { $0.id == id } } }

    private enum Key: String, CodingKey {
        case situation, steps, agents, decisions, spending, told, lifecycle, closed, control, mode, watch, work
        case deadline, sources, unknowns
    }

    public init(from decoder: any Decoder) throws {
        row = try MatterRow(from: decoder)
        let container = try decoder.container(keyedBy: Key.self)
        situation = try container.decodeIfPresent([SituationPart].self, forKey: .situation) ?? []
        steps = try container.decode([MatterStep].self, forKey: .steps)
        agents = try container.decode([RegisteredAgent].self, forKey: .agents)
        decisions = try container.decode([Decision].self, forKey: .decisions)
        spending = try container.decodeIfPresent(TokenSpending.self, forKey: .spending)
        told = try container.decodeIfPresent([Told].self, forKey: .told) ?? []
        // A matter the server holds no record of (one only a card names) comes without these: open, Life's, no worker.
        lifecycle = try container.decodeIfPresent(Lifecycle.self, forKey: .lifecycle) ?? .open
        closed = try container.decodeIfPresent(Closed.self, forKey: .closed)
        control = try container.decodeIfPresent(Control.self, forKey: .control) ?? .life
        mode = try container.decodeIfPresent(Mode.self, forKey: .mode) ?? .unknown
        watch = try container.decodeIfPresent(Watch.self, forKey: .watch)
        work =
            try container.decodeIfPresent(Work.self, forKey: .work) ?? Work(agent: nil, lease: .idle, lastResult: nil)
        deadline = try container.decodeIfPresent(Date.self, forKey: .deadline)
        sources = try container.decodeIfPresent([EvidenceSource].self, forKey: .sources) ?? []
        unknowns = try container.decodeIfPresent([String].self, forKey: .unknowns) ?? []
    }
}
