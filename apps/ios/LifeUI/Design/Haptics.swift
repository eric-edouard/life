import LifeWire
import SwiftUI
import UIKit

/// The one door for the phone's haptics: every tap the app makes goes through `haptic` or `Haptics.play`, and none plays
/// while his `phone.haptics` is off (`PhoneHaptics`). The Watch has its own.
@preconcurrency
@MainActor public enum Haptics {
    /// A tap at a moment no view's value shows: a finger going down, a code read.
    public enum Tap { case light, medium, selection, success, warning, error }

    /// The app group's, so the expanded notification follows the setting too.
    private static let defaults =
        (Bundle.main.object(forInfoDictionaryKey: "LifeAppGroup") as? String).flatMap { UserDefaults(suiteName: $0) }
        ?? .standard

    public static func keep(_ isOn: Bool?) { PhoneHaptics.keep(isOn, in: defaults) }

    public static func play(_ tap: Tap) {
        switch allowed(tap) {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .medium: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .selection: UISelectionFeedbackGenerator().selectionChanged()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        case nil: break
        }
    }

    fileprivate static func allowed<Feedback>(_ feedback: Feedback?) -> Feedback? {
        PhoneHaptics.allowed(feedback, in: defaults)
    }
}

extension View {
    /// `feedback` each time `trigger` changes and `condition` holds.
    public func haptic<Trigger: Equatable>(
        _ feedback: SensoryFeedback, trigger: Trigger,
        condition: @escaping (_ old: Trigger, _ new: Trigger) -> Bool = { _, _ in true }
    ) -> some View {
        haptic(trigger: trigger) { condition($0, $1) ? feedback : nil }
    }

    /// The feedback a change of `trigger` asks for; nil plays nothing.
    public func haptic<Trigger: Equatable>(
        trigger: Trigger, _ feedback: @escaping (_ old: Trigger, _ new: Trigger) -> SensoryFeedback?
    ) -> some View {
        sensoryFeedback(trigger: trigger) { Haptics.allowed(feedback($0, $1)) }
    }
}
