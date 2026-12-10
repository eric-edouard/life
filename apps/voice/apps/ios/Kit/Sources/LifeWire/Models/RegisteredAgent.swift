import Foundation
import Wire

public enum AgentStatus: String, UnknownTolerant, Sendable {
    case running, waiting, stopped, ended
    case handedOver = "handed_over"
    case unknown
}

/// The runtime an agent works in, by the desk's own name for it (`RuntimeName` in `core/runtimes.ts`, checked by `LifesEnumsTests`).
public enum RuntimeName: String, UnknownTolerant, Sendable {
    case claude, codex, pi
    case unknown

    /// What the owner reads: the app's name for the runtime.
    public var name: String {
        switch self {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .pi: "pi"
        case .unknown: "its runtime"
        }
    }

    /// A model the desk takes for this runtime: its id, and the runtime's own name for it.
    public struct Model: Sendable, Equatable, Hashable {
        public let id: String
        public let name: String
    }

    /// What the Start sheet lists; none chosen leaves the desk's own default for the runtime.
    /// Refresh here: Codex's from `codex debug models` (the visible list), Claude Code's are the aliases `claude --model` takes.
    public var models: [Model] {
        switch self {
        case .claude:
            [Model(id: "opus", name: "Opus"), Model(id: "sonnet", name: "Sonnet"), Model(id: "haiku", name: "Haiku")]
        case .codex:
            [
                Model(id: "gpt-6.2-astra", name: "GPT-6.2 Astra"), Model(id: "gpt-6.2-sol", name: "GPT-6.2 Sol"),
                Model(id: "gpt-6-luna", name: "GPT-6 Luna"),
            ]
        // pi runs one model, the memory's, by the desk's word for it (`PI_MODEL_WORD`, `pi-runtime.ts`).
        case .pi: [Model(id: "flash", name: "DeepSeek Flash")]
        case .unknown: []
        }
    }

    /// What the Start sheet offers (DSH is out of v1).
    public static let offered: [RuntimeName] = [.claude, .codex, .pi]
}

/// A registered agent as the desk reads it now (`read_registered_agents`, and `agents` of `read_matter`).
public struct RegisteredAgent: Decodable, Sendable, Equatable, Identifiable {
    public struct Wait: Decodable, Sendable, Equatable {
        public let reason: String
        public let until: Date
        public let isDefault: Bool
    }

    public enum Role: String, UnknownTolerant, Sendable {
        case caretaker, main
        case unknown
    }

    /// Where its session is open outside the desk: his Claude app, Claude Code elsewhere (a terminal, an editor), or pi in
    /// Terminal on his Mac ("Continue on your Mac").
    public enum SessionOpenIn: String, UnknownTolerant, Sendable {
        case claudeApp = "claude_app"
        case claudeCode = "claude_code"
        case terminal
        case unknown
    }

    public struct Matter: Decodable, Sendable, Equatable {
        public let id: String
        public let name: String
        public let status: MatterStatus
    }

    /// Its latest runtime switch (`hand_over`, `host/agents-now.ts`), while under way or within an hour of settling.
    public struct RuntimeSwitch: Decodable, Sendable, Equatable {
        public enum Phase: String, UnknownTolerant, Sendable {
            case starting, waiting, done, failed
            case unknown
        }

        public let ask: String
        public let to: String
        public let phase: Phase
        public let reason: String?
        public let at: Date?

        public var toRuntime: RuntimeName { RuntimeName(rawValue: to) ?? .unknown }
    }

    /// What Settings shows for an agent's runtime switch, derived from the desk's read and an accepted `hand_over`
    /// receipt (`pendingAsk`).
    public enum RuntimeSwitchStatus: Equatable, Sendable {
        case idle
        case moving
        case failed(String)
    }

