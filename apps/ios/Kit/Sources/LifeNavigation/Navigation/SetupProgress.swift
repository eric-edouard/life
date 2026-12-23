import LifeWire

/// Setup as the first screen's card shows it, from Life's one list (`SettingsView.setupSteps`).
public struct SetupProgress: Hashable, Sendable {
    public let done: Int
    public let left: [SetupStep]
    public var total: Int { done + left.count }
    /// The one he already opened on the computer first.
    public var next: SetupStep? { left.first { $0.state == .waiting } ?? left.first }

    public init(done: Int, left: [SetupStep]) { (self.done, self.left) = (done, left) }

    /// "1 step left".
    public var words: String { left.count == 1 ? "1 step left" : "\(left.count) steps left" }

    /// "Next: your iPhone unlocks your computer from anywhere."
    public var nextWords: String? {
        next.map { step in
            if step.state == .waiting { return "Life’s window is open on your computer." }
            // A first try that failed says why.
            if let reason = step.reason { return "\(step.label): \(reason)" }
            let isName = step.gain.hasPrefix("Life")
            return "Next: " + (isName ? step.gain : step.gain.prefix(1).lowercased() + step.gain.dropFirst()) + "."
        }
    }

    /// Nil until the computer has said its list. What is unknown, skipped or Life's own work counts nowhere, and one
    /// that stopped is in `alerts`.
    /// - Parameter phone: whether the steps only this phone can tell of are done, by id.
    public static func now(
        in view: SettingsView?, phone: [String: Bool] = [:], alerts: [SettingsAlert]
    ) -> SetupProgress? {
        guard let steps = view?.setupSteps else { return nil }
        let red = Set(alerts.compactMap(\.setupStep))
        let asked = steps.filter { !red.contains($0.id) && SetupStep.landing(of: $0.id, macStep: $0.macStep) != nil }
        return SetupProgress(
            done: asked.count { $0.state == .done || $0.state == .unknown && phone[$0.id] == true },
            left: asked.filter { $0.state == .waiting || $0.isNeeded(phone: phone) })
    }
}

extension SetupStep {
    public var landing: SettingsFix.Landing? { Self.landing(of: id, macStep: macStep) }

    /// Where "I don't need this" stands: the place that solves the step. Nil when Life can't do without it.
    public var skipPlace: SettingsFix.Landing? {
        guard isSkippable else { return nil }
        // The interview is asked in the chat, which keeps no settings: the list of steps has it.
        return landing == .interview ? .page(.computerSetup) : landing
    }

    /// Still to do, and not open on the computer now.
    fileprivate func isNeeded(phone: [String: Bool]) -> Bool {
        state == .needed || state == .unknown && phone[id] == false
    }

    /// The steps he can say no to at `place`, now.
    public static func skippable(
        at place: SettingsFix.Landing, in view: SettingsView?, phone: [String: Bool]
    ) -> [SetupStep] {
        (view?.setupSteps ?? []).filter { $0.skipPlace == place && $0.isNeeded(phone: phone) }
    }
}

extension MacStep {
    var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }
}

extension SettingsAlert {
    /// The setup step it is about, so setup doesn't ask for it too.
    fileprivate var setupStep: String? {
        switch self {
        case .memoryAIStopped: "ai"
        case .accessGone: "full_disk_access"
        case .backupStopped: "backup"
        case .signedOut: "messaging"
        case .stepStopped(let id, _, _): id
        case .offline, .outOfReach, .pendantFull: nil
        }
    }
}
