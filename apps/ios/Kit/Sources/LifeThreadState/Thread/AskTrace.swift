import Foundation
import LifeWire

/// What the phone saw of one ask (`life.ask`), from his tap to its end: when Life first said it had it, its first step
/// and its first words, and how often the phone tried and reconnected. Times, counts and kinds only, never words.
internal struct AskTrace {
    internal enum Outcome: String { case replied, steered, failed, stopped, reset }

    /// Why an ask failed: a kind, never the error's own words.
    internal enum Reason {
        case call(MCPError), code(MainSessionErrorCode?)
        /// Life's record held the failure before the phone's own call did.
        case adopted

        internal var kind: String {
            switch self {
            case .call(let error): error.kind
            case .code(let code): code?.rawValue ?? "error"
            case .adopted: "adopted_error"
            }
        }
    }

    private let began: Date
    /// Asked in an earlier launch: timed from this launch's first try, never from his tap.
    private let isRestored: Bool
    private var attempts = 0
    private var reconnects = 0
    private var firstStatus: Date?
    private var firstStep: Date?
    private var firstWords: Date?

    internal init(began: Date, isRestored: Bool = false) { (self.began, self.isRestored) = (began, isRestored) }

    internal mutating func tried() { attempts += 1 }

    internal mutating func reconnected() { reconnects += 1 }

    /// A line this ask had not shown yet (a replay's repeats never reach it).
    internal mutating func saw(_ line: MainSessionLine, at: Date) {
        switch line {
        case .status: firstStatus = firstStatus ?? at
        case .step: firstStep = firstStep ?? at
        case .words(let text) where !text.isEmpty: firstWords = firstWords ?? at
        case .words, .thinking, .compacting, .block, .blockLoading, .blockDelta, .reaction, .faceID: break
        }
    }

    internal func fields(key: String, _ outcome: Outcome, reason: Reason?, at: Date) -> [String: String] {
        let since: (Date) -> String = { String(format: "%.1f", $0.timeIntervalSince(began)) }
        var fields: [String: String] = [
            "key": String(key.prefix(8)), "outcome": outcome.rawValue, "attempts": String(attempts),
            "reconnects": String(reconnects), "restored": isRestored ? "yes" : "no",
        ]
        // An ask this launch never tried was never timed.
        if attempts > 0 { fields["seconds"] = since(at) }
        fields["firstStatus"] = firstStatus.map(since)
        fields["firstStep"] = firstStep.map(since)
        fields["firstWords"] = firstWords.map(since)
        fields["reason"] = reason?.kind
        return fields
    }
}
