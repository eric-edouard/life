import Foundation

/// His `phone.haptics` as the phone keeps it, so the first tap after a launch follows it before any read: on until Life
/// says off. LifeUI's `Haptics` asks `allowed` before every haptic of the app and of the expanded notification.
public enum PhoneHaptics {
    static let key = "haptics"

    /// Keeps what Life holds; nil (a Life without the setting) keeps the phone's.
    public static func keep(_ isOn: Bool?, in defaults: UserDefaults) {
        if let isOn { defaults.set(isOn, forKey: key) }
    }

    /// `feedback` as it is, or nil while haptics are off.
    public static func allowed<Feedback>(_ feedback: Feedback?, in defaults: UserDefaults) -> Feedback? {
        defaults.object(forKey: key) as? Bool == false ? nil : feedback
    }
}
