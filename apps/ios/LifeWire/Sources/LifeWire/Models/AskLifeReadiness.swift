/// Whether Ask Life can answer, as far as the computer's last settings read proves it (Android's `AskLifeReadiness`).
public enum AskLifeReadiness: Sendable, Equatable {
    /// No AI was ever set up for it.
    case needsSetup
    /// He turned it off.
    case paused
    /// It is on with no account chosen.
    case needsAccount
    /// It is on, and its account is among those the computer can run.
    case ready
    /// Anything else, an older computer that only says "Off" included: never a reason to offer setup.
    case unknown

    public init(_ settings: SettingsView?) {
        guard let settings, let ask = settings.aiOverview?.askLife else {
            self = .unknown
            return
        }
        if let setup = ask.setup {
            self = setup == .needed ? .needsSetup : setup == .paused ? .paused : .unknown
        } else if ask.effective == "Off" {
            self = .unknown
        } else if ask.hasNoAccount == true {
            self = .needsAccount
        } else {
            // The `agents` step is done only once the accounts were read.
            let isReady = ask.instanceId != nil && ask.isUnready != true && settings.macStep("agents")?.status == .done
            self = isReady ? .ready : .unknown
        }
    }
}
