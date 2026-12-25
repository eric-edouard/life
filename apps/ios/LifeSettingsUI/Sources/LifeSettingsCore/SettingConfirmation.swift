import LifeWire

/// Confirmation prompt details for a setting change that requires explicit user approval.
public struct SettingConfirmation: Equatable, Sendable {
    public static let notSet = "Not set"

    public let title: String
    public let message: String
    public let action: String
    public let isDestructive: Bool

    public init(title: String, message: String, action: String, isDestructive: Bool) {
        self.title = title
        self.message = message
        self.action = action
        self.isDestructive = isDestructive
    }

    /// Builds the confirmation prompt when changing `setting` to `value` (`.null` for reset) requires confirmation;
    /// returns `nil` when the change may proceed immediately.
    public static func make(for setting: Setting, to value: SettingValue) -> SettingConfirmation? {
        guard setting.needsConfirm(to: value) else { return nil }
        let shown = value == .null ? setting.default : value
        let destructive = setting.destructiveChange(to: value)
        switch destructive {
        case .reset:
            return SettingConfirmation(
                title: "Reset \(setting.label)?",
                message:
                    "Clears your current value and puts back the default (\(setting.words(setting.default) ?? notSet)).",
                action: "Reset",
                isDestructive: true
            )
        case .remove(let itemWords):
            return SettingConfirmation(
                title: "Remove \(itemWords)?",
                message: "Removes this item from \(setting.label).",
                action: "Remove",
                isDestructive: true
            )
        case .removeCap:
            return SettingConfirmation(
                title: "Remove spending cap?",
                message: "Life will no longer pause model calls at a monthly limit.",
                action: "Remove cap",
                isDestructive: true
            )
        case .turnOff:
            return SettingConfirmation(
                title: "Turn off \(setting.label)?",
                message: setting.info?.effect ?? setting.label,
                action: "Turn off",
                isDestructive: true
            )
        case nil:
            return SettingConfirmation(
                title: "Are you sure?",
                message: setting.info?.effect ?? setting.label,
                action: setting.words(shown) ?? notSet,
                isDestructive: false
            )
        }
    }
}
