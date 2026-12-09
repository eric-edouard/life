import Capture
import LifeConnector
import OwnerSettings
import SwiftUI

/// His phone's own settings (Life's `phone.*`), carried out from each read of `read_settings`: the appearance, how
/// Messaging lists his chats, the Pendant's warnings and "no pendant" where the phone keeps them, the light sent to
/// the Pendant. Life holds them; the phone writes one only through `change_setting`.
@MainActor enum PhoneSettings {
    /// The keys whose picks made on the phone before Life held them went up, each once: a key Life holds later
    /// goes up on its own.
    private static let movedKeysKey = "phoneSettingsMovedKeys"
    /// Set by the builds that moved every key but "Show chats by" at once.
    private static let firstMoveKey = "phoneSettingsMoved"
    /// His "no pendant" pick Life hasn't taken yet (it was out of reach): it goes again, never overwritten by a read.
    private static let noPendantUnsentKey = "noPendantUnsent"
    /// His picks going up, counted: the read their writes make is theirs to follow, never a second upload, until the
    /// last of them ends (one flag let the first to end clear it under the other, #2831).
    private static var uploads = 0

    static func apply(_ view: SettingsView, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore) {
        // An older Life holds none: his picks stay the phone's until one does.
        guard view.holdsPhoneSettings, uploads == 0 else { return }
        let unmoved = Set(PhoneSettingValues.keys).subtracting(moved)
        if !unmoved.isEmpty {
            let picks = local(onboarding: onboarding).only(unmoved)
            uploads += 1
            Task {
                let why = await life.changePhoneSettings(to: picks, onlyUnset: true)
                uploads -= 1
                // Out of reach, it tries again on the next read; refused, Life's values win.
                guard why == nil || life.whyOutOfReach == nil else { return }
                UserDefaults.standard.set(PhoneSettingValues.keys, forKey: movedKeysKey)
                carryOut((life.settings.value ?? view).phone, life: life, capture: capture, onboarding: onboarding)
            }
            return
        }
        carryOut(view.phone, life: life, capture: capture, onboarding: onboarding)
    }

    private static var moved: Set<String> {
        if let keys = UserDefaults.standard.stringArray(forKey: movedKeysKey) { return Set(keys) }
        let first = Set(PhoneSettingValues.keys).subtracting(["phone.messagingRows"])
        return UserDefaults.standard.bool(forKey: firstMoveKey) ? first : []
    }

    /// His tap on "no pendant" (or "I have one after all"), kept on the phone and written to Life.
    static func setNoPendant(_ hasNone: Bool, life: LifeStore) {
        UserDefaults.standard.set(true, forKey: noPendantUnsentKey)
        let pick = PhoneSettingValues(hasNoPendant: hasNone)
        uploads += 1
        Task {
            let why = await life.changePhoneSettings(to: pick, onlyUnset: false)
            uploads -= 1
            // Refused, Life's value wins; out of reach, it goes again on the next read.
            if why == nil || life.whyOutOfReach == nil { UserDefaults.standard.set(false, forKey: noPendantUnsentKey) }
        }
    }

    private static func carryOut(
        _ phone: PhoneSettingValues, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore
    ) {
        if let appearance = phone.appearance.map(Appearance.init), appearance != Appearance.stored {
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        }
        // Kept on the phone too, the shape the chat list starts in; both lists read again in the new one.
        if let rows = phone.messagingRows, rows != MessagingRows.kept() {
            UserDefaults.standard.set(rows.rawValue, forKey: MessagingRows.key)
            Task { await life.messaging.show(by: rows) }
        }
        let alerts = Settings.shared.alerts
        if let percent = phone.pendantBatteryWarning, percent != alerts.lowBatteryWarning {
            Settings.shared.alerts.lowBatteryWarning = percent
        }
        if let used = phone.pendantStorageWarning, used != alerts.storageFullWarning {
            Settings.shared.alerts.storageFullWarning = used
        }
        if UserDefaults.standard.bool(forKey: noPendantUnsentKey) {
            setNoPendant(onboarding.record.hasNoPendant, life: life)
        } else if let hasNone = phone.hasNoPendant, hasNone != onboarding.record.hasNoPendant {
            onboarding.setNoPendant(hasNone, writesToLife: false)
        }
        capture.wantedLight = phone.pendantLight.flatMap(LightBrightness.init(rawValue:))
    }

    /// What the phone holds now, as Life's values.
    private static func local(onboarding: OnboardingStore) -> PhoneSettingValues {
        let alerts = Settings.shared.alerts
        return PhoneSettingValues(
            appearance: PhoneSettingValues.Appearance(rawValue: Appearance.stored.rawValue.lowercased()),
            messagingRows: MessagingRows.kept(), pendantLight: Settings.shared.lightBrightnessLevel,
            pendantBatteryWarning: alerts.lowBatteryWarning,
            pendantStorageWarning: alerts.storageFullWarning, hasNoPendant: onboarding.record.hasNoPendant)
    }
}
