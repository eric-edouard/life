import LifeNavigation
import LifeWire

/// Setup as the first screen's card shows it, from Life's one list (`SettingsView.setupSteps`).
public struct SetupProgress: Hashable, Sendable {
    public let done: Int
    public let left: [ListedSetupStep]
    public var total: Int { done + left.count }
    /// The one he already opened on the computer first.
    public var next: ListedSetupStep? { left.first { $0.state == .waiting } ?? left.first }

    public init(done: Int, left: [ListedSetupStep]) { (self.done, self.left) = (done, left) }

    /// "1 step left".
    public var words: String { left.count == 1 ? "1 step left" : "\(left.count) steps left" }

    /// Setup checklist count, distinct from this phone's own setup row.
    public var checklistWords: String { "\(words) on this list" }

    /// Scoped phone-only setup count, distinct from the setup checklist.
    public static func phoneWords(left: Int) -> String {
        left == 1 ? "1 step left on this iPhone" : "\(left) steps left on this iPhone"
    }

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
        let asked = steps.filter { step in
            !red.contains(step.id) && ListedSetupStep.landing(of: step.id, macStep: step.macStep) != nil
        }
        return SetupProgress(
            done: asked.count { $0.state == .done || $0.state == .unknown && phone[$0.id] == true },
            left: asked.filter { $0.isLeft(phone: phone) })
    }
}

extension ListedSetupStep {
    public var landing: SettingsFix.Landing? { Self.landing(of: id, macStep: macStep) }

    /// Where "I don't need this" stands: the place that solves the step. Nil when Life can't do without it.
    public var skipPlace: SettingsFix.Landing? {
        guard isSkippable else { return nil }
        // The interview is asked in the chat, which keeps no settings: the list of steps has it.
        return landing == .interview ? .page(.computerSetup) : landing
    }

    /// Still to do, its window open on the computer or not.
    fileprivate func isLeft(phone: [String: Bool]) -> Bool {
        state == .needed || state == .waiting || state == .unknown && phone[id] == false
    }

    /// The steps he can say no to at `place`, now.
    public static func skippable(
        at place: SettingsFix.Landing, in view: SettingsView?, phone: [String: Bool]
    ) -> [ListedSetupStep] {
        (view?.setupSteps ?? []).filter { $0.skipPlace == place && $0.isLeft(phone: phone) }
    }
}

extension SettingsView {
    /// The setup step the computer's own step `id` finishes.
    public func setupStep(at id: String) -> ListedSetupStep? {
        setupSteps?.first { $0.landing == .computerStep(id) }
    }

    /// It worked and stopped: its page never says it is on, whatever the computer's step says.
    public func isStopped(_ id: String) -> Bool { setupStep(at: id)?.state == .broken }

    /// The steps the computer should know and doesn't; the phone answers for its own.
    var unreadSteps: [ListedSetupStep]? {
        let phones: Set = ["health", "notifications", "location", "interview"]
        return setupSteps?.filter { $0.state == .unknown && $0.landing != nil && !phones.contains($0.id) }
    }

    /// What Life can't tell now, by name, of what this phone doesn't answer itself: with any, nothing is "All good". Nil
    /// until both lists are read. One that needs him is an alert already; a messaging app he never used is no one's loss,
    /// nor is the voice server before speech is set up: on a computer with none of its own, none runs until then.
    public func unknowns(_ integrations: IntegrationList?) -> [String]? {
        guard let unread = unreadSteps, let all = integrations?.all else { return nil }
        let hears = setupSteps?.contains { ["pendant", "transcription"].contains($0.id) && $0.state == .done } == true
        let down = all.filter { source in
            let isUsed =
                source.holds != nil
                || (source.network != nil
                    ? source.bridgeLinked == true
                    : source.isHiddenInSetup != true && (source.group != .voice || hears))
            return isUsed && [.broken, .unknown].contains(source.state)
        }
        var seen: Set<String> = []
        return (down.map(\.name) + unread.map(\.label)).filter { seen.insert($0).inserted }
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
        case .leftTyped, .offline, .outOfReach, .unknownPhone, .pendantFull: nil
        }
    }
}
