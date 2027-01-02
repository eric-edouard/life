import LifeWire

/// Phone reminder ringing and owner reminder answer endpoints.
public protocol RemindersLifeAPI: Sendable {
    /// His tap on a reminder, on `target`: whether it stands, and how the reminder does. Safe to repeat.
    func answerReminder(_ answer: ReminderAnswer, for target: PairingTarget) async throws -> ReminderAnswered
    /// What this phone is to ring by itself on `target`, or which rings it holds (`ask_life`'s `ringing`).
    func ringing(_ ringing: PhoneRinging, for target: PairingTarget) async throws -> PhoneRings
}
