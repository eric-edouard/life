import LifeWire

/// One step of setup he hasn't done yet: what it gives him, where it is done, and the settings that say he doesn't want it.
public struct SetupStep: Hashable, Sendable, Identifiable {
    /// How "I don't need this" is kept: a setting he already has, never a list of skipped steps.
    public enum WayOut: Hashable, Sendable {
        case turnOff([String])
        case stopUsing(source: String)
    }

    public let id: String
    public let name: String
    public let gain: String
    public let landing: SettingsFix.Landing
    /// Its window waits on the computer now.
    public let isWaiting: Bool
    /// Nil: nothing he has says no to it yet.
    public let wayOut: WayOut?

    public init(
        id: String, name: String, gain: String, landing: SettingsFix.Landing, isWaiting: Bool = false,
        wayOut: WayOut? = nil
    ) {
        (self.id, self.name, self.gain, self.landing) = (id, name, gain, landing)
        (self.isWaiting, self.wayOut) = (isWaiting, wayOut)
    }
}

/// Setup as the first screen's card shows it. Read from the computer's own steps until the setup steps have one shared
/// list; the card knows only this.
public struct SetupProgress: Hashable, Sendable {
    public let done: Int
    public let left: [SetupStep]
    public var total: Int { done + left.count }
    /// The one he already opened on the computer first.
    public var next: SetupStep? { left.first(where: \.isWaiting) ?? left.first }

    public init(done: Int, left: [SetupStep]) { (self.done, self.left) = (done, left) }

    /// "1 step left".
    public var words: String { left.count == 1 ? "1 step left" : "\(left.count) steps left" }

    /// "Next: your memory survives a broken computer."
    public var nextWords: String? {
        next.map { step in
            if step.isWaiting { return "Life’s window is open on your computer." }
            let isName = ["Life", "Claude", "Face", "Gmail", "Agents"].contains { step.gain.hasPrefix($0) }
            return "Next: " + (isName ? step.gain : step.gain.prefix(1).lowercased() + step.gain.dropFirst())
        }
    }

    /// Nil until the computer has said its steps. A step Life can't read counts nowhere, and one that stopped is in
    /// `alerts`.
    public static func now(
        in view: SettingsView?, integrations: IntegrationList?, alerts: [SettingsAlert]
    ) -> SetupProgress? {
        guard let view, !view.macSteps.isEmpty else { return nil }
        let apps = integrations?.all ?? []
        let isStopped = Set(alerts.compactMap(\.stepID))
        // A part of "Let your computer reach you", and a messaging app he never chose, are no step of their own.
        let steps = view.macSteps.filter { step in
            guard let network = step.network else { return !partsOfTheScreen.contains(step.id) }
            return apps.contains { $0.network == network && $0.state != .off }
        }
        let left = steps.filter { [.needed, .waiting].contains($0.status) && !isStopped.contains($0.id) }
            .compactMap { step in
                SetupStep.landing(of: step.id, macStep: step.id).map {
                    SetupStep(
                        id: step.id, name: step.label, gain: ComputerStepWords.gain(step), landing: $0,
                        isWaiting: step.status == .waiting, wayOut: wayOut(step, view))
                }
            }
        // Chosen, never signed in, and this phone can do it.
        let signIns = apps.compactMap { app -> SetupStep? in
            guard app.state != .off, app.isSignedOut, app.holds == nil, let source = app.network,
                !left.contains(where: { $0.id == app.id })
            else { return nil }
            return SetupStep(
                id: app.id, name: app.name, gain: ComputerStepWords.chats(app.name),
                landing: .page(.reconnectNetwork(source: source, label: app.name)), wayOut: .stopUsing(source: source))
        }
        return SetupProgress(done: steps.count { $0.status == .done }, left: left + signIns)
    }

    private static let partsOfTheScreen = ["permission:screen_recording", "permission:microphone"]

    private static func wayOut(_ step: MacStep, _ view: SettingsView) -> SetupStep.WayOut? {
        if let network = step.network { return .stopUsing(source: network) }
        // Never set up, it has no value yet: off is his answer.
        if step.id == FinishStep.backup.rawValue { return .turnOff([FinishStep.backup.setting]) }
        let keys: [String] =
            switch step.id {
            case FinishStep.neverSleep.rawValue: [FinishStep.neverSleep.setting]
            case FinishStep.unlock.rawValue: [FinishStep.unlock.setting]
            case FinishStep.screen.rawValue: SettingsMap.computerScreen
            default: []
            }
        let on = keys.filter { view.setting($0)?.value.isOn == true }
        return on.isEmpty ? nil : .turnOff(on)
    }
}

extension MacStep {
    var network: String? { id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil }
}

extension SettingsAlert {
    /// The computer step it is about, so setup doesn't ask for it too.
    fileprivate var stepID: String? {
        switch self {
        case .memoryAIStopped: "ai"
        case .accessGone: Self.fullDiskAccess
        case .backupStopped: "backup"
        case .signedOut(let source, _): "network:\(source)"
        case .stepStopped(let id, _, _): id
        case .offline, .outOfReach, .pendantFull: nil
        }
    }
}
