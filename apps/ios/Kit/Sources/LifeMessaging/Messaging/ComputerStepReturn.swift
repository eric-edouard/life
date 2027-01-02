import LifeWire
import Observation

/// The computer step a network's notice offered, until Life reads it done: what it stopped is then read again, once.
@preconcurrency
@MainActor @Observable
public final class ComputerStepReturn {
    private var offered: String?

    public init() {}

    /// A step that is no longer offered stays awaited: only his settings say it is done.
    public func offer(_ step: String?) {
        if let step { offered = step }
    }

    /// As its own page reads it (`ComputerStepStage`): a messaging app's step is gone once the computer did its part.
    public func isDone(in settings: SettingsView?) -> Bool {
        guard let offered, let settings else { return false }
        guard let step = settings.macStep(offered) else { return offered.hasPrefix("network:") }
        return step.status == .done
    }

    /// Cut short (he left, or Life went out of reach), it stays due for when he is back.
    @preconcurrency
    public func refreshOnceDone(in settings: SettingsView?, _ refresh: @MainActor () async -> Void) async {
        guard isDone(in: settings) else { return }
        await refresh()
        if !Task.isCancelled { offered = nil }
    }
}
