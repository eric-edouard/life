import Foundation
import Observation

/// Step 3's answers (`init --engine`'s own names); their words are the setup catalog's (`SetupCatalog.aiPicks`).
public enum AIPick: String {
    case codexCLI = "codex"
    case claude
    case openrouter
    case both
}

/// Explicit agent access choice made during initial onboarding (`init --agent-access`).
public enum AgentAccessChoice: String, Equatable, Sendable {
    case full
    case ask
}

/// One line of a flow: what it does, how long he may wait for it, and the one fix offered when it fails.
public struct FlowLine {
    public var text: String
    public var wait = ""
    /// What to say when it fails without words of its own, and the one chip that runs it again.
    public var why = ""
    public var fix = ""
    /// It asks the new AI itself, so the pick is saved before it.
    public var needsSavedAI = false
    /// Runs it, and how it ended.
    public var run: @MainActor () async -> Outcome = { .done }

    /// How a line ended: done, or failed with the words to show (`nil` when the line's own `why` says it).
    public enum Outcome {
        case done
        case failed(String?)
    }
}

/// A flow's progress: its lines in order, the one running, and, when one failed, his why until its fix runs it again.
@MainActor @Observable
public final class Flow {
    public var lines: [FlowLine]
    public var at: Int
    public var why: String?
    public var running = false
    /// Whether the running line can be cancelled by the owner.
    public var cancellable: Bool
    /// The page the running line opened in his browser: the step offers his other browsers for it.
    public var opened: URL?

    /// Creates a flow starting at `at`, optionally allowing cancellation while running.
    public init(lines: [FlowLine], at: Int = 0, cancellable: Bool = false) {
        self.lines = lines
        self.at = at
        self.cancellable = cancellable
    }

    /// Whether every line has run: the flow's answer is there.
    public var done: Bool { at >= lines.count }

    /// Whether the line now showing failed: the flow stopped on it.
    public var failed: Bool { why != nil }
}
