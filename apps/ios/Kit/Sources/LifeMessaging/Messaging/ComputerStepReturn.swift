import LifeWire
import Observation

/// The computer step a network's notice offered, until Life reads it done: what it stopped is then read again, once.
@preconcurrency
@MainActor @Observable
public final class ComputerStepReturn {
    private var offered: String?

    public init() {}

    /// A step that is no longer offered stays awaited: only its own status says it is done.
    public func offer(_ step: String?) {
        if let step { offered = step }
    }

    public func isDone(in settings: SettingsView?) -> Bool {
        guard let offered else { return false }
        return settings?.macStep(offered)?.status == .done
    }

    /// Cut short (he left, or Life went out of reach), it stays due for when he is back.
    public func refreshOnceDone(in settings: SettingsView?, _ refresh: @MainActor () async -> Void) async {
        guard isDone(in: settings) else { return }
        await refresh()
        if !Task.isCancelled { offered = nil }
    }
}
