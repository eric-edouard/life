import Foundation

public struct PluginPillBlock: Decodable, Sendable, Equatable, Identifiable {
    public let pluginId: String
    public var id: String { pluginId }
    public let headline: String
    public let detail, accent, action: String?
    public let progress: Double?

    public func opensChat(_ chatID: String?) -> Bool {
        action == "openChat" && pluginId == chatID
    }
}

/// What Life's workers are doing now, besides the main session (`read_agent_work`; glossary, "agent work overview"):
/// each worker's turn under way, and those that ended in the last ten minutes.
public struct AgentWorkNow: Decodable, Sendable, Equatable, VersionedRead, ParsedRead, NamesParties {
    public let version: String?
    public let running: [AgentWork]
    public let finished: [AgentWork]
    public let pillBlocks: [PluginPillBlock]?
    public var parties: [Party] { [] }

    public init(
        version: String? = nil, running: [AgentWork], finished: [AgentWork], pillBlocks: [PluginPillBlock]? = nil
    ) {
        self.version = version
        self.running = running
        self.finished = finished
        self.pillBlocks = pillBlocks
    }

    /// The session pill's second row: the one agent's step or subject, else how many work.
    public var label: String? {
        switch running.count {
        case 0: nil
        case 1: running[0].doing ?? running[0].title
        default: "\(running.count) agents working"
        }
    }
}

/// One worker's turn, as the overview shows it: in its agent's own words, never naming the agent or its model.
public struct AgentWork: Decodable, Sendable, Equatable, Identifiable {
    public struct Steps: Decodable, Sendable, Equatable {
        public let done: Int
        public let total: Int
        public init(done: Int, total: Int) {
            self.done = done
            self.total = total
        }
    }

    /// What runs it, in T3's words: its provider (`driver`, T3's kind: `claudeAgent`, `codex`, `antigravity`…, for its
    /// mark), the instance's name and the model's.
    public struct RunsOn: Decodable, Sendable, Equatable {
        public let driver: String?
        public let label: String
        public let model: String?
        public init(driver: String?, label: String, model: String?) {
            self.driver = driver
            self.label = label
            self.model = model
        }
        /// "Claude · Opus 5.5": the instance's and model's names.
        public var words: String { [label, model].compactMap { $0 }.joined(separator: " · ") }

        /// Concise model name for the open pill: prefers `model` alone (avoiding "Claude · Claude Opus 5.6"),
        /// falls back to `label`, and returns `nil` when it matches the main thread's current model.
        public func displayModel(matching mainModel: String?) -> String? {
            let trimmedModel = model?.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
            let chosen =
                (trimmedModel?.isEmpty == false ? trimmedModel : nil) ?? (trimmedLabel.isEmpty ? nil : trimmedLabel)
            guard let chosen else { return nil }
            if let main = mainModel?.trimmingCharacters(in: .whitespacesAndNewlines), !main.isEmpty,
                chosen.caseInsensitiveCompare(main) == .orderedSame
            {
                return nil
            }
            return chosen
        }
    }

    public let turn: Int
    public let runsOn: RunsOn?
    public let title: String
    public let doing: String?
    public let steps: Steps?
    public let eta: Date?
    public let since: Date
    public let isStarting: Bool
    public let isSilent: Bool
    public let matter: String?
    public let endedAt: Date?
    public let outcome: String?

    public var id: Int { turn }

    public init(
        turn: Int, title: String, runsOn: RunsOn? = nil, doing: String? = nil, steps: Steps? = nil, eta: Date? = nil,
        since: Date,
        isStarting: Bool = false, isSilent: Bool = false, matter: String? = nil, endedAt: Date? = nil,
        outcome: String? = nil
    ) {
        self.turn = turn
        self.runsOn = runsOn
        self.title = title
        self.doing = doing
        self.steps = steps
        self.eta = eta
        self.since = since
        self.isStarting = isStarting
        self.isSilent = isSilent
        self.matter = matter
        self.endedAt = endedAt
        self.outcome = outcome
    }

    /// How far along it is, 0...1, from the best evidence it gave: its task list's steps done, else the time since it
    /// started over its own estimate (never past 90 %: an estimate is no finish); nil when it gave neither.
    public func progress(at now: Date) -> Double? {
        if let steps, steps.total > 0 {
            return min(1, Double(steps.done) / Double(steps.total))
        }
        guard let eta, eta > since else { return nil }
        let whole = eta.timeIntervalSince(since)
        return min(0.9, max(0, now.timeIntervalSince(since) / whole))
    }

    /// Whether it ended well, for a finished turn's mark.
    public var isDone: Bool { endedAt != nil && (outcome == nil || outcome == "finished" || outcome == "waited") }

    /// "Step 3 of 5 · 6 min": where it stands and how long it has run (or how long ago it finished).
    public func meta(at now: Date) -> String {
        if let endedAt {
            return isDone ? "Done \(Self.ago(from: endedAt, to: now))" : "Stopped \(Self.ago(from: endedAt, to: now))"
        }
        let elapsed = Self.minutes(from: since, to: now)
        if let steps, steps.total > 0 {
            let step = min(steps.done + 1, steps.total)
            return "Step \(step) of \(steps.total) · \(elapsed)"
        }
        return isStarting ? "Starting" : elapsed
    }

    private static func minutes(from: Date, to: Date) -> String {
        let m = max(0, Int(to.timeIntervalSince(from) / 60))
        return m < 1 ? "Just now" : m < 60 ? "\(m) min" : "\(m / 60) h \(m % 60) min"
    }

    private static func ago(from: Date, to: Date) -> String {
        let m = max(0, Int(to.timeIntervalSince(from) / 60))
        return m < 1 ? "just now" : "\(m) min ago"
    }
}
