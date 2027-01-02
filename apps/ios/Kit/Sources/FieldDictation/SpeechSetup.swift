import LifeWire

/// The step that gives his computer its speech service, when it said it has none: what Settings already opens for it.
public enum SpeechSetup: Equatable, Sendable {
    /// The speech models wait for his yes, given on this phone.
    case models
    /// The `transcription` step, finished at the computer.
    case computerStep(isRepair: Bool)

    /// Nil unless the computer itself says something is left to set up: done, downloading, failed and unread offer none.
    public init?(_ settings: SettingsView?) {
        // First: full speech writes a field's words with Recordings off, and the step then still reads needed.
        if let models = settings?.speechModels, models.mode == "full" {
            guard models.state == "needs_consent" else { return nil }
            self = .models
            return
        }
        // An older computer names no mode once he said yes: its step could send him back to setup for good.
        if let models = settings?.speechModels, models.mode == nil, models.state != "off",
            settings?.setting("voice.speechModelsConsent")?.value.isOn == true
        {
            return nil
        }
        switch settings?.macStep("transcription")?.status {
        case .needed, .waiting: self = .computerStep(isRepair: false)
        case .broken: self = .computerStep(isRepair: true)
        case .done, .unknown, nil: return nil
        }
    }
}

extension Dictation.Problem {
    /// What the field says and the setup it offers in place of Try again, for the computer as `settings` has it now.
    /// Set up meanwhile, the saved recording is simply one to try again. Unread, the computer's own reason stands.
    public func shown(in settings: SettingsView?) -> (line: String, setup: SpeechSetup?) {
        guard case .hostOff(let audio) = self else { return (line, nil) }
        let setup: SpeechSetup? = .init(settings)
        return (settings != nil && setup == nil ? Self.notWrittenRetry(audio).line : line, setup)
    }
}