    public let id: String
    public let title: String
    public let status: AgentStatus
    public let runtime: String
    public let link: String?
    public let notes: String
    public let outcome: String?
    /// Why its first turn never began (it was ended); nil when it began.
    public let notStarted: String?
    /// Its standing role, which the app names it by ("the caretaker"); nil for any other agent.
    public let role: Role?
    /// The matter its first anchor finds, when its subject is one (not in a matter's own `agents`).
    public let matter: Matter?
    public let wait: Wait?
    /// Since when it has been in its status; nil when the desk has no date.
    public let statusSince: Date?
    /// What will wake it while it waits, in its own order; none otherwise.
    public let wakesOn: [WakeLine]
    public let amber: [String]
    /// Where its session is open outside the desk while it waits, and since when: its wakes wait until that lets go.
    /// Nil when it is not (or from an older Life).
    public let sessionOpenIn: SessionOpenIn?
    public let sessionOpenSince: Date?
    /// Whether it does its job, in plain words (`agentHealthOf`); nil from an older Life.
    public let health: AgentHealth?
    /// Its current session's model spending (`read_registered_agents` only); nil when the desk can't be read.
    public let spending: AgentSpending?
    /// Its name ("Halden house agent"; `read_registered_agents` only, an older Life sends none).
    public let name: String?
    /// Its model and effort, by the desk's words; nil: the desk's defaults for its runtime.
    public let model: String?
    public let effort: String?
    /// Its latest runtime switch (`switch` on the wire), while under way or within an hour of settling.
    public let runtimeSwitch: RuntimeSwitch?

    private enum CodingKeys: String, CodingKey {
        case id, title, status, runtime, link, notes, outcome, notStarted, role, matter, wait, statusSince, wakesOn,
            amber, sessionOpenIn, sessionOpenSince, health, spending, name, model, effort
        case runtimeSwitch = "switch"
    }

    public var runtimeName: RuntimeName { RuntimeName(rawValue: runtime) ?? .unknown }
    /// Ended or handed over: it holds nothing, and its matter can start another.
    public var isOver: Bool { status == .ended || status == .handedOver }
    /// Stopped by him: his Settings reads it "Stopped", anything else not over "Active".
    public var isStopped: Bool { status == .stopped }
    /// The efforts the desk takes for a model (`models/llm.ts`), the ones his Settings offers.
    public static let efforts = ["low", "medium", "high"]

    /// Derives runtime switch progress or failure from the desk's read and the page's accepted ask receipt (`pendingAsk`).
    /// Never copies a requested runtime locally; ignores stale moves whose `ask` differs from `pendingAsk`; fails cleanly
    /// if the desk helper stops while a switch is pending or starting.
    public func switchStatus(pendingAsk: String?, isDeskRunning: Bool = true)
        -> (status: RuntimeSwitchStatus, clearPending: Bool)
    {
        if !isDeskRunning {
            let wasMoving = pendingAsk != nil || runtimeSwitch?.phase == .starting
            return (wasMoving ? .failed("Life’s desk isn’t running.") : .idle, pendingAsk != nil)
        }
        if let pendingAsk {
            guard let sw = runtimeSwitch, sw.ask == pendingAsk else { return (.moving, false) }
            switch sw.phase {
            case .starting: return (.moving, false)
            case .waiting, .done, .unknown: return (.idle, true)
            case .failed: return (.failed(sw.reason ?? "Could not switch runtime."), true)
            }
        }
        return (runtimeSwitch?.phase == .starting ? .moving : .idle, false)
    }
}

/// `read_registered_agents`: what the desk keeps, and whether it is on and its helper runs.
public struct RegisteredAgents: Decodable, Sendable, Equatable, VersionedRead {
    public let version: String?

    public enum Desk: String, UnknownTolerant, Sendable {
        case ok, off, unreadable
        case unknown
    }

    public enum Helper: String, UnknownTolerant, Sendable {
        case running
        case notRunning = "not running"
        case unknown
    }

    public let agents: [RegisteredAgent]
    public let desk: Desk
    /// The desk's own health (`deskHealthOf`): on, its helper, the main session and the caretaker standing, the Life
    /// plugin; nil from an older Life.
    public let health: AgentHealth?
    public let helper: Helper
    public let why: String?
}

/// Whether an agent, or the desk, does its job (`host/agent-health.ts`): fine, needs attention, or broken, with why in
/// plain words, the broken ones first.
public struct AgentHealth: Decodable, Sendable, Equatable {
    public enum Verdict: String, UnknownTolerant, Sendable {
        case fine, attention, broken
        case unknown
    }

    public let verdict: Verdict
    public let why: [String]

    public init(verdict: Verdict, why: [String]) {
        self.verdict = verdict
        self.why = why
    }
}
